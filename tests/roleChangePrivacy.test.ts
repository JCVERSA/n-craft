import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService } from '../src/auth.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import { StateStore } from '../src/state.ts';

const XUID = '2535412894129841';
const SEED = 'private-seed-should-not-reach-viewer';

function gate() {
  let release!: () => void;
  let entered!: () => void;
  return {
    wait: new Promise<void>((resolve) => { release = resolve; }),
    entered: new Promise<void>((resolve) => { entered = resolve; }),
    release: () => release(),
    markEntered: () => entered(),
  };
}

test('delayed world responses and archive streams honor role changes and revocation', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-role-change-privacy-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService('role-change-privacy-owner-token-longer-than-thirty-two-bytes', directory);
  await auth.initialize();
  const user = await auth.createUser('privacy-admin', 'privacy-password-long-enough', 'admin');
  const principal = (await auth.authenticate({ username: 'privacy-admin', password: 'privacy-password-long-enough' }))!;
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request, principal);
  const state = new StateStore(directory);
  const config = {
    version: '1.21.131.1', serverName: 'Role change', levelName: 'world', gamemode: 'survival' as const,
    difficulty: 'normal' as const, maxPlayers: 10, adminXuids: [XUID], seed: SEED,
    viewDistance: 10, allowCheats: false, eulaAccepted: true,
  };
  const world = {
    id: 'world-1', name: 'World', folder: 'world', version: config.version, seed: SEED, configuration: config,
    source: 'created', status: 'ready', sizeBytes: 10, lastModifiedAt: null,
    createdAt: '2026-10-31T00:00:00.000Z', updatedAt: '2026-10-31T00:00:00.000Z', lastUsedAt: null,
  };
  let listGate = gate();
  let auditGate: ReturnType<typeof gate> | null = null;
  let archiveReady = gate();
  let lastArchive: PassThrough | null = null;
  const newArchive = () => {
    const stream = new PassThrough();
    stream.on('error', () => undefined);
    lastArchive = stream;
    archiveReady.markEntered();
    return { fileName: 'world.zip', stream };
  };
  const dependencies = {
    auth, state,
    worldManager: {
      isBusy: false,
      async listWorlds() { listGate.markEntered(); await listGate.wait; return [world]; },
      async createWorldArchive() { return newArchive(); },
    },
    snapshots: { async getArchive() { return newArchive(); } },
    bedrockConsole: { isRunning: false },
    pipeline: { isRunning: false },
    tunnelProvider: 'portwarp',
    portwarpRunner: {
      retry() {},
      getSetupSnapshot: () => ({ phase: 'waiting_for_approval', verificationUrl: 'https://example.test/private', userCode: 'ABCD-EFGH', error: 'private detail' }),
    },
    audit: { async record() { if (auditGate) { auditGate.markEntered(); await auditGate.wait; } }, list: () => [] },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (endpoint: string) => fetch(`${origin}/api/server/${endpoint}`, { headers: { cookie } });

  const delayedWorlds = get('worlds');
  await listGate.entered;
  await auth.updateUserRole(user.id, 'viewer');
  listGate.release();
  const worlds = await delayedWorlds;
  assert.equal(worlds.status, 200);
  const worldText = await worlds.text();
  assert.equal(worldText.includes(XUID), false);
  assert.equal(worldText.includes(SEED), false, 'world response is filtered for the current role, not the admitted role');

  for (const endpoint of ['worlds/world-1/export', 'snapshots/snapshot-1/download']) {
    await auth.updateUserRole(user.id, 'admin');
    auditGate = gate();
    const held = auditGate;
    const pending = get(endpoint);
    await held.entered;
    const archive = lastArchive as PassThrough | null;
    assert.ok(archive);
    await auth.updateUserRole(user.id, 'viewer');
    held.release();
    const rejected = await pending;
    assert.equal(rejected.status, 403, `${endpoint} must recheck the role after async preparation`);
    assert.equal(archive.destroyed, true, 'an unauthorized archive releases its resources and world lock');
    auditGate = null;
  }

  await auth.updateUserRole(user.id, 'admin');
  auditGate = gate();
  const setupGate = auditGate;
  const setup = fetch(`${origin}/api/server/portwarp/retry`, {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
  });
  await setupGate.entered;
  await auth.updateUserRole(user.id, 'viewer');
  setupGate.release();
  const setupResponse = await setup;
  assert.equal(setupResponse.status, 202);
  const setupText = await setupResponse.text();
  assert.equal(setupText.includes('ABCD-EFGH'), false, 'a downgraded viewer cannot receive a setup code');
  assert.equal(setupText.includes('private detail'), false);
  auditGate = null;

  await auth.updateUserRole(user.id, 'admin');
  archiveReady = gate();
  const pendingStream = get('worlds/world-1/export');
  // The route returns this stream before any bytes are available.
  await archiveReady.entered;
  const flowing = lastArchive as unknown as PassThrough;
  flowing.write('already-sent-before-demotion');
  const response = await pendingStream;
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /already-sent-before-demotion/);
  await auth.updateUserRole(user.id, 'viewer');
  assert.equal(flowing.destroyed, true, 'demotion interrupts an active archive stream');
  flowing.end('secret-after-demotion');
  let rest = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      rest += new TextDecoder().decode(chunk.value);
    }
  } catch { /* The server deliberately aborted the response. */ }
  assert.equal(rest.includes('secret-after-demotion'), false);

  await auth.updateUserRole(user.id, 'admin');
  listGate = gate();
  const revokedWorlds = get('worlds');
  await listGate.entered;
  await auth.deleteUser(user.id);
  listGate.release();
  assert.equal((await revokedWorlds).status, 401, 'a deleted session cannot receive a delayed response');
});

