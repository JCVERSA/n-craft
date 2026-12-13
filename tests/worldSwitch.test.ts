import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { BedrockConsole } from '../src/bedrock/console.ts';
import { DeployPipeline } from '../src/bedrock/deployPipeline.ts';
import { BedrockSnapshotManager } from '../src/bedrock/snapshots.ts';
import { selectWorldInProperties } from '../src/bedrock/currentWorldPreflight.ts';
import { WorldSwitchJournalStore } from '../src/bedrock/worldSwitchJournal.ts';
import { WorldManager } from '../src/bedrock/worldManager.ts';
import { StateStore } from '../src/state.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const config: DeployConfiguration = { version: '1.21.131.1', serverName: 'Fixture', levelName: 'OldWorld', gamemode: 'survival', difficulty: 'normal', maxPlayers: 10, adminXuids: ['1234567890123456'], seed: 'old-seed', viewDistance: 8, allowCheats: false, eulaAccepted: true };
const properties = '# preserved\r\nserver-name=Fixture\r\nlevel-name = OldWorld  \r\nonline-mode=true\r\ncustom=keep\r\n';
const script = [
  '#!/bin/sh', 'mode=$(cat mode 2>/dev/null || true)',
  '[ "$mode" = fail ] && { echo startup-failed >&2; exit 7; }',
  'if [ "$mode" = hang ]; then echo "IPv4 supported, port: 19132"; else echo "[INFO] Server started."; fi',
  'while IFS= read -r line; do',
  '  if [ "$line" = stop ]; then { [ "$mode" = ignore-stop ] || [ "$mode" = orphan ]; } && continue; exit 0; fi',
  'done',
  'if [ "$mode" = orphan ]; then while :; do sleep 1; done; fi',
].join('\n');

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession({ setHeader(_name: string, value: string) { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return cookie;
}
async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await delay(10); }
}

