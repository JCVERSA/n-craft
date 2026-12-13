import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { BedrockConsole } from '../src/bedrock/console.ts';
import { DeployPipeline } from '../src/bedrock/deployPipeline.ts';
import { BedrockRestartScheduler } from '../src/bedrock/scheduler.ts';
import { BedrockSnapshotManager } from '../src/bedrock/snapshots.ts';
import { WorldManager } from '../src/bedrock/worldManager.ts';
import { StateStore } from '../src/state.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import type { BedrockRuntimeSupport } from '../src/bedrock/runtimeDependencies.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const config: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Fixture', levelName: 'FixtureWorld',
  gamemode: 'survival', difficulty: 'normal', maxPlayers: 10,
  adminXuids: ['1234567890123456'], seed: 'fixture', viewDistance: 8,
  allowCheats: false, eulaAccepted: true,
};
const runtime: BedrockRuntimeSupport = { ensureForBinary: async () => undefined, libraryDirectories: () => [] };
const script = [
  '#!/bin/sh',
  'mode=$(cat mode 2>/dev/null || true)',
  'if [ "$mode" = slow ]; then sleep 0.7; fi',
  'if [ "$mode" = exit ]; then echo "startup failed" >&2; exit 7; fi',
  'if [ "$mode" = hang ] || [ "$mode" = misleading ]; then',
  '  echo "IPv4 supported, port: 19132: Used for gameplay"',
  '  [ "$mode" = misleading ] && echo "[INFO] Server started but world loading failed"',
  '  while IFS= read -r line; do [ "$line" = stop ] && exit 0; done',
  '  exit 0',
  'fi',
  'printf "[2026-10-29 10:05:57:718 INFO] Server started.\\n"',
  'while IFS= read -r line; do',
  '  [ "$line" = exit-clean ] && exit 0',
  '  if [ "$line" = "save query" ]; then',
  '    printf "Data saved. Files are now ready to be copied.\\nworlds/FixtureWorld/level.dat: 20, worlds/FixtureWorld/db/CURRENT: 17\\n"',
  '    continue',
  '  fi',
  '  [ "$line" = stop ] || continue',
  '  [ "$mode" = bad-stop ] && exit 7',
  '  [ "$mode" != ignore-stop ] && exit 0',
  'done',
  '',
].join('\n');

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let value = '';
  auth.createSession({ setHeader(_name: string, header: string) { value = header.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return value;
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await delay(10);
  }
}

async function fixture(context: TestContext, options: { stopTimeoutMs?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-operational-restart-'));
  const data = path.join(root, 'data');
  const serverDirectory = path.join(root, 'bedrock', 'server');
  const worldDirectory = path.join(serverDirectory, 'worlds', config.levelName);
  await mkdir(path.join(worldDirectory, 'db'), { recursive: true });
  await writeFile(path.join(worldDirectory, 'level.dat'), 'original world bytes');
  await writeFile(path.join(worldDirectory, 'db', 'CURRENT'), 'original database');
  await writeFile(path.join(serverDirectory, 'server.properties'), 'level-name=FixtureWorld\nonline-mode=true\ncustom-setting=keep\n');
  await writeFile(path.join(serverDirectory, 'bedrock_server'), script, { mode: 0o755 });
  const state = new StateStore(data);
  await state.initialize();
  await state.setActiveConfig(config);
  const worlds = new WorldManager(data, serverDirectory);
  await worlds.initialize(config);
  const record = worlds.findByVersionAndFolder(config.version, config.levelName)!;
  const bedrock = new BedrockConsole(data);
  let failPreflight = false;
  const inspector = { inspect: async () => {
    if (failPreflight) throw new Error('fixture preflight failure');
    return { deployReady: true, bedrockBinary: { ok: true } };
  } } as unknown as ConstructorParameters<typeof DeployPipeline>[2];
  const previousTimeout = process.env.BDS_START_TIMEOUT_MS;
  const previousStopTimeout = process.env.BDS_STOP_TIMEOUT_MS;
  process.env.BDS_START_TIMEOUT_MS = '1000';
  process.env.BDS_STOP_TIMEOUT_MS = String(options.stopTimeoutMs ?? 1000);
  const pipeline = new DeployPipeline(state, bedrock, inspector, data, serverDirectory, () => undefined, undefined, worlds, runtime);
  if (previousTimeout === undefined) delete process.env.BDS_START_TIMEOUT_MS; else process.env.BDS_START_TIMEOUT_MS = previousTimeout;
  if (previousStopTimeout === undefined) delete process.env.BDS_STOP_TIMEOUT_MS; else process.env.BDS_STOP_TIMEOUT_MS = previousStopTimeout;
  const snapshots = new BedrockSnapshotManager(data, worlds, bedrock, state, () => pipeline.isRunning || pipeline.isShuttingDown);
  await snapshots.initialize();
  const auth = new PanelAuthService('fixture-owner-token-longer-than-thirty-two-bytes', data);
  await auth.initialize();
  const operatorAccount = await auth.createUser('restart-operator', 'fixture-operator-password-long', 'operator');
  await auth.createUser('restart-viewer', 'fixture-viewer-password-long', 'viewer');
  const operator = (await auth.authenticate({ username: 'restart-operator', password: 'fixture-operator-password-long' }))!;
  const viewer = (await auth.authenticate({ username: 'restart-viewer', password: 'fixture-viewer-password-long' }))!;
  const owner = (await auth.authenticate({ token: 'fixture-owner-token-longer-than-thirty-two-bytes' }))!;
  const cookies = { operator: cookieFor(auth, operator), viewer: cookieFor(auth, viewer), owner: cookieFor(auth, owner) };
  let manualStopPreparations = 0;
  let schedulerPhase = 'idle';
  const auditEvents: string[] = [];
  const dependencies = {
    auth, state, pipeline, bedrockConsole: bedrock, worldManager: worlds, snapshots,
    scheduler: { getSnapshot: () => ({ phase: schedulerPhase }) },
    recovery: { async prepareManualStop() { manualStopPreparations += 1; } },
    audit: { async record(_actor: unknown, event: string) { auditEvents.push(event); } },
  } as unknown as ServerRouteDependencies;
  const app = express();
  app.use(express.json());
  app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  context.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await snapshots.shutdown();
    await pipeline.shutdown();
    await bedrock.close();
    await state.flush();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const send = (endpoint: string, cookie: string, body: unknown, requestOrigin = origin) => fetch(`${origin}/api/server/${endpoint}`, {
    method: 'POST', headers: { cookie, origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  pipeline.startExisting();
  await until(() => state.getSnapshot().server.status === 'running' && !pipeline.isRunning, 'initial fixture ready');
  return {
    root, serverDirectory, worldDirectory, state, worlds, record, bedrock, pipeline, snapshots, auth,
    operatorAccount, cookies, send, auditEvents,
    setPreflightFailure(value: boolean) { failPreflight = value; },
    setSchedulerPhase(value: string) { schedulerPhase = value; },
    getStopPreparations() { return manualStopPreparations; },
  };
}

test('manual restart requires authentication, operator role, same origin and explicit confirmation; waits for actual readiness', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  const previousPid = f.bedrock.pid;
  assert.equal((await f.send('restart', '', { confirm: 'RESTART_BEDROCK' })).status, 401);
  assert.equal((await f.send('restart', f.cookies.viewer, { confirm: 'RESTART_BEDROCK' })).status, 403);
  assert.equal((await f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' }, 'https://elsewhere.invalid')).status, 403);
  assert.equal((await f.send('restart', f.cookies.operator, {})).status, 400);
  assert.equal(f.bedrock.pid, previousPid);
  f.setSchedulerPhase('countdown');
  assert.equal((await f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' })).status, 409);
  f.setSchedulerPhase('idle');
  await f.state.updateServer({ pid: (previousPid ?? 1) + 1 });
  assert.equal((await f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' })).status, 409, 'a mismatched saved PID is not a confirmed running process');
  assert.equal(f.bedrock.pid, previousPid);
  await f.state.updateServer({ pid: previousPid });

  const transitions: string[] = [];
  f.state.on('change', (snapshot) => transitions.push(snapshot.server.status));
  await writeFile(path.join(f.serverDirectory, 'mode'), 'slow');
  let resolved = false;
  const pending = f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' }).then((response) => { resolved = true; return response; });
  await until(() => f.pipeline.isRunning && f.state.getSnapshot().server.status === 'starting', 'restart enters starting');
  assert.equal(resolved, false, 'HTTP must remain pending while the child has not reported readiness');
  assert.equal((await f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' })).status, 409);
  assert.equal((await f.send('stop', f.cookies.operator, {})).status, 409);
  assert.equal(f.getStopPreparations(), 0, 'a conflicting stop cannot change recovery intent');
  await assert.rejects(f.snapshots.createSnapshot(f.record.id), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
  const result = await pending;
  assert.equal(result.status, 200);
  const body = await result.json() as { restarted: boolean; state: { server: { status: string; pid: number }; activeConfig: { adminXuids: string[] } } };
  assert.equal(body.restarted, true);
  assert.equal(body.state.server.status, 'running');
  assert.notEqual(body.state.server.pid, previousPid);
  assert.equal(body.state.server.pid, f.bedrock.pid);
  assert.deepEqual(body.state.activeConfig.adminXuids, [], 'operators do not receive hidden XUIDs');
  for (const phase of ['stopping', 'stopped', 'starting', 'running']) assert.ok(transitions.includes(phase), phase);
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), 'level-name=FixtureWorld\nonline-mode=true\ncustom-setting=keep\n');
  assert.ok(f.auditEvents.includes('bedrock-restarted'));
});

test('restart refuses a changed or ambiguous level-name without stopping or rewriting the live world', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  const originalPid = f.bedrock.pid;
  const properties = path.join(f.serverDirectory, 'server.properties');
  const cases = [
    'level-name=DifferentWorld\nonline-mode=true\n',
    'level-name=FixtureWorld\nlevel-name=FixtureWorld\n',
    'level-name: FixtureWorld\n',
    'server-name=Fixture\n',
  ];
  for (const content of cases) {
    await writeFile(properties, content);
    const response = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
    assert.equal(response.status, 502);
    assert.match(await response.text(), /level-name/);
    assert.equal(f.bedrock.pid, originalPid);
    assert.equal(f.bedrock.isReady, true);
    assert.equal(f.state.getSnapshot().server.status, 'running');
    assert.equal(await readFile(properties, 'utf8'), content, 'the preflight must not repair the file');
    assert.equal(await readFile(path.join(f.worldDirectory, 'db', 'CURRENT'), 'utf8'), 'original database');
    await delay(0); // Let the settled lifecycle reservation be released.
  }
});

test('restart refuses a missing or redirected current world without stopping the live child', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  const originalPid = f.bedrock.pid;
  const assertRefused = async () => {
    const response = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
    assert.equal(response.status, 502);
    assert.match(await response.text(), /monde configuré.*absent, incomplet ou non sûr/);
    assert.equal(f.bedrock.pid, originalPid);
    assert.equal(f.bedrock.isReady, true);
    assert.equal(f.state.getSnapshot().server.status, 'running');
    await delay(0);
  };

  for (const entry of ['level.dat', 'db']) {
    const original = path.join(f.worldDirectory, entry);
    const saved = `${original}.fixture-saved`;
    await rename(original, saved);
    try { await assertRefused(); } finally { await rename(saved, original); }
  }
  const savedWorld = `${f.worldDirectory}.fixture-saved`;
  await rename(f.worldDirectory, savedWorld);
  try {
    await symlink(savedWorld, f.worldDirectory, 'dir');
    await assertRefused();
  } finally {
    await rm(f.worldDirectory, { force: true });
    await rename(savedWorld, f.worldDirectory);
  }
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
  assert.equal(await readFile(path.join(f.worldDirectory, 'db', 'CURRENT'), 'utf8'), 'original database');
});

test('restart rechecks world configuration after the old child closes before spawning a replacement', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context, { stopTimeoutMs: 10_000 });
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'ignore-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'post-stop preflight fixture ready');
  const originalPid = f.bedrock.pid!;
  const result = f.pipeline.restartExisting().then(() => 'unexpected success', (error: Error) => error.message);
  await until(() => f.state.getSnapshot().server.status === 'stopping' && !f.bedrock.isReady, 'waiting for fixture stop');
  const changed = 'level-name=DifferentWorld\nonline-mode=true\n';
  await writeFile(path.join(f.serverDirectory, 'server.properties'), changed);
  // The synthetic child deliberately ignores stdin stop. Terminate it with a
  // clean exit so this exercises the second comparison rather than a timeout.
  const child = (f.bedrock as unknown as { child: import('node:child_process').ChildProcess | null }).child;
  assert.equal(child?.pid, originalPid);
  child?.stdin?.write('exit-clean\n');
  assert.match(await result, /level-name/);
  assert.equal(f.bedrock.isRunning, false);
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), changed);
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
});

test('restart rechecks the current world tree after the old child closes', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context, { stopTimeoutMs: 10_000 });
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'ignore-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'post-stop world fixture ready');
  const originalPid = f.bedrock.pid!;
  const result = f.pipeline.restartExisting().then(() => 'unexpected success', (error: Error) => error.message);
  await until(() => f.state.getSnapshot().server.status === 'stopping' && !f.bedrock.isReady, 'waiting for fixture stop');
  const database = path.join(f.worldDirectory, 'db');
  const parked = `${database}.fixture-saved`;
  await rename(database, parked);
  const child = (f.bedrock as unknown as { child: import('node:child_process').ChildProcess | null }).child;
  assert.equal(child?.pid, originalPid);
  child?.stdin?.write('exit-clean\n');
  assert.match(await result, /monde configuré.*absent, incomplet ou non sûr/);
  assert.equal(f.bedrock.isRunning, false);
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(await readFile(path.join(parked, 'CURRENT'), 'utf8'), 'original database');
  await rename(parked, database);
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
});

test('restart preserves a running process on preflight failure and reports startup exit or timeout without false success', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  const initialPid = f.bedrock.pid;
  f.setPreflightFailure(true);
  const rejectedPreflight = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(rejectedPreflight.status, 502);
  assert.equal(f.bedrock.pid, initialPid);
  assert.equal(f.bedrock.isReady, true);
  assert.equal(f.state.getSnapshot().server.status, 'running');
  assert.equal(f.state.getSnapshot().pipeline.status, 'failed');
  f.setPreflightFailure(false);
  await delay(0);
  await writeFile(path.join(f.serverDirectory, 'mode'), 'hang');
  const timeout = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(timeout.status, 504, 'a port announcement is not completed startup');
  assert.equal((await timeout.json() as { restarted?: boolean }).restarted, undefined);
  assert.equal(f.bedrock.isReady, false);
  assert.equal(f.bedrock.isRunning, false, 'unready timed-out child is stopped');
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.state.getSnapshot().server.pid, null);
  assert.equal(f.state.getSnapshot().pipeline.status, 'failed');
  assert.ok(f.auditEvents.includes('bedrock-restart-failed'));
  assert.equal(await readFile(path.join(f.worldDirectory, 'db', 'CURRENT'), 'utf8'), 'original database');

  await writeFile(path.join(f.serverDirectory, 'mode'), 'normal');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'fixture recovered for exit test');
  await writeFile(path.join(f.serverDirectory, 'mode'), 'exit');
  const exited = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(exited.status, 502);
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.state.getSnapshot().server.pid, null);
  assert.equal(f.bedrock.isReady, false);
});

