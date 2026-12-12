import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(file) : Promise.resolve([file]);
  }));
  return nested.flat();
}

test('the separate demo has a persistent warning and blocks connections and form submissions', async () => {
  const html = await readFile('demo.html', 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/i);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /form-action 'none'/);
  const entry = await readFile('src/demo/main.tsx', 'utf8');
  assert.match(entry, /DÉMO ISOLÉE/);
  assert.match(entry, /Données et actions simulées/);
  const calendar = await readFile('src/demo/components/uiverse/InteractiveCalendarCard.tsx', 'utf8');
  assert.match(calendar, /role="group"/);
  assert.doesNotMatch(calendar, /role="(?:grid|columnheader)"/);
  const files = (await filesUnder('src/demo')).filter((file) => /\.[jt]sx?$/.test(file));
  assert.ok(files.length > 10);
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/, `${file} must not use live network APIs`);
    assert.doesNotMatch(source, /\bnavigator\s*\.\s*(?:sendBeacon|serviceWorker)\b/, `${file} must not use live network APIs`);
    assert.doesNotMatch(source, /["'`]\/api\//, `${file} must not reference the live API`);
  }
});