async function fixture(context: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-world-switch-'));
  const data = path.join(root, 'data');
  const serverDirectory = path.join(root, 'bedrock', 'server');
  const oldWorld = path.join(serverDirectory, 'worlds', config.levelName);
  await mkdir(path.join(oldWorld, 'db'), { recursive: true });
  await writeFile(path.join(oldWorld, 'level.dat'), 'old-level');
  await writeFile(path.join(oldWorld, 'db', 'CURRENT'), 'old-db');
  await writeFile(path.join(serverDirectory, 'server.properties'), properties);
  await writeFile(path.join(serverDirectory, 'bedrock_server'), script, { mode: 0o755 });
  const state = new StateStore(data); await state.initialize(); await state.setActiveConfig(config);
  const worlds = new WorldManager(data, serverDirectory); await worlds.initialize(config);
  const target = await worlds.resolveForDeployment({ ...config, seed: '' }, { mode: 'new', name: 'Target fixture' });
  const targetWorld = path.join(worlds.worldsDirectory, target.configuration.levelName);
  await mkdir(path.join(targetWorld, 'db'), { recursive: true });
  await writeFile(path.join(targetWorld, 'level.dat'), 'target-level');
  await writeFile(path.join(targetWorld, 'db', 'CURRENT'), 'target-db');
  const bedrock = new BedrockConsole(data);
  const inspector = { inspect: async () => ({ deployReady: true, bedrockBinary: { ok: true } }) } as unknown as ConstructorParameters<typeof DeployPipeline>[2];
  const oldStart = process.env.BDS_START_TIMEOUT_MS; const oldStop = process.env.BDS_STOP_TIMEOUT_MS;
  process.env.BDS_START_TIMEOUT_MS = '1000'; process.env.BDS_STOP_TIMEOUT_MS = '1000';
  const pipeline = new DeployPipeline(state, bedrock, inspector, data, serverDirectory, () => undefined, undefined, worlds, { ensureForBinary: async () => undefined, libraryDirectories: () => [] });
  if (oldStart === undefined) delete process.env.BDS_START_TIMEOUT_MS; else process.env.BDS_START_TIMEOUT_MS = oldStart;
  if (oldStop === undefined) delete process.env.BDS_STOP_TIMEOUT_MS; else process.env.BDS_STOP_TIMEOUT_MS = oldStop;
  await pipeline.initializeWorldSwitchRecovery();
  const snapshots = new BedrockSnapshotManager(data, worlds, bedrock, state, () => pipeline.isRunning || pipeline.isShuttingDown); await snapshots.initialize();
  const auth = new PanelAuthService('world-switch-fixture-owner-token-more-than-thirty-two-bytes', data); await auth.initialize();
  for (const role of ['viewer', 'operator', 'admin'] as const) await auth.createUser(`switch-${role}`, `switch-${role}-password-long`, role);
  const principal = async (role: 'viewer' | 'operator' | 'admin') => (await auth.authenticate({ username: `switch-${role}`, password: `switch-${role}-password-long` }))!;
  const cookies = { viewer: cookieFor(auth, await principal('viewer')), operator: cookieFor(auth, await principal('operator')), admin: cookieFor(auth, await principal('admin')) };
  let schedulerPhase = 'idle';
  const events: string[] = [];
  const dependencies = { auth, state, pipeline, bedrockConsole: bedrock, worldManager: worlds, snapshots,
    catalog: { allowedVersionIds: () => new Set([config.version]) },
    scheduler: { getSnapshot: () => ({ phase: schedulerPhase }) },
    recovery: {
      async prepareManualStart() { await state.updateServer({ desiredRunning: true }); },
      async prepareManualStop() { await state.updateServer({ desiredRunning: false }); },
    },
    audit: { async record(_actor: unknown, event: string) { events.push(event); } },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use(express.json()); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (endpoint: string, cookie: string, body: unknown, requestOrigin = origin) => fetch(`${origin}/api/server/${endpoint}`, {
    method: 'POST', headers: { cookie, origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  context.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await snapshots.shutdown(); await pipeline.shutdown(); await bedrock.close(); await state.flush();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const start = async (mode = 'normal') => {
    await writeFile(path.join(serverDirectory, 'mode'), mode);
    pipeline.startExisting();
    await until(() => state.getSnapshot().server.status === 'running' && !pipeline.isRunning, 'fixture startup');
  };
  return { root, data, serverDirectory, oldWorld, targetWorld, target, state, worlds, bedrock, pipeline, snapshots, cookies, send, start, inspector, events, setPhase(value: string) { schedulerPhase = value; } };
}

test('authenticated switch gracefully stops the old child and starts the selected configuration without modifying world files', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context); await f.start();
  const originalInfo = await lstat(path.join(f.serverDirectory, 'server.properties'));
  const oldPid = f.bedrock.pid;
  const endpoint = `worlds/${f.target.worldId}/switch`;
  assert.equal((await f.send(endpoint, '', { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 401);
  assert.equal((await f.send(endpoint, f.cookies.viewer, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 403);
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' }, 'https://elsewhere.invalid')).status, 403);
  assert.equal((await f.send(endpoint, f.cookies.operator, {})).status, 400);
  f.setPhase('countdown'); assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409); f.setPhase('idle');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reserved = f.worlds.withExclusiveOperation(() => gate);
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409);
  release(); await reserved;
  const response = await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 200);
  const result = await response.json() as { configurationApplied: boolean; startupConfirmed: boolean; worldIdentityVerified: boolean; world: { id: string } };
  assert.deepEqual([result.configurationApplied, result.startupConfirmed, result.worldIdentityVerified, result.world.id], [true, true, false, f.target.worldId]);
  assert.notEqual(f.bedrock.pid, oldPid);
  assert.equal(f.state.getSnapshot().activeConfig?.levelName, f.target.configuration.levelName);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName));
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'level.dat'), 'utf8'), 'target-level');
  const backupName = (await readdir(f.serverDirectory)).find((name) => name.startsWith('server.properties.ncraft-backup-'));
  assert.ok(backupName);
  const backup = path.join(f.serverDirectory, backupName);
  const backupInfo = await lstat(backup);
  assert.equal(await readFile(backup, 'utf8'), properties);
  assert.notEqual(backupInfo.ino, originalInfo.ino, 'independent copy cannot leave the live original hard-linked after a crash');
  assert.equal(backupInfo.nlink, 1);
  assert.equal((await lstat(path.join(f.serverDirectory, 'server.properties'))).nlink, 1);
  assert.deepEqual([backupInfo.uid, backupInfo.gid, backupInfo.mode], [originalInfo.uid, originalInfo.gid, originalInfo.mode]);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
  assert.ok(f.events.includes('world-switch-configured'));
});