test('restart refuses a protected world operation and withholds completion after an operator is demoted', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const inLock = new Promise<void>((resolve) => { entered = resolve; });
  const operation = f.worlds.withExclusiveOperation(async () => { entered(); await held; });
  await inLock;
  assert.equal((await f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' })).status, 409);
  release();
  await operation;
  await delay(0);
  await writeFile(path.join(f.serverDirectory, 'mode'), 'slow');
  const pending = f.send('restart', f.cookies.operator, { confirm: 'RESTART_BEDROCK' });
  await until(() => f.pipeline.isRunning && f.state.getSnapshot().server.status === 'starting', 'restart after world lock');
  await f.auth.updateUserRole(f.operatorAccount.id, 'viewer');
  const result = await pending;
  assert.equal(result.status, 403, 'an admitted operation may finish but completion is withheld after demotion');
  assert.equal(f.state.getSnapshot().server.status, 'running');
});

test('restart never force-kills an unresponsive old server or starts another after the graceful-stop deadline', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'ignore-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'unresponsive fixture ready');
  const originalPid = f.bedrock.pid;
  const response = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(response.status, 504);
  assert.match((await response.json() as { error: string }).error, /arrêt gracieux/);
  assert.equal(f.bedrock.isRunning, true, 'the old process is left running rather than killed for a restart');
  assert.equal(f.bedrock.pid, originalPid, 'no replacement process is spawned');
  assert.equal(f.bedrock.isReady, false, 'an accepted stop request makes readiness uncertain');
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.state.getSnapshot().server.pid, originalPid);
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
  assert.equal(await readFile(path.join(f.serverDirectory, 'server.properties'), 'utf8'), 'level-name=FixtureWorld\nonline-mode=true\ncustom-setting=keep\n');
});

