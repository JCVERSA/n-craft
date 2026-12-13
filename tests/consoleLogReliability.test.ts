import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { BedrockConsole } from '../src/bedrock/console.ts';

async function waitUntil(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await delay(10);
  }
}

test('asynchronous log-open failure does not crash the panel and logging can resume', async (t) => {
  if (process.platform !== 'linux') return t.skip('Synthetic Linux child process fixture');
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-log-failure-'));
  const data = path.join(root, 'data');
  const binary = path.join(root, 'fake-bedrock');
  // Opening a directory as the log produces an asynchronous EISDIR, even as root.
  await mkdir(path.join(data, 'server.log'), { recursive: true });
  await writeFile(binary, '#!/bin/sh\nprintf "Server started\\n"\nwhile IFS= read -r line; do [ "$line" = stop ] && exit 0; done\n', { mode: 0o755 });
  const bedrock = new BedrockConsole(data);
  const errors: string[] = [];
  const warnings: string[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
  try {
    await bedrock.start({ binaryPath: binary, workingDirectory: root, timeoutMs: 2_000, onEulaPrompt: () => undefined });
    await waitUntil(() => errors.some((entry) => entry.includes('Could not write server log')), 'Expected a reported log error.');
    assert.equal(bedrock.isReady, true);
    await rm(path.join(data, 'server.log'), { recursive: true });
    assert.equal(bedrock.sendCommand('list'), true);
    await waitUntil(() => warnings.some((entry) => entry.includes('writing resumed')), 'Expected logging to resume.');
    assert.match(await readFile(path.join(data, 'server.log'), 'utf8'), /> list/);
    assert.equal(bedrock.isRunning, true);
  } finally {
    await bedrock.stop(500).catch(() => undefined);
    await bedrock.close();
    console.error = originalError;
    console.warn = originalWarn;
    await rm(root, { recursive: true, force: true });
  }
});

test('an asynchronous disk-write error is contained and the next stream can recover', async (t) => {
  if (process.platform !== 'linux') return t.skip('Linux /dev/full fixture');
  try { await access('/dev/full'); } catch { return t.skip('/dev/full is unavailable'); }
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-log-full-'));
  await symlink('/dev/full', path.join(root, 'server.log'));
  const bedrock = new BedrockConsole(root);
  const errors: string[] = [];
  const warnings: string[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
  try {
    const appendLine = (bedrock as unknown as { appendLine(tag: string, message: string, level: 'info'): void }).appendLine.bind(bedrock);
    appendLine('TEST', 'write to full device', 'info');
    await waitUntil(() => errors.some((entry) => entry.includes('Could not write server log')), 'Expected a reported disk-write error.');
    await rm(path.join(root, 'server.log'));
    appendLine('TEST', 'write after recovery', 'info');
    await waitUntil(() => warnings.some((entry) => entry.includes('writing resumed')), 'Expected logging to resume.');
    assert.match(await readFile(path.join(root, 'server.log'), 'utf8'), /write after recovery/);
  } finally {
    await bedrock.close();
    console.error = originalError;
    console.warn = originalWarn;
    await rm(root, { recursive: true, force: true });
  }
});

test('console disk-log backlog is bounded and reports exactly how many lines were dropped', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-log-backlog-'));
  const bedrock = new BedrockConsole(root);
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    // Synchronously generate a burst before any queued file writes can run.
    const appendLine = (bedrock as unknown as { appendLine(tag: string, message: string, level: 'info'): void }).appendLine.bind(bedrock);
    const total = 1_100;
    const message = 'x'.repeat(8_192);
    for (let index = 0; index < total; index += 1) appendLine('TEST', message, 'info');
    assert.equal(bedrock.getRecentLines().length, 500);
    await bedrock.close();

    const file = await readFile(path.join(root, 'server.log'), 'utf8');
    const persisted = file.split('\n').length - 1;
    const summary = errors.find((entry) => /Dropped \d+ disk log line/.test(entry));
    assert.ok(summary, 'A disk-log gap must be reported.');
    const dropped = Number(summary.match(/Dropped (\d+)/)?.[1]);
    assert.ok(persisted > 0 && dropped > 0);
    assert.equal(persisted + dropped, total);
  } finally {
    await bedrock.close();
    console.error = originalError;
    await rm(root, { recursive: true, force: true });
  }
});

test('short console lines cannot create an unbounded queue of promises', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-log-line-limit-'));
  const bedrock = new BedrockConsole(root);
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    const appendLine = (bedrock as unknown as { appendLine(tag: string, message: string, level: 'info'): void }).appendLine.bind(bedrock);
    for (let index = 0; index < 2_500; index += 1) appendLine('TEST', 'short', 'info');
    await bedrock.close();
    const lines = (await readFile(path.join(root, 'server.log'), 'utf8')).split('\n').length - 1;
    assert.equal(lines, 2_000);
    assert.ok(errors.some((entry) => entry.includes('Dropped 500 disk log line(s)')));
  } finally {
    await bedrock.close();
    console.error = originalError;
    await rm(root, { recursive: true, force: true });
  }
});