test('a stopped server switches only a registered same-version world; legacy paths cannot bypass the switch', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const denied = await f.send('deploy', f.cookies.operator, { config, world: { mode: 'existing', id: f.target.worldId } });
  assert.equal(denied.status, 409);
  assert.match(await denied.text(), /Changer de monde/);
  const attemptedSettingsSwitch = await f.send('configuration', f.cookies.operator, { config: { ...config, adminXuids: [], levelName: f.target.configuration.levelName } });
  assert.equal(attemptedSettingsSwitch.status, 409);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  await assert.rejects(f.pipeline.saveConfiguration({ ...config, levelName: f.target.configuration.levelName }), /monde/i);
  const unknown = await f.send('worlds/not-registered/switch', f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(unknown.status, 404);
  const other = await f.worlds.resolveForDeployment({ ...config, version: '1.20.0.20' }, { mode: 'new', name: 'Different version' });
  const mismatch = await f.send(`worlds/${other.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(mismatch.status, 409);
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { worldIdentityVerified: boolean }).worldIdentityVerified, false);
  assert.equal(f.state.getSnapshot().server.status, 'running');
  assert.equal(f.state.getSnapshot().activeConfig?.levelName, f.target.configuration.levelName);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('new-world deployment cannot select a registered existing world by forging its config folder', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const response = await f.send('deploy', f.cookies.operator, {
    config: { ...config, adminXuids: [], levelName: f.target.configuration.levelName },
    world: { mode: 'new', name: 'Fresh fixture' },
  });
  assert.equal(response.status, 202);
  const result = await response.json() as { accepted: boolean; worldId: string };
  assert.equal(result.accepted, true);
  assert.notEqual(result.worldId, f.target.worldId);
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'new-world deployment');
  const selected = f.state.getSnapshot().activeConfig?.levelName;
  assert.match(selected ?? '', /^ncraft_[0-9a-f]+$/);
  assert.notEqual(selected, f.target.configuration.levelName);
  assert.notEqual(selected, config.levelName);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('an immediately failing replacement rolls back configuration and leaves both worlds untouched', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context); await f.start();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'fail');
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 502);
  assert.equal(f.bedrock.pid, null);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
  assert.ok(f.events.includes('world-switch-failed'));
});

test('a failed state write rolls back the in-memory and durable selection before clearing the marker', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  // StateStore mutates memory before persisting. Fail precisely when the new
  // active configuration is first about to be written, not during preflight.
  const internal = f.state as unknown as { persist: () => Promise<void> };
  const persist = internal.persist.bind(f.state);
  let injected = false;
  internal.persist = () => {
    if (!injected && f.state.getSnapshot().activeConfig?.levelName === f.target.configuration.levelName) {
      injected = true;
      return Promise.reject(new Error('injected state persistence failure'));
    }
    return persist();
  };
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 502);
  assert.equal(injected, true);
  assert.equal(f.bedrock.pid, null, 'the ready replacement must stop before rollback');
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  const saved = JSON.parse(await readFile(path.join(f.data, 'state.json'), 'utf8')) as { activeConfig: DeployConfiguration };
  assert.deepEqual(saved.activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('an unready child leaves a recovery marker until an admin stops it and explicitly restores', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context); await f.start();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'hang');
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { recoveryRequired?: boolean }).recoveryRequired, true);
  assert.equal(f.bedrock.isRunning, true);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, true);
  assert.throws(() => f.pipeline.startExisting(), /opération/i);
  await assert.rejects(f.snapshots.createSnapshot(f.target.worldId), /opération/i);
  assert.equal((await f.send('world-switch/recover', '', { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 401);
  assert.equal((await f.send('world-switch/recover', f.cookies.operator, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 403);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' }, 'https://elsewhere.invalid')).status, 403);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, {})).status, 400);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 409);
  assert.equal((await f.send('stop', f.cookies.operator, {})).status, 200, 'explicit manual stop is available while recovery is pending');
  const recovered = await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' });
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { recovered: true, serverStarted: false });
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
});

test('missing, symlinked, or ambiguous targets and an unresponsive old server never trigger a replacement', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context); await f.start('ignore-stop');
  const oldPid = f.bedrock.pid;
  const endpoint = `worlds/${f.target.worldId}/switch`;
  await symlink('/tmp', path.join(f.targetWorld, 'unsafe'));
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409);
  await rm(path.join(f.targetWorld, 'unsafe'));
  const shared = path.join(f.root, 'shared-file');
  await writeFile(shared, 'external bytes');
  await link(shared, path.join(f.targetWorld, 'db', 'hard-link'));
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409);
  assert.equal(await readFile(shared, 'utf8'), 'external bytes');
  await rm(path.join(f.targetWorld, 'db', 'hard-link'));
  const dat = path.join(f.targetWorld, 'level.dat'); await rename(dat, `${dat}.saved`);
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409);
  await rename(`${dat}.saved`, dat);
  await writeFile(path.join(f.serverDirectory, 'server.properties'), `${properties}level-name=Other\n`);
  assert.equal((await f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' })).status, 409);
  await writeFile(path.join(f.serverDirectory, 'server.properties'), properties);
  const waiting = f.send(endpoint, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  await until(() => f.state.getSnapshot().server.status === 'stopping', 'graceful stop');
  const marker = JSON.parse(await readFile(path.join(f.data, '.ncraft-world-switch.pending.json'), 'utf8')) as { previousProperties: string };
  assert.equal(marker.previousProperties, properties, 'crash marker is durable before requesting the old child to stop');
  const failedStop = await waiting;
  assert.equal(failedStop.status, 409);
  assert.equal((await failedStop.json() as { recoveryRequired: boolean }).recoveryRequired, true);
  assert.equal(f.bedrock.pid, oldPid);
  assert.equal(f.bedrock.isRunning, true, 'old child is never force-killed to switch worlds');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('a durable interrupted-switch marker blocks future work and refuses to overwrite external edits', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const targetProperties = selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName);
  const journal = new WorldSwitchJournalStore(f.data, f.serverDirectory);
  await journal.create({ schemaVersion: 1, serverDirectory: f.serverDirectory, previousConfig: config, targetWorldId: f.target.worldId,
    targetLevelName: f.target.configuration.levelName, targetSeed: '', previousProperties: properties, targetProperties });
  await writeFile(path.join(f.serverDirectory, 'server.properties'), targetProperties);
  const replacement = new DeployPipeline(f.state, f.bedrock, f.inspector, f.data, f.serverDirectory, () => undefined, undefined, f.worlds, { ensureForBinary: async () => undefined, libraryDirectories: () => [] });
  await replacement.initializeWorldSwitchRecovery();
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  assert.throws(() => replacement.startExisting(), /opération/i);
  const external = `${targetProperties}external-edit=true\n`;
  await writeFile(path.join(f.serverDirectory, 'server.properties'), external);
  await assert.rejects(replacement.recoverWorldSwitch(), /changé/);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), external);
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  await writeFile(path.join(f.serverDirectory, 'server.properties'), targetProperties);
  await f.state.setActiveConfig({ ...config, serverName: 'External change' });
  await assert.rejects(replacement.recoverWorldSwitch(), /configuration active a changé/);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), targetProperties);
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  await f.state.setActiveConfig(config);
  // A direct disk edit may leave StateStore's in-memory active config unchanged.
  const stateFile = path.join(f.data, 'state.json');
  const savedState = JSON.parse(await readFile(stateFile, 'utf8')) as { activeConfig: DeployConfiguration };
  savedState.activeConfig.serverName = 'Externally edited on disk';
  await writeFile(stateFile, `${JSON.stringify(savedState)}\n`);
  await assert.rejects(replacement.recoverWorldSwitch(), /configuration enregistrée a changé/);
  assert.equal((JSON.parse(await readFile(stateFile, 'utf8')) as { activeConfig: DeployConfiguration }).activeConfig.serverName, 'Externally edited on disk');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), targetProperties);
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  await f.state.setActiveConfig(config);
  await replacement.recoverWorldSwitch();
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(replacement.isWorldSwitchRecoveryRequired, false);
});

test('an incomplete journal fails closed without modifying configuration or worlds', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  await writeFile(path.join(f.data, '.ncraft-world-switch.pending.json'), '{"schemaVersion":', { mode: 0o600 });
  const replacement = new DeployPipeline(f.state, f.bedrock, f.inspector, f.data, f.serverDirectory, () => undefined, undefined, f.worlds,
    { ensureForBinary: async () => undefined, libraryDirectories: () => [] });
  await replacement.initializeWorldSwitchRecovery();
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  assert.throws(() => replacement.startExisting(), /opération/i);
  await assert.rejects(replacement.recoverWorldSwitch());
  assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('a killed panel leaves a marker that blocks restart even when its old child is orphaned', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux process-group fixture');
  const f = await fixture(context);
  await writeFile(path.join(f.serverDirectory, 'mode'), 'orphan');
  const moduleUrl = (relative: string) => JSON.stringify(pathToFileURL(path.join(process.cwd(), relative)).href);
  const childScript = path.join(f.root, 'crash-switch.mjs');
  await writeFile(childScript, `
    import { StateStore } from ${moduleUrl('src/state.ts')};
    import { WorldManager } from ${moduleUrl('src/bedrock/worldManager.ts')};
    import { BedrockConsole } from ${moduleUrl('src/bedrock/console.ts')};
    import { DeployPipeline } from ${moduleUrl('src/bedrock/deployPipeline.ts')};
    const state = new StateStore(process.env.FIXTURE_DATA); await state.initialize();
    const worlds = new WorldManager(process.env.FIXTURE_DATA, process.env.FIXTURE_SERVER);
    await worlds.initialize(state.getSnapshot().activeConfig);
    const bedrock = new BedrockConsole(process.env.FIXTURE_DATA);
    const inspector = { inspect: async () => ({ deployReady: true, bedrockBinary: { ok: true } }) };
    const support = { ensureForBinary: async () => {}, libraryDirectories: () => [] };
    const pipeline = new DeployPipeline(state, bedrock, inspector, process.env.FIXTURE_DATA, process.env.FIXTURE_SERVER, () => undefined, undefined, worlds, support);
    await pipeline.initializeWorldSwitchRecovery(); pipeline.startExisting();
    while (!bedrock.isReady || pipeline.isRunning) await new Promise(resolve => setTimeout(resolve, 10));
    await pipeline.switchWorld(process.env.FIXTURE_WORLD);
  `);
  const child = spawn(process.execPath, ['--import', 'tsx', childScript], {
    cwd: process.cwd(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FIXTURE_DATA: f.data, FIXTURE_SERVER: f.serverDirectory, FIXTURE_WORLD: f.target.worldId,
      BDS_START_TIMEOUT_MS: '10000', BDS_STOP_TIMEOUT_MS: '10000' },
  });
  let log = '';
  child.stdout.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  try {
    const deadline = Date.now() + 8_000;
    let orphanPid: number | null = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Fixture panel exited before stop: ${log}`);
      const snapshot = JSON.parse(await readFile(path.join(f.data, 'state.json'), 'utf8')) as { server: { status: string; pid: number | null } };
      if (snapshot.server.status === 'stopping') { orphanPid = snapshot.server.pid; break; }
      await delay(20);
    }
    assert.ok(orphanPid, `fixture never reached graceful stop: ${log}`);
    const marker = path.join(f.data, '.ncraft-world-switch.pending.json');
    assert.ok((await readFile(marker, 'utf8')).includes('previousProperties'));
    const exited = once(child, 'exit');
    assert.ok(child.pid);
    process.kill(child.pid, 'SIGKILL'); // Kill only the synthetic panel, leaving its fixture child alive.
    await exited;
    assert.doesNotThrow(() => process.kill(orphanPid!, 0), 'the old fixture must survive a panel-only crash');

    const state = new StateStore(f.data); await state.initialize();
    const worlds = new WorldManager(f.data, f.serverDirectory); await worlds.initialize(state.getSnapshot().activeConfig);
    const bedrock = new BedrockConsole(f.data);
    const replacement = new DeployPipeline(state, bedrock, f.inspector, f.data, f.serverDirectory, () => undefined, undefined, worlds,
      { ensureForBinary: async () => undefined, libraryDirectories: () => [] });
    await replacement.initializeWorldSwitchRecovery();
    assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
    assert.throws(() => replacement.startExisting(), /opération/i);
    assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
    // Explicitly stop the isolated orphan before recovery. In production the
    // operator must independently establish that no orphan/external process remains.
    process.kill(-child.pid!, 'SIGKILL');
    const stopDeadline = Date.now() + 5_000;
    let orphanStopped = false;
    while (Date.now() < stopDeadline) {
      const status = await readFile(`/proc/${orphanPid}/status`, 'utf8').catch(() => '');
      if (!status || /^State:\s+Z/m.test(status)) { orphanStopped = true; break; }
      await delay(20);
    }
    assert.equal(orphanStopped, true, 'fixture orphan must no longer be running before recovery');
    await replacement.recoverWorldSwitch();
    assert.equal(replacement.isWorldSwitchRecoveryRequired, false);
    assert.deepEqual(state.getSnapshot().activeConfig, config);
    assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
    assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
    await bedrock.close();
  } finally {
    if (child.pid) {
      const parentAlive = child.exitCode === null && child.signalCode === null;
      const exited = parentAlive ? once(child, 'exit').catch(() => undefined) : null;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      await exited;
    }
  }
});