test('restart rejects an unclean old-process exit and a misleading startup line', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'bad-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'bad-stop fixture ready');
  const unclean = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(unclean.status, 502);
  assert.equal(f.bedrock.isRunning, false, 'a nonzero exit must not launch a replacement');
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.state.getSnapshot().server.pid, null);

  await writeFile(path.join(f.serverDirectory, 'mode'), 'normal');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'fixture recovered');
  await writeFile(path.join(f.serverDirectory, 'mode'), 'misleading');
  const misleading = await f.send('restart', f.cookies.owner, { confirm: 'RESTART_BEDROCK' });
  assert.equal(misleading.status, 504, 'a longer warning containing the words Server started is not readiness');
  assert.equal(f.bedrock.isRunning, false, 'the unready replacement is cleaned up');
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(await readFile(path.join(f.worldDirectory, 'db', 'CURRENT'), 'utf8'), 'original database');
});

test('pipeline cancellation interrupts a restart waiting for graceful exit', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context, { stopTimeoutMs: 10_000 });
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'ignore-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'cancellation fixture ready');
  const originalPid = f.bedrock.pid;
  const outcome = f.pipeline.restartExisting().then(() => 'success', (error: Error) => error.message);
  await until(() => f.state.getSnapshot().server.status === 'stopping' && !f.bedrock.isReady, 'waiting for graceful stop');
  f.pipeline.beginShutdown();
  const result = await Promise.race([outcome, delay(1500).then(() => 'cancellation timeout')]);
  assert.match(result, /annulée/, 'cancellation must not wait for the 10-second stop deadline');
  assert.equal(f.bedrock.pid, originalPid);
  assert.equal(f.bedrock.isRunning, true, 'cancellation does not itself force-kill the old process');
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.pipeline.isRunning, false);
  assert.equal(f.pipeline.isShuttingDown, true);
  await assert.rejects(f.snapshots.createSnapshot(f.record.id), /opération|snapshot/i, 'shutdown must block new snapshots');
  assert.throws(() => f.pipeline.startExisting(), /opération|cours/i, 'shutdown must block new starts even after cancellation settles');
  assert.throws(() => f.pipeline.restartExisting(), /opération|cours/i);
  await assert.rejects(f.pipeline.stop(), /opération|cours/i);
});

