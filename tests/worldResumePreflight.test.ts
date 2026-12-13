import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { WorldManager } from '../src/bedrock/worldManager.ts';
import { StateStore } from '../src/state.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const SECRET_SEED = 'fixture-seed-not-returned';
const XUID = '1234567890123456';
const active: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Fixture', levelName: 'ActiveWorld', gamemode: 'survival',
  difficulty: 'normal', maxPlayers: 10, adminXuids: [XUID], seed: SECRET_SEED, viewDistance: 8,
  allowCheats: false, eulaAccepted: true,
};
function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession({ setHeader(_name: string, value: string) { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return cookie;
}

test('read-only resume preflight enforces role, stopped state, real tree, version and unambiguous current configuration', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-world-resume-preflight-'));
  const data = path.join(root, 'data');
  const serverDir = path.join(root, 'bedrock', 'server');
  const activeDir = path.join(serverDir, 'worlds', active.levelName);
  await mkdir(path.join(activeDir, 'db'), { recursive: true });
  await writeFile(path.join(activeDir, 'level.dat'), 'active-world');
  const propertiesPath = path.join(serverDir, 'server.properties');
  const properties = 'server-name=Existing\nlevel-name=ActiveWorld\nonline-mode=true\ncustom=preserve\n';
  await writeFile(propertiesPath, properties);
  const state = new StateStore(data); await state.initialize(); await state.setActiveConfig(active);
  const manager = new WorldManager(data, serverDir); await manager.initialize(active);
  const target = await manager.resolveForDeployment(active, { mode: 'new', name: 'Existing fixture' });
  const targetDir = path.join(manager.worldsDirectory, target.configuration.levelName);
  await mkdir(path.join(targetDir, 'db'), { recursive: true });
  await writeFile(path.join(targetDir, 'level.dat'), 'target-world');
  await writeFile(path.join(targetDir, 'db', 'CURRENT'), 'target-db');
  const wrongVersion = await manager.resolveForDeployment({ ...active, version: '1.20.81.01' }, { mode: 'new', name: 'Other version' });
  await mkdir(path.join(manager.worldsDirectory, wrongVersion.configuration.levelName, 'db'), { recursive: true });
  await writeFile(path.join(manager.worldsDirectory, wrongVersion.configuration.levelName, 'level.dat'), 'other-world');
  const pending = await manager.resolveForDeployment(active, { mode: 'new', name: 'Not materialized' });
  const activeRecord = manager.findByVersionAndFolder(active.version, active.levelName)!;
  const beforeManifest = await readFile(manager.manifestPath, 'utf8');
  const auth = new PanelAuthService('preflight-fixture-owner-token-more-than-thirty-two-bytes', data); await auth.initialize();
  await auth.createUser('preflight-viewer', 'preflight-viewer-password-long', 'viewer');
  await auth.createUser('preflight-operator', 'preflight-operator-password-long', 'operator');
  const viewer = (await auth.authenticate({ username: 'preflight-viewer', password: 'preflight-viewer-password-long' }))!;
  const operator = (await auth.authenticate({ username: 'preflight-operator', password: 'preflight-operator-password-long' }))!;
  let pipelineBusy = false;
  const deps = {
    auth, state, worldManager: manager,
    bedrockConsole: { isRunning: false },
    pipeline: { get isRunning() { return pipelineBusy; } },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use('/api/server', createServerRouter(deps));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;
  context.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await state.flush();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const cookies = { viewer: cookieFor(auth, viewer), operator: cookieFor(auth, operator) };
  const get = (id: string, cookie: string, requestOrigin = origin) => fetch(`${origin}/api/server/worlds/${id}/resume-preflight`, { headers: { cookie, origin: requestOrigin } });

  assert.equal((await get(target.worldId, '')).status, 401);
  assert.equal((await get(target.worldId, cookies.viewer)).status, 403);
  assert.equal((await get(target.worldId, cookies.operator, 'https://elsewhere.invalid')).status, 403);
  const response = await get(target.worldId, cookies.operator);
  assert.equal(response.status, 200);
  const text = await response.text();
  const result = JSON.parse(text);
  assert.deepEqual(result, { world: { id: target.worldId, name: 'Existing fixture', version: active.version }, validated: true, loaded: false, mode: 'validation-only' });
  assert.doesNotMatch(text, new RegExp(`${SECRET_SEED}|${XUID}`));
  assert.equal(await readFile(propertiesPath, 'utf8'), properties);
  assert.equal(await readFile(manager.manifestPath, 'utf8'), beforeManifest);
  assert.equal(await readFile(path.join(targetDir, 'level.dat'), 'utf8'), 'target-world');
  assert.deepEqual(state.getSnapshot().activeConfig, active);

  assert.equal((await get(activeRecord.id, cookies.operator)).status, 409);
  assert.equal((await get(wrongVersion.worldId, cookies.operator)).status, 409);
  assert.equal((await get(pending.worldId, cookies.operator)).status, 409);
  assert.equal((await get('not-a-world', cookies.operator)).status, 404);
  await state.updateServer({ status: 'running', pid: 456 });
  assert.equal((await get(target.worldId, cookies.operator)).status, 409);
  await state.updateServer({ status: 'stopped', pid: null });
  pipelineBusy = true;
  assert.equal((await get(target.worldId, cookies.operator)).status, 409);
  pipelineBusy = false;

  for (const ambiguous of [
    'server-name=Existing\nlevel-name=Different\n',
    'level-name=ActiveWorld\nlevel-name=ActiveWorld\n',
    'level-name: ActiveWorld\n',
    'server-name=Existing\n',
  ]) {
    await writeFile(propertiesPath, ambiguous);
    assert.equal((await get(target.worldId, cookies.operator)).status, 409, ambiguous);
    assert.equal(await readFile(propertiesPath, 'utf8'), ambiguous, 'failed validation never repairs or rewrites the file');
  }
  await writeFile(propertiesPath, properties);
  await symlink('/tmp', path.join(targetDir, 'unsafe-link'));
  assert.equal((await get(target.worldId, cookies.operator)).status, 409);
  await rm(path.join(targetDir, 'unsafe-link'));

  let release!: () => void;
  let entered!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const locked = new Promise<void>((resolve) => { entered = resolve; });
  const operation = manager.withExclusiveOperation(async () => { entered(); await wait; });
  await locked;
  assert.equal((await get(target.worldId, cookies.operator)).status, 409);
  release(); await operation;
  assert.equal((await get(target.worldId, cookies.operator)).status, 200, 'validation recovers after the conflict ends');
  assert.equal(await readFile(path.join(targetDir, 'db', 'CURRENT'), 'utf8'), 'target-db');
  assert.equal(await readFile(manager.manifestPath, 'utf8'), beforeManifest);
});
