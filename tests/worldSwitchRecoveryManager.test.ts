import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BedrockRecoveryManager } from '../src/bedrock/recovery.ts';
import type { BedrockConsole } from '../src/bedrock/console.ts';
import type { DeployPipeline } from '../src/bedrock/deployPipeline.ts';
import { StateStore } from '../src/state.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const config: DeployConfiguration = { version: '1.21.131.1', serverName: 'Recovery', levelName: 'World', seed: '',
  gamemode: 'survival', difficulty: 'normal', maxPlayers: 10, viewDistance: 8, allowCheats: false, adminXuids: ['123'], eulaAccepted: true };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate: () => boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (!predicate()) { if (Date.now() > end) throw new Error('Recovery condition timed out.'); await wait(25); }
}

test('automatic recovery is suppressed while an interrupted world switch is unresolved', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-recovery-world-lock-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const firstState = new StateStore(directory); await firstState.initialize();
  await firstState.setActiveConfig(config); await firstState.updateServer({ desiredRunning: true });
  const firstBedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false });
  const pipeline = { isWorldSwitchRecoveryRequired: true, isRunning: true, startExisting() { throw new Error('unexpected start'); } } as unknown as DeployPipeline;
  const first = new BedrockRecoveryManager(directory, firstState, firstBedrock as unknown as BedrockConsole, pipeline);
  await first.initialize();
  await first.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: true, maxAttempts: 3, delaySeconds: 1 });
  await first.shutdown();
  const state = new StateStore(directory); await state.initialize();
  const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false });
  const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline);
  await recovery.initialize();
  assert.equal(recovery.getSnapshot().startupPending, true);
  recovery.start();
  assert.equal(recovery.getSnapshot().phase, 'exhausted');
  assert.equal(recovery.getSnapshot().attempts, 0);
  assert.match(recovery.getSnapshot().lastError ?? '', /changement de monde/i);
  bedrock.emit('exit', { wasReady: true, intentional: false });
  assert.equal(recovery.getSnapshot().phase, 'exhausted');
  await recovery.shutdown();
});

test('automatic recovery actually schedules all configured retries after a failed attempt', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-recovery-retry-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const state = new StateStore(directory); await state.initialize();
  await state.setActiveConfig(config); await state.updateServer({ status: 'running', pid: 111, desiredRunning: true });
  const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false });
  let starts = 0;
  const pipeline = { isRunning: false, isWorldSwitchRecoveryRequired: false, startExisting() {
    starts += 1;
    queueMicrotask(() => { void state.updateServer({ status: 'failed', pid: null, desiredRunning: true, error: 'fixture failed' }); });
  } } as unknown as DeployPipeline;
  const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline);
  await recovery.initialize();
  await recovery.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: false, maxAttempts: 2, delaySeconds: 1 });
  bedrock.emit('exit', { wasReady: true, intentional: false });
  await until(() => recovery.getSnapshot().phase === 'exhausted', 6_000);
  assert.equal(starts, 2);
  assert.equal(recovery.getSnapshot().attempts, 2);
  await recovery.shutdown();
});

test('manual stop cancels automatic recovery even while the attempt is persisting', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-recovery-stop-race-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const state = new StateStore(directory); await state.initialize();
  await state.setActiveConfig(config); await state.updateServer({ status: 'failed', pid: null, desiredRunning: true });
  const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false });
  let starts = 0;
  const pipeline = { isRunning: false, isWorldSwitchRecoveryRequired: false, startExisting() { starts += 1; } } as unknown as DeployPipeline;
  const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline);
  await recovery.initialize();
  await recovery.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });

  const internal = recovery as unknown as { persist: () => Promise<void> };
  const persist = internal.persist.bind(recovery);
  let release!: () => void; let held!: () => void; let first = true;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const persisting = new Promise<void>((resolve) => { held = resolve; });
  internal.persist = () => {
    if (first && recovery.getSnapshot().phase === 'starting') {
      first = false; held();
      return gate.then(persist);
    }
    return persist();
  };
  bedrock.emit('exit', { wasReady: true, intentional: false });
  await Promise.race([persisting, wait(4_000).then(() => { throw new Error('attempt never entered persistence'); })]);
  await recovery.prepareManualStop();
  release();
  await until(() => recovery.getSnapshot().phase === 'idle', 2_000);
  await wait(150);
  assert.equal(starts, 0, 'a stopped server must not be restarted by an already-cancelled attempt');
  assert.equal(state.getSnapshot().server.desiredRunning, false);
  assert.equal(recovery.getSnapshot().nextAttemptAt, null);
  await recovery.shutdown();
});