test('scheduled restart reports startup timeout rather than a false success', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  await writeFile(path.join(f.serverDirectory, 'mode'), 'hang');
  const scheduler = new BedrockRestartScheduler(f.state, f.bedrock, f.pipeline, { BDS_RESTART_ENABLED: 'true' });
  const runScheduled = (scheduler as unknown as { runScheduledRestart: (date: Date) => Promise<void> }).runScheduledRestart.bind(scheduler);
  await runScheduled(new Date(Date.now() - 1));
  assert.equal(scheduler.getSnapshot().phase, 'failed');
  assert.match(scheduler.getSnapshot().error ?? '', /n’a pas confirmé son démarrage/);
  assert.equal(f.state.getSnapshot().server.status, 'failed');
  assert.equal(f.bedrock.isRunning, false);
  await scheduler.shutdown();
});

test('a real snapshot reservation blocks restart before the queued capture begins', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context);
  const originalPid = f.bedrock.pid;
  const snapshot = f.snapshots.createSnapshot(f.record.id);
  // No await between reservation and restart: even the queued phase is locked.
  assert.throws(() => f.pipeline.restartExisting(), /opération|cours/i);
  assert.equal((await snapshot).worldId, f.record.id);
  const commands = f.bedrock.getRecentLines().filter((line) => line.tag === 'CONSOLE').map((line) => line.message);
  assert.deepEqual(commands.slice(-3), ['> save hold', '> save query', '> save resume']);
  assert.equal(f.bedrock.pid, originalPid);
  assert.equal(f.bedrock.isReady, true);
  assert.equal(await readFile(path.join(f.worldDirectory, 'level.dat'), 'utf8'), 'original world bytes');
});

