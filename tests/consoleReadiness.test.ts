import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { BedrockConsole, BedrockStartTimeoutError } from '../src/bedrock/console.ts';

async function withConsole(body: string, action: (bedrock: BedrockConsole, binary: string, directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-console-readiness-'));
  const binary = path.join(directory, 'fixture');
  const bedrock = new BedrockConsole(path.join(directory, 'data'));
  try {
    await writeFile(binary, `#!/bin/sh\n${body}\n`, { encoding: 'utf8', mode: 0o755 });
    await action(bedrock, binary, directory);
  } finally {
    await bedrock.stop(300).catch(() => undefined);
    await bedrock.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
}

const inputLoop = 'while IFS= read -r line; do [ "$line" = stop ] && exit 0; done';

// These are synthetic child processes, not evidence of compatibility with all
// Bedrock builds. Unknown output must fail closed instead of inventing readiness.
test('only an exact startup line with a recognized log prefix establishes readiness', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux process fixture');
  for (const line of ['Server started', '[INFO] Server started.', '[2026-10-29 10:05:57:718 INFO] Server started.']) {
    await withConsole(`printf '%s\\n' '${line}'\n${inputLoop}`, async (bedrock, binaryPath, workingDirectory) => {
      await bedrock.start({ binaryPath, workingDirectory, timeoutMs: 1000, onEulaPrompt: () => undefined });
      assert.equal(bedrock.isReady, true, line);
    });
  }
  for (const line of ['[player] Server started.', '[INFO] [player] Server started.', '[WARNING] Server started.', '[INFO] Server started but world loading failed']) {
    await withConsole(`printf '%s\\n' '${line}'\n${inputLoop}`, async (bedrock, binaryPath, workingDirectory) => {
      await assert.rejects(bedrock.start({ binaryPath, workingDirectory, timeoutMs: 200, onEulaPrompt: () => undefined }), BedrockStartTimeoutError, line);
      assert.equal(bedrock.isReady, false, line);
    });
  }
});

test('a startup-looking suffix of an oversized line is not readiness, but a later complete line is', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux process fixture');
  const oversized = "head -c 16384 /dev/zero | tr '\\000' x\nprintf ' '\nsleep 0.1\nprintf 'Server started.\\n'";
  await withConsole(`${oversized}\n${inputLoop}`, async (bedrock, binaryPath, workingDirectory) => {
    await assert.rejects(bedrock.start({ binaryPath, workingDirectory, timeoutMs: 400, onEulaPrompt: () => undefined }), BedrockStartTimeoutError);
    assert.equal(bedrock.isReady, false);
  });
  await withConsole(`${oversized}\nprintf '[INFO] Server started.\\n'\n${inputLoop}`, async (bedrock, binaryPath, workingDirectory) => {
    await bedrock.start({ binaryPath, workingDirectory, timeoutMs: 1000, onEulaPrompt: () => undefined });
    assert.equal(bedrock.isReady, true);
  });
});

test('an asynchronous closed-stdin error is contained and does not crash the panel', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux process fixture');
  await withConsole("exec 0<&-\nprintf 'Server started.\\n'\nexec sleep 10", async (bedrock, binaryPath, workingDirectory) => {
    await bedrock.start({ binaryPath, workingDirectory, timeoutMs: 1000, onEulaPrompt: () => undefined });
    bedrock.sendCommand('list');
    const deadline = Date.now() + 1000;
    while (!bedrock.getRecentLines().some((line) => line.message.includes('entrée console Bedrock est fermée'))) {
      if (Date.now() > deadline) throw new Error('Expected the closed-stdin warning.');
      await delay(10);
    }
    assert.equal(bedrock.sendCommand('list'), false);
    assert.equal(bedrock.isRunning, true);
  });
});
