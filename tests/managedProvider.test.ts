import assert from 'node:assert/strict';
import { closeSync, fstatSync, openSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { consumeManagedProvider } from '../src/managedProvider.ts';

test('a marker alone or a regular file cannot impersonate a managed tunnel provider', () => {
  const environment: NodeJS.ProcessEnv = { TUNNEL_PROVIDER: 'playit', NCRAFT_MANAGED_DEFERRED_PROVIDER: 'playit' };
  assert.equal(consumeManagedProvider(environment), null);
  assert.equal(environment.TUNNEL_PROVIDER, 'playit');
  const fd = openSync(fileURLToPath(import.meta.url), 'r');
  try {
    const forged: NodeJS.ProcessEnv = { TUNNEL_PROVIDER: 'playit', NCRAFT_MANAGED_DEFERRED_FD: String(fd) };
    assert.equal(consumeManagedProvider(forged), null);
    assert.equal(forged.NCRAFT_MANAGED_DEFERRED_FD, undefined);
    assert.ok(fstatSync(fd).isFile(), 'unrelated regular descriptor is not closed');
  } finally { closeSync(fd); }
});

test('the manager pipe identifies only its exact deferred value and never blocks on an empty FIFO', () => {
  const moduleUrl = new URL('../src/managedProvider.ts', import.meta.url).href;
  const source = `import('${moduleUrl}').then(({consumeManagedProvider})=>console.log(consumeManagedProvider(process.env) ?? 'external'))`;
  const script = `exec {fd}< <(printf %s portwarp); writer=$!; wait "$writer"; export NCRAFT_MANAGED_DEFERRED_FD="$fd" TUNNEL_PROVIDER=portwarp; exec "$NODE" --import tsx --input-type=module -e "$SOURCE"`;
  const result = spawnSync('bash', ['-c', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000, env: { ...process.env, NODE: process.execPath, SOURCE: source } });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), 'portwarp');
  const mismatch = script.replace('TUNNEL_PROVIDER=portwarp', 'TUNNEL_PROVIDER=playit');
  const forged = spawnSync('bash', ['-c', mismatch], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000, env: { ...process.env, NODE: process.execPath, SOURCE: source } });
  assert.equal(forged.status, 0, forged.stderr); assert.equal(forged.stdout.trim(), 'external');
  const empty = `exec {fd}< <(sleep 4); writer=$!; export NCRAFT_MANAGED_DEFERRED_FD="$fd" TUNNEL_PROVIDER=playit; "$NODE" --import tsx --input-type=module -e "$SOURCE"; result=$?; kill "$writer" 2>/dev/null || true; wait "$writer" 2>/dev/null || true; exit "$result"`;
  const before = Date.now();
  const unanswered = spawnSync('bash', ['-c', empty], { cwd: process.cwd(), encoding: 'utf8', timeout: 3_000, env: { ...process.env, NODE: process.execPath, SOURCE: source } });
  assert.equal(unanswered.status, 0, unanswered.stderr); assert.equal(unanswered.stdout.trim(), 'external');
  assert.ok(Date.now() - before < 3_000);
});
