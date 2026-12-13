import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { selectWorldInProperties } from '../src/bedrock/currentWorldPreflight.ts';
import { WorldSwitchJournalStore, type WorldSwitchJournal } from '../src/bedrock/worldSwitchJournal.ts';
import type { DeployConfiguration } from '../src/types/backend.ts';

const previous: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Test', levelName: 'Old World', seed: '', gamemode: 'survival',
  difficulty: 'normal', maxPlayers: 10, viewDistance: 8, allowCheats: false, adminXuids: ['123'], eulaAccepted: true,
};

test('selection preserves unrelated bytes and rejects ambiguous properties or unsafe target names', () => {
  const source = '# retained\r\nlevel-name = Old World  \r\nonline-mode=true\r\n';
  assert.equal(selectWorldInProperties(source, 'Old World', 'New World'), '# retained\r\nlevel-name = New World  \r\nonline-mode=true\r\n');
  for (const unsafe of [
    `${source}level-name=Another\n`,
    `${source}level-name:Another\n`,
    `${source}level\\u002dname=Another\n`,
    `prefix=value\\\nlevel-name=Another\n${source}`,
    `other=bad\u0001value\n${source}`,
    'level-name=Old World\rnext=bad',
  ]) assert.throws(() => selectWorldInProperties(unsafe, 'Old World', 'New World'));
  for (const name of ['../Other', 'C:other', 'Other\\world', 'World#comment', 'World=Other', 'World\u2028Other', ' World ']) {
    assert.throws(() => selectWorldInProperties(source, 'Old World', name));
  }
});

test('journal size is bounded after JSON escaping before any marker is created', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-world-journal-limit-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const serverDirectory = path.join(directory, 'bedrock', 'server');
  const store = new WorldSwitchJournalStore(directory, serverDirectory);
  const large = `#${'\\'.repeat(800_000)}\nlevel-name=Old World\n`;
  const next = selectWorldInProperties(large, 'Old World', 'Target');
  const journal: WorldSwitchJournal = { schemaVersion: 1, serverDirectory, previousConfig: previous,
    targetWorldId: '12345678-1234-1234-1234-123456789012', targetLevelName: 'Target', targetSeed: '',
    previousProperties: large, targetProperties: next };
  assert.ok(Buffer.byteLength(large) < 1024 * 1024);
  await assert.rejects(store.create(journal), /trop volumineux/);
  assert.equal(await store.exists(), false);
});