test('shutdown order releases a scheduler waiting on a restart before stopping its child', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux child-process fixture');
  const f = await fixture(context, { stopTimeoutMs: 10_000 });
  await f.pipeline.stop();
  await writeFile(path.join(f.serverDirectory, 'mode'), 'ignore-stop');
  f.pipeline.startExisting();
  await until(() => f.state.getSnapshot().server.status === 'running' && !f.pipeline.isRunning, 'scheduled shutdown fixture ready');
  const originalPid = f.bedrock.pid;
  const scheduler = new BedrockRestartScheduler(f.state, f.bedrock, f.pipeline, { BDS_RESTART_ENABLED: 'true' });
  // Register the same active promise that the scheduler timer normally owns;
  // no fake restart or fake Bedrock process participates in this test.
  const scheduled = scheduler as unknown as { runScheduledRestart: (date: Date) => Promise<void>; activeOperation: Promise<void> | null };
  const operation = scheduled.runScheduledRestart(new Date(Date.now() - 1));
  scheduled.activeOperation = operation;
  await until(() => scheduler.getSnapshot().phase === 'restarting' && !f.bedrock.isReady, 'scheduler waiting for old process');
  f.pipeline.beginShutdown();
  const outcome = await Promise.race([scheduler.shutdown().then(() => 'finished'), delay(1500).then(() => 'timed out')]);
  assert.equal(outcome, 'finished', 'scheduler shutdown must not wait for the ten-second stop deadline');
  assert.equal(scheduler.getSnapshot().phase, 'failed');
  assert.equal(f.bedrock.pid, originalPid, 'no replacement was started');
  assert.equal(f.bedrock.isRunning, true, 'cancellation alone leaves the child for final shutdown');
  await f.pipeline.shutdown();
  assert.equal(f.bedrock.isRunning, false);
  assert.equal(await readFile(path.join(f.worldDirectory, 'db', 'CURRENT'), 'utf8'), 'original database');
});