test('a killed panel recovers after the new configuration was persisted but before commit', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux process-group fixture');
  const f = await fixture(context);
  const moduleUrl = (relative: string) => JSON.stringify(pathToFileURL(path.join(process.cwd(), relative)).href);
  const childScript = path.join(f.root, 'crash-after-selection.mjs');
  await writeFile(childScript, `
    import { StateStore } from ${moduleUrl('src/state.ts')};
    import { WorldManager } from ${moduleUrl('src/bedrock/worldManager.ts')};
    import { BedrockConsole } from ${moduleUrl('src/bedrock/console.ts')};
    import { DeployPipeline } from ${moduleUrl('src/bedrock/deployPipeline.ts')};
    const state = new StateStore(process.env.FIXTURE_DATA); await state.initialize();
    const worlds = new WorldManager(process.env.FIXTURE_DATA, process.env.FIXTURE_SERVER);
    await worlds.initialize(state.getSnapshot().activeConfig);
    const bedrock = new BedrockConsole(process.env.FIXTURE_DATA);
    const inspector = { inspect: async () => ({ deployReady: true, bedrockBinary: { ok: true } }) };
    const support = { ensureForBinary: async () => {}, libraryDirectories: () => [] };
    const pipeline = new DeployPipeline(state, bedrock, inspector, process.env.FIXTURE_DATA, process.env.FIXTURE_SERVER, () => undefined, undefined, worlds, support);
    await pipeline.initializeWorldSwitchRecovery();
    const setActive = state.setActiveConfig.bind(state);
    state.setActiveConfig = async config => {
      await setActive(config);
      if (config && config.levelName !== ${JSON.stringify(config.levelName)}) {
        console.log('TARGET_STATE_SYNCED');
        await new Promise(() => setInterval(() => {}, 1000));
      }
    };
    await pipeline.switchWorld(process.env.FIXTURE_WORLD);
  `);
  const child = spawn(process.execPath, ['--import', 'tsx', childScript], {
    cwd: process.cwd(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FIXTURE_DATA: f.data, FIXTURE_SERVER: f.serverDirectory, FIXTURE_WORLD: f.target.worldId,
      BDS_START_TIMEOUT_MS: '10000', BDS_STOP_TIMEOUT_MS: '10000' },
  });
  let log = '';
  child.stdout.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  try {
    await until(() => log.includes('TARGET_STATE_SYNCED') || child.exitCode !== null, 'target state persistence');
    assert.ok(log.includes('TARGET_STATE_SYNCED'), `fixture did not persist target state: ${log}`);
    const targetProperties = selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName);
    assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), targetProperties);
    const diskState = JSON.parse(await readFile(path.join(f.data, 'state.json'), 'utf8')) as { activeConfig: DeployConfiguration };
    assert.equal(diskState.activeConfig.levelName, f.target.configuration.levelName);
    assert.ok((await readFile(path.join(f.data, '.ncraft-world-switch.pending.json'), 'utf8')).includes('previousProperties'));
    const exited = once(child, 'exit');
    assert.ok(child.pid);
    process.kill(-child.pid, 'SIGKILL'); // Only the synthetic panel and its child.
    await exited;

    const state = new StateStore(f.data); await state.initialize();
    const worlds = new WorldManager(f.data, f.serverDirectory); await worlds.initialize(state.getSnapshot().activeConfig);
    const bedrock = new BedrockConsole(f.data);
    const replacement = new DeployPipeline(state, bedrock, f.inspector, f.data, f.serverDirectory, () => undefined, undefined, worlds,
      { ensureForBinary: async () => undefined, libraryDirectories: () => [] });
    await replacement.initializeWorldSwitchRecovery();
    assert.equal(replacement.isWorldSwitchRecoveryRequired, true);
    assert.throws(() => replacement.startExisting(), /opération/i);
    await replacement.recoverWorldSwitch();
    assert.equal(replacement.isWorldSwitchRecoveryRequired, false);
    assert.deepEqual(state.getSnapshot().activeConfig, config);
    assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
    const restoredDisk = JSON.parse(await readFile(path.join(f.data, 'state.json'), 'utf8')) as { activeConfig: DeployConfiguration };
    assert.deepEqual(restoredDisk.activeConfig, config);
    assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
    assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
    await bedrock.close();
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      process.kill(-child.pid, 'SIGKILL');
      await once(child, 'exit').catch(() => undefined);
    }
  }
});

