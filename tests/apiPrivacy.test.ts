import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { SnapshotManagerError } from '../src/bedrock/snapshots.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import { StateStore } from '../src/state.ts';
import { parsePlayerList } from '../src/api/contracts.ts';

const TOKEN = 'isolated-privacy-test-owner-token-over-thirty-two-bytes';
const XUID = '2535412894129841';
const SECOND_XUID = '2535412894129876';
const SECRET = `Alice ${XUID} private-token-marker /private/secret/path`;
const NOW = '2026-10-31T00:00:00.000Z';

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return cookie;
}

test('raw logs, player XUIDs, archives and diagnostic exports follow server-side roles', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-api-privacy-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory); await auth.initialize();
  for (const role of ['viewer', 'operator', 'admin'] as const) await auth.createUser(`privacy-${role}`, `privacy-${role}-password`, role);
  const viewer = (await auth.authenticate({ username: 'privacy-viewer', password: 'privacy-viewer-password' }))!;
  const operator = (await auth.authenticate({ username: 'privacy-operator', password: 'privacy-operator-password' }))!;
  const admin = (await auth.authenticate({ username: 'privacy-admin', password: 'privacy-admin-password' }))!;
  const state = new StateStore(directory).getSnapshot();
  const config = {
    version: '1.21.131.1', serverName: 'Private server', levelName: 'private_world', gamemode: 'survival' as const,
    difficulty: 'normal' as const, maxPlayers: 10, adminXuids: [XUID], seed: 'private-seed',
    viewDistance: 10, allowCheats: false, eulaAccepted: true,
  };
  state.activeConfig = config;
  state.server.error = SECRET;
  state.pipeline.error = SECRET;
  state.playit.error = SECRET;
  state.portwarp.error = SECRET;
  const systemCheck = { ok: true, detail: SECRET };
  const system = {
    checkedAt: NOW, platform: 'linux', arch: 'x64', nodeVersion: 'v22', glibcVersion: '2.39',
    glibc: systemCheck, libcurl: systemCheck, legacyOpenSsl: systemCheck, portwarpBinary: systemCheck,
    localtonetBinary: systemCheck, playitBinary: systemCheck, playitCliBinary: systemCheck, bedrockBinary: systemCheck,
    memoryLimitBytes: null, memoryRequirementBytes: 1024, memoryWarning: false, diskFreeBytes: 10000,
    dataDiskFreeBytes: 10000, serverDiskFreeBytes: 10000, dataDiskRequiredBytes: 1024, serverDiskRequiredBytes: 1024,
    sharedDiskVolume: true, diskWarning: false, deployReady: true, warnings: [SECRET],
  };
  const snapshots = {
    settings: { enabled: false, intervalHours: 24, retentionPerWorld: 3, maxStorageBytes: 10000, nextRunAt: null, lastRunAt: null, lastError: SECRET },
    snapshots: [], storageUsedBytes: 0, diskFreeBytes: 10000, diskWarning: false,
  };
  const recovery = {
    settings: { restartAfterCrash: false, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 10 },
    phase: 'idle', attempts: 0, nextAttemptAt: null, lastError: SECRET, startupPending: false,
  };
  const monitoring = {
    settings: { lowDiskBytes: 1000, highCpuPercent: 90, highMemoryBytes: 1000 },
    samples: [{ timestamp: NOW, cpuPercent: null, memoryBytes: null, playersOnline: null, dataDiskFreeBytes: 10000, serverDiskFreeBytes: 10000, extra: SECRET }],
    alerts: [{ id: 'server-failed', title: 'Server failed', detail: SECRET, severity: 'error', since: NOW }],
  };
  const world = {
    id: 'world-1', name: 'Private world', folder: config.levelName, version: config.version, seed: config.seed, configuration: config,
    source: 'created', createdAt: NOW, updatedAt: NOW, lastUsedAt: null, status: 'ready', sizeBytes: 10, lastModifiedAt: null,
  };
  const players = [
    { id: `xuid:${XUID}`, xuid: XUID, name: 'Alice', online: true, firstSeenAt: NOW, lastSeenAt: NOW },
    { id: `xuid:${SECOND_XUID}`, xuid: null, name: 'Player 9876', online: false, firstSeenAt: NOW, lastSeenAt: NOW },
    { id: 'name:numeric', xuid: null, name: '2535412894129865', online: false, firstSeenAt: NOW, lastSeenAt: NOW },
  ];
  const audits: string[] = [];
  const dependencies = {
    auth,
    state: { getSnapshot: () => state },
    inspector: { async inspect() { return system; } },
    snapshots: {
      async getSnapshotWithDisk() { return snapshots; },
      async getArchive() { throw new Error('archive lookup reached'); },
      async createSnapshot() { throw new SnapshotManagerError(SECRET, 409); },
    },
    worldManager: { async listWorlds() { return [world]; }, getWorld: () => world, findByVersionAndFolder: () => null, isBusy: false },
    players: { list: () => players },
    bedrockConsole: { isRunning: false, getRecentLines: () => [{ id: 'secret-line', timestamp: NOW, tag: 'BDS', level: 'info', message: SECRET }] },
    pipeline: { isRunning: false, serverDirectoryPath: '/srv/bedrock', async saveConfiguration() { throw new Error(SECRET); } },
    catalog: { allowedVersionIds: () => new Set([config.version]) },
    scheduler: { getSnapshot: () => ({ error: SECRET }) },
    playitRunner: { getSetupSnapshot: () => ({ phase: 'configured', claimUrl: null, error: SECRET }) },
    portwarpRunner: {
      getSetupSnapshot: () => ({ phase: 'idle', verificationUrl: null, userCode: null, error: SECRET }),
      retry() { throw new Error(SECRET); },
    },
    chatbot: { getSnapshot: () => ({ deviceCode: null }) },
    recovery: { getSnapshot: () => recovery },
    monitoring: { getSnapshot: () => monitoring },
    tunnelProvider: 'portwarp',
    audit: { async record(_principal: unknown, action: string) { audits.push(action); }, list: () => [] },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use(express.json()); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const viewerCookie = cookieFor(auth, viewer), operatorCookie = cookieFor(auth, operator), adminCookie = cookieFor(auth, admin);
  const get = (endpoint: string, cookie?: string) => fetch(`${origin}/api/server/${endpoint}`, { headers: cookie ? { cookie } : {} });
  assert.equal((await get('logs')).status, 401);
  for (const cookie of [viewerCookie, operatorCookie]) {
    for (const endpoint of ['logs', 'audit', 'diagnostics/export', 'worlds/world-1/export', 'snapshots/snapshot-1/download']) {
      assert.equal((await get(endpoint, cookie)).status, 403, `${endpoint} must require an administrator`);
    }
    for (const endpoint of ['status', 'monitoring', 'recovery', 'snapshots']) {
      const response = await get(endpoint, cookie);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.equal(body.includes(SECRET), false, `${endpoint} exposed a raw error or log`);
      assert.equal(body.includes(XUID), false, `${endpoint} exposed a hidden XUID`);
      assert.equal(body.includes('/srv/bedrock'), false, `${endpoint} exposed the server directory`);
    }
    const result = parsePlayerList(await (await get('players', cookie)).json());
    assert.deepEqual(result.admins, []);
    assert.ok(result.players.every((player) => player.xuid === null && !player.id.startsWith('xuid:')));
    assert.ok(result.players.every((player) => !player.id.includes(XUID) && !player.name.includes(SECOND_XUID)));
    assert.equal(result.players[1]?.name, 'Identité indisponible', 'XUID-derived suffixes are not names');
    assert.equal(result.players[2]?.name, 'Identité indisponible', 'numeric-only identities are treated as incomplete');
    const repeated = parsePlayerList(await (await get('players', cookie)).json());
    assert.equal(result.players[0]?.id, repeated.players[0]?.id, 'opaque IDs remain stable within a server process');
    const worlds = await (await get('worlds', cookie)).json() as { worlds: Array<{ seed: string | null; configuration: { adminXuids: string[] } }> };
    assert.deepEqual(worlds.worlds[0]?.configuration.adminXuids, []);
    assert.equal(worlds.worlds[0]?.seed, cookie === viewerCookie ? null : config.seed);
  }
  const failedSave = await fetch(`${origin}/api/server/configuration`, {
    method: 'POST', headers: { cookie: operatorCookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ config: { ...config, adminXuids: [] } }),
  });
  assert.equal(failedSave.status, 500);
  assert.equal((await failedSave.text()).includes(SECRET), false, 'unexpected write errors must not expose raw logs or paths');

  const createSnapshot = (cookie: string) => fetch(`${origin}/api/server/worlds/world-1/snapshots`, {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
  });
  const operatorSnapshot = await createSnapshot(operatorCookie);
  assert.equal(operatorSnapshot.status, 409);
  assert.equal((await operatorSnapshot.text()).includes(SECRET), false, 'typed snapshot errors can contain Bedrock output');
  const adminSnapshot = await createSnapshot(adminCookie);
  assert.equal(adminSnapshot.status, 409);
  assert.ok((await adminSnapshot.text()).includes(SECRET), 'administrators retain snapshot failure details');

  const retry = (cookie: string) => fetch(`${origin}/api/server/portwarp/retry`, {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
  });
  const operatorRetry = await retry(operatorCookie);
  assert.equal(operatorRetry.status, 409);
  assert.equal((await operatorRetry.text()).includes(SECRET), false, 'setup failures must not bypass status redaction');
  const adminRetry = await retry(adminCookie);
  assert.equal(adminRetry.status, 409);
  assert.ok((await adminRetry.text()).includes(SECRET), 'administrators retain detailed setup failures');

  const raw = await (await get('logs', adminCookie)).text();
  assert.ok(raw.includes(XUID), 'administrators retain the raw console');
  const adminPlayers = parsePlayerList(await (await get('players', adminCookie)).json());
  assert.equal(adminPlayers.players[0]?.xuid, XUID);
  assert.deepEqual(adminPlayers.admins, [XUID]);
  const adminStatus = await (await get('status', adminCookie)).text();
  assert.ok(adminStatus.includes(SECRET));
  assert.ok(adminStatus.includes('/srv/bedrock'));

  const reportResponse = await get('diagnostics/export', adminCookie);
  assert.equal(reportResponse.status, 200);
  const reportText = await reportResponse.text();
  for (const secret of ['Alice', XUID, 'private-token-marker', '/private/secret/path', 'private-seed']) {
    assert.equal(reportText.includes(secret), false, `${secret} should be omitted even when unlabelled`);
  }
  const report = JSON.parse(reportText) as { schemaVersion: number; recentLogs: unknown[]; monitoring: { samples: Array<Record<string, unknown>> } };
  assert.equal(report.schemaVersion, 2);
  assert.deepEqual(report.recentLogs, []);
  assert.equal(report.monitoring.samples[0]?.extra, undefined);
  assert.ok(audits.includes('diagnostic-export-requested'));
});
