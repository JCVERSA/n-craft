import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BedrockConsole } from '../src/bedrock/console.ts';

test('BedrockConsole emits connected player counts from live lifecycle logs', async (context) => {
  if (process.platform !== 'linux') {
    context.skip('The console fixture is a Linux shell executable.');
    return;
  }

  const directory = await mkdtemp(path.join(os.tmpdir(), 'nebula-player-tracking-'));
  const binaryPath = path.join(directory, 'bedrock_server');
  const consoleProcess = new BedrockConsole(directory);
  try {
    await writeFile(binaryPath, [
      '#!/bin/sh',
      "printf 'Server started\\n'",
      "printf 'Player connected: ExamplePlayer, xuid: 1234567890123456\\n'",
      'sleep 0.25',
      "printf 'Player disconnected: ExamplePlayer, xuid: 1234567890123456\\n'",
      'while IFS= read -r line; do [ "$line" = "stop" ] && exit 0; done',
      '',
    ].join('\n'), { encoding: 'utf8', mode: 0o755 });
    await chmod(binaryPath, 0o755);

    const counts: number[] = [];
    consoleProcess.on('players', (count: number) => counts.push(count));
    await consoleProcess.start({
      binaryPath,
      workingDirectory: directory,
      timeoutMs: 2000,
      onEulaPrompt: () => undefined,
    });

    const deadline = Date.now() + 2000;
    while ((!counts.includes(1) || counts.at(-1) !== 0) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(counts, [0, 1, 0]);
    assert.equal(consoleProcess.onlinePlayersCount, 0);
    await consoleProcess.stop(1000);
  } finally {
    await consoleProcess.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test('roster does not invent last-seen player events at panel startup or process exit', async (context) => {
  const { PlayerRoster } = await import('../src/bedrock/playerRoster.ts');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-roster-observed-'));
  const original = '2024-01-02T03:04:05.000Z';
  await writeFile(path.join(directory, 'players.json'), JSON.stringify({ schemaVersion: 1, players: [
    { id: 'name:example', xuid: null, name: 'Example', online: true, firstSeenAt: original, lastSeenAt: original },
  ] }));
  const bedrock = new BedrockConsole(directory);
  const roster = new PlayerRoster(directory, bedrock);
  context.after(async () => { await roster.shutdown(); await bedrock.close(); await rm(directory, { recursive: true, force: true }); });
  await roster.initialize();
  assert.equal(roster.list()[0]?.online, false);
  assert.equal(roster.list()[0]?.lastSeenAt, original);
  bedrock.emit('player', { action: 'connected', playerKey: 'name:example', xuid: null, name: 'Example' });
  const lastObserved = roster.list()[0]!.lastSeenAt;
  assert.notEqual(lastObserved, original);
  await roster.markAllOffline();
  assert.equal(roster.list()[0]?.online, false);
  assert.equal(roster.list()[0]?.lastSeenAt, lastObserved);
});