test('disabling crash recovery while an attempt is active cancels its later retry', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-recovery-disable-race-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const state = new StateStore(directory); await state.initialize();
  await state.setActiveConfig(config); await state.updateServer({ status: 'failed', pid: null, desiredRunning: true });
  const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false });
  let starts = 0;
  const pipeline = { isRunning: false, isWorldSwitchRecoveryRequired: false, startExisting() { starts += 1; this.isRunning = true; } };
  const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline as unknown as DeployPipeline);
  await recovery.initialize();
  await recovery.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });
  bedrock.emit('exit', { wasReady: true, intentional: false });
  await until(() => starts === 1, 4_000);
  await recovery.updateSettings({ restartAfterCrash: false, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });
  await until(() => recovery.getSnapshot().phase === 'idle', 2_000);
  assert.equal(pipeline.isRunning, true, 'disabling retries does not forcibly cancel an already admitted start');
  pipeline.isRunning = false;
  await state.updateServer({ status: 'failed', pid: null, desiredRunning: true, error: 'fixture failed after disabling' });
  await wait(2_300); // The first retry would otherwise run after two seconds.
  assert.equal(starts, 1);
  assert.equal(recovery.getSnapshot().nextAttemptAt, null);
  await recovery.shutdown();
});

test('manual stop and disabling recovery both prevent a retry assigned after a failed-attempt write', async (context) => {
  for (const action of ['stop', 'disable'] as const) {
    const directory = await mkdtemp(path.join(os.tmpdir(), `ncraft-recovery-late-${action}-`));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const state = new StateStore(directory); await state.initialize();
    await state.setActiveConfig(config); await state.updateServer({ status: 'running', pid: 111, desiredRunning: true });
    const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false, pid: null });
    let starts = 0;
    const pipeline = { isRunning: false, isWorldSwitchRecoveryRequired: false, startExisting() {
      starts += 1;
      queueMicrotask(() => { void state.updateServer({ status: 'failed', pid: null, desiredRunning: true, error: 'late retry fixture' }); });
    } } as unknown as DeployPipeline;
    const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline);
    await recovery.initialize();
    await recovery.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });
    const internal = recovery as unknown as { persist: () => Promise<void>; activeAttempt: Promise<void> | null };
    const persist = internal.persist.bind(recovery);
    let release!: () => void; let held!: () => void; let first = true;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const persisting = new Promise<void>((resolve) => { held = resolve; });
    internal.persist = () => {
      if (first && recovery.getSnapshot().lastError === 'late retry fixture') {
        first = false; held();
        return gate.then(persist);
      }
      return persist();
    };
    try {
      bedrock.emit('exit', { wasReady: true, intentional: false });
      await Promise.race([persisting, wait(4_000).then(() => { throw new Error('failed attempt never entered persistence'); })]);
      if (action === 'stop') await recovery.prepareManualStop();
      else await recovery.updateSettings({ restartAfterCrash: false, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });
      release();
      await until(() => internal.activeAttempt === null, 2_000);
      assert.equal(starts, 1, action);
      assert.equal(recovery.getSnapshot().phase, 'idle', action);
      assert.equal(recovery.getSnapshot().nextAttemptAt, null, action);
    } finally {
      release();
      await recovery.shutdown();
    }
  }
});

test('a crash while a successful automatic start is finalizing is not lost', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-recovery-fast-exit-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const state = new StateStore(directory); await state.initialize();
  await state.setActiveConfig(config); await state.updateServer({ status: 'running', pid: 111, desiredRunning: true });
  const bedrock = Object.assign(new EventEmitter(), { isRunning: false, isReady: false, pid: null as number | null });
  let starts = 0;
  const pipeline = { isRunning: false, isWorldSwitchRecoveryRequired: false, startExisting() {
    starts += 1;
    this.isRunning = true;
    queueMicrotask(() => {
      bedrock.isRunning = true; bedrock.isReady = true; bedrock.pid = 500 + starts;
      void state.updateServer({ status: 'running', pid: bedrock.pid, desiredRunning: true }).then(() => { pipeline.isRunning = false; });
    });
  } };
  const recovery = new BedrockRecoveryManager(directory, state, bedrock as unknown as BedrockConsole, pipeline as unknown as DeployPipeline);
  await recovery.initialize();
  await recovery.updateSettings({ restartAfterCrash: true, startAfterPanelRestart: false, maxAttempts: 3, delaySeconds: 1 });
  const internal = recovery as unknown as { persist: () => Promise<void> };
  const persist = internal.persist.bind(recovery);
  let release!: () => void; let held!: () => void; let first = true;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const persisting = new Promise<void>((resolve) => { held = resolve; });
  internal.persist = () => {
    if (first && starts === 1 && recovery.getSnapshot().phase === 'idle') {
      first = false; held();
      return gate.then(persist);
    }
    return persist();
  };
  try {
    bedrock.emit('exit', { wasReady: true, intentional: false });
    await Promise.race([persisting, wait(4_000).then(() => { throw new Error('successful attempt did not reach finalization'); })]);
    bedrock.isRunning = false; bedrock.isReady = false; bedrock.pid = null;
    await state.updateServer({ status: 'failed', pid: null, desiredRunning: true, error: 'rapid exit' });
    bedrock.emit('exit', { wasReady: true, intentional: false });
    release();
    await until(() => starts === 2 && recovery.getSnapshot().phase === 'idle', 5_000);
    assert.equal(bedrock.isReady, true);
    assert.equal(state.getSnapshot().server.pid, bedrock.pid);
    assert.equal(recovery.getSnapshot().attempts, 2);
  } finally {
    release();
    await recovery.shutdown();
  }
});
