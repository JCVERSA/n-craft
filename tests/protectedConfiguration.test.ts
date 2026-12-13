import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const TOKEN = 'isolated-configuration-test-token-at-least-thirty-two-bytes';
const ACTIVE_XUID = '2535412894129841';
const WORLD_XUID = '2535412894129852';
const NEW_XUID = '2535412894129863';
const base: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Test', levelName: 'active_world', gamemode: 'survival', difficulty: 'normal',
  maxPlayers: 10, adminXuids: [ACTIVE_XUID], seed: '123', viewDistance: 10, allowCheats: false, eulaAccepted: true,
};

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return cookie;
}

async function fixture(context: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-protected-config-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory); await auth.initialize();
  await auth.createUser('config-op', 'config-operator-password', 'operator');
  await auth.createUser('config-admin', 'config-administrator-password', 'admin');
  const operator = (await auth.authenticate({ username: 'config-op', password: 'config-operator-password' }))!;
  const admin = (await auth.authenticate({ username: 'config-admin', password: 'config-administrator-password' }))!;
  const data: {
    active: DeployConfiguration | null;
    worldConfig: DeployConfiguration | null;
    writes: DeployConfiguration[];
    starts: DeployConfiguration[];
    resolveCalls: number;
    block: Promise<void> | null;
    onSaveStarted: (() => void) | null;
  } = {
    active: structuredClone(base),
    worldConfig: { ...structuredClone(base), levelName: 'other_world', adminXuids: [WORLD_XUID] },
    writes: [], starts: [], resolveCalls: 0, block: null, onSaveStarted: null,
  };
  const worldRecord = () => ({ id: 'other-world', name: 'Other world', folder: 'other_world', version: base.version, seed: base.seed, configuration: data.worldConfig });
  const managedWorld = () => ({ ...worldRecord(), source: 'created', status: 'ready', sizeBytes: 100, lastModifiedAt: null,
    createdAt: '2026-10-31T00:00:00.000Z', updatedAt: '2026-10-31T00:00:00.000Z', lastUsedAt: null });
  const snapshot = () => ({ server: { status: 'stopped', pid: null }, pipeline: { status: 'idle' }, activeConfig: data.active });
  const dependencies = {
    auth,
    state: { getSnapshot: snapshot },
    catalog: { allowedVersionIds: () => new Set([base.version]), get: () => ({ version: base.version }) },
    bedrockConsole: { isRunning: false },
    pipeline: {
      isRunning: false,
      async saveConfiguration(config: DeployConfiguration) {
        data.onSaveStarted?.();
        if (data.block) await data.block;
        data.writes.push(structuredClone(config));
        data.active = structuredClone(config);
      },
      startExisting(config: DeployConfiguration) { data.starts.push(structuredClone(config)); },
      start(config: DeployConfiguration) { data.starts.push(structuredClone(config)); },
    },
    worldManager: {
      isBusy: false,
      getWorld: () => structuredClone(worldRecord()),
      findByVersionAndFolder: () => null,
      async updateConfiguration(_id: string, config: DeployConfiguration) { data.worldConfig = structuredClone(config); },
      async listWorlds() { return [managedWorld()]; },
      async resolveForDeployment(config: DeployConfiguration) {
        data.resolveCalls += 1;
        return { configuration: structuredClone(config), worldId: 'other-world' };
      },
    },
    snapshots: { async createSnapshot() { return { id: 'fake-snapshot' }; } },
    recovery: { async prepareManualStart() {} },
    audit: { async record() {}, list: () => [] },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use(express.json()); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const operatorCookie = cookieFor(auth, operator), adminCookie = cookieFor(auth, admin);
  const send = (endpoint: string, method: string, body: unknown, cookie = operatorCookie) => fetch(`${origin}/api/server/${endpoint}`, {
    method, headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { data, send, operatorCookie, adminCookie };
}

test('operator configuration uses a trusted server baseline and mutation responses remain redacted', async (context) => {
  const { data, send } = await fixture(context);
  const input = { ...base, adminXuids: [], maxPlayers: 16 };
  const saved = await send('configuration', 'POST', { config: input, role: 'admin' });
  assert.equal(saved.status, 200);
  assert.deepEqual(data.writes[0]?.adminXuids, [ACTIVE_XUID]);
  assert.equal((await saved.text()).includes(ACTIVE_XUID), false);
  for (const guess of [ACTIVE_XUID, NEW_XUID]) {
    assert.equal((await send('configuration', 'POST', { config: { ...input, adminXuids: [guess] } })).status, 403);
  }
  assert.equal(data.writes.length, 1, 'correct and incorrect guesses have identical rejection');
  const directSwitch = await send('configuration', 'POST', { config: { ...input, levelName: 'other_world' } });
  assert.equal(directSwitch.status, 409, 'settings cannot silently select or claim to select a different world');
  assert.match(await directSwitch.text(), /Changer de monde/);
  assert.equal(data.writes.length, 1);
  assert.equal(data.active?.levelName, base.levelName);

  const worldInput = { ...base, levelName: 'other_world', adminXuids: [], maxPlayers: 12 };
  const changedWorld = await send('worlds/other-world', 'PATCH', { configuration: worldInput });
  assert.equal(changedWorld.status, 200);
  assert.deepEqual(data.worldConfig?.adminXuids, [WORLD_XUID], 'the target world baseline, not the active world baseline, is preserved');
  assert.equal((await changedWorld.text()).includes(WORLD_XUID), false);

  const bypass = await send('deploy', 'POST', { config: worldInput, world: { mode: 'existing', id: 'other-world' } });
  assert.equal(bypass.status, 409, 'existing worlds must use the confirmed switch');
  assert.equal(data.resolveCalls, 0);
  assert.equal(data.starts.length, 0);

  const deployment = await send('deploy', 'POST', { config: { ...base, levelName: 'Fresh world', adminXuids: [] }, world: { mode: 'new', name: 'Fresh world' } });
  const accepted = await deployment.text();
  assert.equal(deployment.status, 202, accepted);
  assert.deepEqual(data.starts[0]?.adminXuids, [ACTIVE_XUID]);
  assert.ok(accepted.includes('"accepted":true'));
  assert.equal(accepted.includes(ACTIVE_XUID), false);
  assert.equal(data.resolveCalls, 1);
});

test('operator writes fail closed when no trusted administrator XUID baseline exists', async (context) => {
  const { data, send } = await fixture(context);
  data.active = null;
  data.worldConfig = null;
  const input = { ...base, adminXuids: [] };
  assert.equal((await send('configuration', 'POST', { config: input })).status, 403);
  assert.equal((await send('worlds/other-world', 'PATCH', { configuration: { ...input, levelName: 'other_world' } })).status, 403);
  assert.equal((await send('deploy', 'POST', { config: input, world: { mode: 'new', name: 'Fresh world' } })).status, 403);
  assert.deepEqual(data.writes, []);
  assert.deepEqual(data.starts, []);
  assert.equal(data.resolveCalls, 0);
});

test('concurrent admin changes cannot race an operator request using a hidden baseline', async (context) => {
  const { data, send, adminCookie } = await fixture(context);
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  data.block = new Promise<void>((resolve) => { release = resolve; });
  data.onSaveStarted = markStarted;
  const operatorRequest = send('configuration', 'POST', { config: { ...base, adminXuids: [], maxPlayers: 15 } });
  await started;
  const concurrentAdmin = await send('access/admins', 'PUT', { adminXuids: [NEW_XUID] }, adminCookie);
  assert.equal(concurrentAdmin.status, 409);
  assert.equal(data.writes.length, 0);
  release();
  assert.equal((await operatorRequest).status, 200);
  data.block = null;
  data.onSaveStarted = null;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await send('access/admins', 'PUT', { adminXuids: [NEW_XUID] }, adminCookie)).status, 200);
  assert.deepEqual(data.active?.adminXuids, [NEW_XUID]);
  assert.deepEqual(data.writes.map((entry) => entry.adminXuids), [[ACTIVE_XUID], [NEW_XUID]]);
});
