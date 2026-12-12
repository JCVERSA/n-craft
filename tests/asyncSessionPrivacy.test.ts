import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import type { AuditLog } from '../src/audit.ts';
import { SnapshotManagerError } from '../src/bedrock/snapshots.ts';
import { PixelStudioAIError, type PixelStudioAIService } from '../src/pixelStudio/aiService.ts';
import { createAuthRouter } from '../src/routes/auth.routes.ts';
import { createPixelStudioRouter } from '../src/routes/pixelStudio.routes.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import { StateStore } from '../src/state.ts';

const TOKEN = 'isolated-async-session-test-owner-token-long-enough';
const PASSWORD = 'isolated-async-session-test-password';
const PRIVATE = 'private-result-must-not-reach-a-revoked-session';

function gate() {
  let enter!: () => void;
  let release!: () => void;
  return {
    entered: new Promise<void>((resolve) => { enter = resolve; }),
    wait: new Promise<void>((resolve) => { release = resolve; }),
    enter: () => enter(),
    release: () => release(),
  };
}

function sessionCookie(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession(
    { setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request,
    principal,
  );
  return cookie;
}

async function createAccount(auth: PanelAuthService, username: string, role: 'viewer' | 'operator' | 'admin') {
  const user = await auth.createUser(username, PASSWORD, role);
  const principal = await auth.authenticate({ username, password: PASSWORD });
  assert.ok(principal);
  return { user, cookie: sessionCookie(auth, principal) };
}

test('delayed network, packs, settings, and privileged errors use the current session', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-async-session-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory);
  await auth.initialize();
  const networkGate = gate();
  const packGate = gate();
  const saveGate = gate();
  const snapshotGate = gate();
  let saved = false;
  const dependencies = {
    auth,
    state: new StateStore(directory),
    network: { async probe() { networkGate.enter(); await networkGate.wait; return { target: PRIVATE }; } },
    worldManager: {
      async withExclusiveOperation() {
        packGate.enter(); await packGate.wait;
        return { worldId: 'world', worldName: PRIVATE, packs: [] };
      },
    },
    pipeline: {
      serverDirectoryPath: path.join(directory, 'bedrock', 'server'),
      async saveAdvancedSettings() {
        saveGate.enter(); await saveGate.wait; saved = true;
        return { changed: true, backupName: 'server.properties.backup' };
      },
    },
    snapshots: {
      async deleteSnapshot() {
        snapshotGate.enter(); await snapshotGate.wait;
        throw new SnapshotManagerError(PRIVATE, 409);
      },
    },
    audit: { async record() {} },
  } as unknown as ServerRouteDependencies;
  const app = express();
  app.use(express.json());
  app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (route: string, cookie: string) => fetch(`${origin}/api/server/${route}`, { headers: { cookie } });
  const mutate = (route: string, method: string, cookie: string) => fetch(`${origin}/api/server/${route}`, {
    method, headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
  });

  const networkUser = await createAccount(auth, 'network-viewer', 'viewer');
  const network = get('network-check?source=tunnel', networkUser.cookie);
  await networkGate.entered;
  await auth.deleteUser(networkUser.user.id);
  networkGate.release();
  const networkResponse = await network;
  assert.equal(networkResponse.status, 401);
  assert.equal((await networkResponse.text()).includes(PRIVATE), false);

  const packUser = await createAccount(auth, 'pack-viewer', 'viewer');
  const packs = get('worlds/world/packs', packUser.cookie);
  await packGate.entered;
  await auth.deleteUser(packUser.user.id);
  packGate.release();
  const packsResponse = await packs;
  assert.equal(packsResponse.status, 401);
  assert.equal((await packsResponse.text()).includes(PRIVATE), false);

  const settingsUser = await createAccount(auth, 'settings-operator', 'operator');
  const settings = mutate('settings/bedrock-advanced', 'PUT', settingsUser.cookie);
  await saveGate.entered;
  await auth.deleteUser(settingsUser.user.id);
  saveGate.release();
  assert.equal((await settings).status, 401);
  assert.equal(saved, true, 'revocation does not roll back a mutation that was already accepted');

  const snapshotUser = await createAccount(auth, 'snapshot-admin', 'admin');
  const snapshot = mutate('snapshots/snapshot-id', 'DELETE', snapshotUser.cookie);
  await snapshotGate.entered;
  await auth.updateUserRole(snapshotUser.user.id, 'viewer');
  snapshotGate.release();
  const snapshotResponse = await snapshot;
  assert.equal(snapshotResponse.status, 403);
  assert.equal((await snapshotResponse.text()).includes(PRIVATE), false, 'a typed admin error is not returned after demotion');
});

test('Pixel Studio generation rechecks both successful and failed responses after role changes', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-pixel-session-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory);
  await auth.initialize();
  const account = await createAccount(auth, 'pixel-operator', 'operator');
  const matrixGate = gate();
  const animationGate = gate();
  const ai = {
    async generateMatrix() { matrixGate.enter(); await matrixGate.wait; return { result: PRIVATE, provider: 'gemini' }; },
    async generateAnimation() {
      animationGate.enter(); await animationGate.wait;
      throw new PixelStudioAIError('unavailable', PRIVATE);
    },
  } as unknown as PixelStudioAIService;
  const app = express(); app.use(express.json()); app.use('/api/pixel-studio', createPixelStudioRouter(auth, ai));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (route: string) => fetch(`${origin}/api/pixel-studio/${route}`, {
    method: 'POST', headers: { cookie: account.cookie, origin, 'content-type': 'application/json' }, body: '{}',
  });

  const matrix = post('generate');
  await matrixGate.entered;
  await auth.updateUserRole(account.user.id, 'viewer');
  matrixGate.release();
  const matrixResponse = await matrix;
  assert.equal(matrixResponse.status, 403);
  assert.equal((await matrixResponse.text()).includes(PRIVATE), false);

  await auth.updateUserRole(account.user.id, 'operator');
  const animation = post('animate');
  await animationGate.entered;
  await auth.deleteUser(account.user.id);
  animationGate.release();
  const animationResponse = await animation;
  assert.equal(animationResponse.status, 401);
  assert.equal((await animationResponse.text()).includes(PRIVATE), false);
});

test('owner account responses are withheld if the session is logged out during audit', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-owner-session-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory);
  await auth.initialize();
  const principal = await auth.authenticate({ token: TOKEN }); assert.ok(principal);
  const cookie = sessionCookie(auth, principal);
  const auditGate = gate();
  const audit = {
    async record(_principal: PanelPrincipal | null, action: string) {
      if (action === 'panel-user-created') { auditGate.enter(); await auditGate.wait; }
    },
  } as unknown as AuditLog;
  const app = express(); app.use(express.json()); app.use('/api/auth', createAuthRouter(auth, audit));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (route: string, body: unknown) => fetch(`${origin}/api/auth/${route}`, {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  const creation = post('users', { username: 'created-after-admission', password: PASSWORD, role: 'viewer' });
  await auditGate.entered;
  assert.equal((await post('logout', {})).status, 200);
  auditGate.release();
  const creationResponse = await creation;
  assert.equal(creationResponse.status, 401);
  assert.equal((await creationResponse.text()).includes('created-after-admission'), false);
  assert.ok(auth.listUsers().some((user) => user.username === 'created-after-admission'), 'the already accepted account mutation completed');
});