test('diagnostic exports recheck authorization after preflight and audit work', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-diagnostic-revocation-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService('diagnostic-revocation-owner-token-at-least-thirty-two-bytes', directory);
  await auth.initialize();
  const user = await auth.createUser('diagnostic-admin', 'diagnostic-admin-password', 'admin');
  const principal = (await auth.authenticate({ username: 'diagnostic-admin', password: 'diagnostic-admin-password' }))!;
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request, principal);
  const state = new StateStore(directory);
  const check = { ok: true, detail: 'private detail' };
  const system = {
    checkedAt: '2026-10-31T00:00:00.000Z', glibcVersion: '2.39', warnings: [],
    glibc: check, libcurl: check, legacyOpenSsl: check, portwarpBinary: check, localtonetBinary: check,
    playitBinary: check, playitCliBinary: check, bedrockBinary: check, deployReady: true,
    memoryLimitBytes: null, memoryRequirementBytes: 1, memoryWarning: false,
    dataDiskFreeBytes: 1, serverDiskFreeBytes: 1, dataDiskRequiredBytes: 1, serverDiskRequiredBytes: 1,
    sharedDiskVolume: true, diskWarning: false,
  };
  const snapshots = {
    settings: { enabled: false, intervalHours: 24, retentionPerWorld: 3, maxStorageBytes: 1024, nextRunAt: null, lastRunAt: null, lastError: null },
    snapshots: [], storageUsedBytes: 0, diskFreeBytes: 1, diskWarning: false,
  };
  const recovery = {
    settings: { restartAfterCrash: false, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 10 },
    phase: 'idle', attempts: 0, nextAttemptAt: null, lastError: null, startupPending: false,
  };
  let inspectGate: ReturnType<typeof gate> | null = gate();
  let auditGate: ReturnType<typeof gate> | null = null;
  const dependencies = {
    auth, state,
    inspector: { async inspect() { if (inspectGate) { inspectGate.markEntered(); await inspectGate.wait; } return system; } },
    snapshots: { async getSnapshotWithDisk() { return snapshots; } },
    monitoring: { getSnapshot: () => ({ settings: { lowDiskBytes: 1, highCpuPercent: 90, highMemoryBytes: 1024 }, alerts: [], samples: [] }) },
    recovery: { getSnapshot: () => recovery },
    worldManager: {}, tunnelProvider: 'portwarp',
    audit: { async record() { if (auditGate) { auditGate.markEntered(); await auditGate.wait; } }, list: () => [] },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const getReport = () => fetch(`http://127.0.0.1:${address.port}/api/server/diagnostics/export`, { headers: { cookie } });

  const delayedPreflight = getReport();
  await inspectGate.entered;
  await auth.updateUserRole(user.id, 'viewer');
  inspectGate.release();
  assert.equal((await delayedPreflight).status, 403, 'demotion during preflight prevents diagnostic download');

  await auth.updateUserRole(user.id, 'admin');
  inspectGate = null;
  auditGate = gate();
  const delayedAudit = getReport();
  await auditGate.entered;
  await auth.deleteUser(user.id);
  auditGate.release();
  assert.equal((await delayedAudit).status, 401, 'revocation during audit prevents diagnostic download');
});