test('a completed journal slot can be reused for a later confirmed switch', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const originalWorld = f.worlds.findByVersionAndFolder(config.version, config.levelName);
  assert.ok(originalWorld);
  const first = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(first.status, 200);
  const marker = path.join(f.data, '.ncraft-world-switch.pending.json');
  assert.equal((JSON.parse(await readFile(marker, 'utf8')) as { status: string }).status, 'complete');
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), false);
  const second = await f.send(`worlds/${originalWorld.id}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(second.status, 200);
  assert.equal((JSON.parse(await readFile(marker, 'utf8')) as { status: string }).status, 'complete');
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), false);
  assert.equal(f.state.getSnapshot().activeConfig?.levelName, config.levelName);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});

test('a completion directory sync failure re-establishes pending intent before any rollback', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const marker = path.join(f.data, '.ncraft-world-switch.pending.json');
  const control = (f.pipeline as unknown as { worldSwitchJournal: {
    sync: () => Promise<void>;
    ensurePending: WorldSwitchJournalStore['ensurePending'];
  } }).worldSwitchJournal;
  const sync = control.sync.bind(control);
  let injected = false;
  control.sync = async () => {
    const record = JSON.parse(await readFile(marker, 'utf8')) as { status: string };
    if (!injected && record.status === 'complete') {
      injected = true;
      const saved = JSON.parse(await readFile(f.state.filePath, 'utf8')) as { activeConfig: DeployConfiguration };
      assert.equal(saved.activeConfig.levelName, f.target.configuration.levelName, 'selected state is persisted before the commit record');
      assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'),
        selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName));
      throw new Error('injected directory sync failure after commit rename');
    }
    await sync();
  };
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { recoveryRequired: boolean }).recoveryRequired, true);
  assert.equal(injected, true);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, true);
  assert.equal(f.bedrock.isReady, true, 'an uncertain commit must not start an automatic rollback');
  assert.equal((JSON.parse(await readFile(marker, 'utf8')) as { status: string }).status, 'pending');
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), true, 'a new panel sees the restored pending intent');
  assert.equal((await f.send('stop', f.cookies.operator, {})).status, 200);

  // Simulate another interruption immediately after recovery has durably
  // reinstated pending intent and before it touches the selected properties.
  const ensurePending = control.ensurePending.bind(control);
  control.ensurePending = async (...args) => {
    await ensurePending(...args);
    throw new Error('injected interruption before recovery changes');
  };
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 409);
  assert.equal((JSON.parse(await readFile(marker, 'utf8')) as { status: string }).status, 'pending');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'),
    selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName));
  control.ensurePending = ensurePending;
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 200);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
});

test('if pending intent cannot be reinstated, an uncertain completed record is never rolled back implicitly', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const marker = path.join(f.data, '.ncraft-world-switch.pending.json');
  const control = (f.pipeline as unknown as { worldSwitchJournal: {
    sync: () => Promise<void>;
    ensurePending: WorldSwitchJournalStore['ensurePending'];
  } }).worldSwitchJournal;
  const sync = control.sync.bind(control);
  const ensurePending = control.ensurePending.bind(control);
  let injected = false;
  control.sync = async () => {
    const record = JSON.parse(await readFile(marker, 'utf8')) as { status: string };
    if (!injected && record.status === 'complete') { injected = true; throw new Error('injected directory sync failure'); }
    await sync();
  };
  control.ensurePending = async () => { throw new Error('injected failure reinstating pending intent'); };
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 409);
  assert.equal(injected, true);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, true);
  assert.equal(f.bedrock.isReady, true);
  assert.equal((JSON.parse(await readFile(marker, 'utf8')) as { status: string }).status, 'complete');
  // The next panel can see the completed record if storage rejected both the
  // final sync and pending restoration. The selected state was already synced.
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), false);
  const saved = JSON.parse(await readFile(f.state.filePath, 'utf8')) as { activeConfig: DeployConfiguration };
  assert.equal(saved.activeConfig.levelName, f.target.configuration.levelName);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'),
    selectWorldInProperties(properties, config.levelName, f.target.configuration.levelName));
  control.ensurePending = ensurePending;
  assert.equal((await f.send('stop', f.cookies.operator, {})).status, 200);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 200);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
});

test('a failed initial journal directory sync leaves the old child and properties untouched', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context); await f.start();
  const oldPid = f.bedrock.pid;
  const control = (f.pipeline as unknown as { worldSwitchJournal: { sync: () => Promise<void> } }).worldSwitchJournal;
  const sync = control.sync.bind(control);
  let injected = false;
  control.sync = async () => {
    if (!injected) { injected = true; throw new Error('injected journal creation sync failure'); }
    await sync();
  };
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 409);
  assert.equal(injected, true);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, true);
  assert.equal(f.bedrock.pid, oldPid);
  assert.equal(f.bedrock.isReady, true, 'the old process was never asked to stop');
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), true);
  assert.equal((await f.send('stop', f.cookies.operator, {})).status, 200);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 200);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
});

test('an interrupted rollback retains pending intent when properties and saved state are on opposite sides', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child fixture');
  const f = await fixture(context);
  const control = (f.pipeline as unknown as { worldSwitchJournal: { clear: () => Promise<void> } }).worldSwitchJournal;
  const clear = control.clear.bind(control);
  let commitFailure = false;
  control.clear = async () => {
    if (!commitFailure) { commitFailure = true; throw new Error('injected failure before commit'); }
    await clear();
  };
  const setActive = f.state.setActiveConfig.bind(f.state);
  let rollbackFailure = false;
  f.state.setActiveConfig = async (value) => {
    if (commitFailure && !rollbackFailure && value?.levelName === config.levelName) {
      rollbackFailure = true;
      throw new Error('injected rollback state failure');
    }
    await setActive(value);
  };
  const response = await f.send(`worlds/${f.target.worldId}/switch`, f.cookies.operator, { confirm: 'SWITCH_BEDROCK_WORLD' });
  assert.equal(response.status, 409);
  assert.equal(commitFailure, true);
  assert.equal(rollbackFailure, true);
  assert.equal(f.bedrock.pid, null);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, true);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(f.state.getSnapshot().activeConfig?.levelName, f.target.configuration.levelName);
  assert.equal((JSON.parse(await readFile(f.state.filePath, 'utf8')) as { activeConfig: DeployConfiguration }).activeConfig.levelName, f.target.configuration.levelName);
  assert.equal(await new WorldSwitchJournalStore(f.data, f.serverDirectory).exists(), true);
  assert.equal((await f.send('world-switch/recover', f.cookies.admin, { confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' })).status, 200);
  assert.equal(f.pipeline.isWorldSwitchRecoveryRequired, false);
  assert.deepEqual(f.state.getSnapshot().activeConfig, config);
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(f.oldWorld, 'db', 'CURRENT'), 'utf8'), 'old-db');
  assert.equal(await readFile(path.join(f.targetWorld, 'db', 'CURRENT'), 'utf8'), 'target-db');
});
