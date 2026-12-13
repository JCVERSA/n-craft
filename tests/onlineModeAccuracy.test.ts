import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StateStore } from '../src/state.ts';

test('legacy hard-coded online-mode=false is not misrepresented as verified runtime state', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-online-mode-accuracy-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const properties = path.join(root, 'server.properties');
  await writeFile(properties, 'online-mode=true\ncustom-setting=preserved\n');
  await writeFile(path.join(root, 'state.json'), JSON.stringify({ verification: { onlineMode: false } }));
  const state = new StateStore(root);
  await state.initialize();
  assert.equal(state.getSnapshot().verification.onlineMode, null);
  assert.equal(await readFile(properties, 'utf8'), 'online-mode=true\ncustom-setting=preserved\n');
  await state.flush();
});
