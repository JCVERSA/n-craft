import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { parseStatusResponse, parseVersionList, parseWorldList } from '../src/api/contracts.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([exited, new Promise<void>((resolve) => { timer = setTimeout(resolve, 10_000); })]);
  if (timer) clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
}

test('isolated startup applies staged settings, honors host overrides and detects .env conflicts', async (context) => {
  const fixture = await mkdtemp(path.join(os.tmpdir(), 'ncraft-runtime-startup-'));
  let child: ChildProcess | null = null;
  context.after(async () => { if (child) await stop(child); await rm(fixture, { recursive: true, force: true }); });
  await mkdir(path.join(fixture, 'data'));
  await copyFile(path.join(root, 'data', 'versions.json'), path.join(fixture, 'data', 'versions.json'));
  await symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'));
  const token = randomBytes(32).toString('hex');
  const envPath = path.join(fixture, '.env');
  const original = `PANEL_TOKEN=${token}\nTUNNEL_PROVIDER=localtonet\nBDS_RESTART_ENABLED=true\nBDS_RESTART_TIME=04:00\nBDS_RESTART_TIMEZONE=Africa/Douala\nBDS_RESTART_WARNING_MINUTES=5\n`;
  await writeFile(envPath, original, { mode: 0o600 });
  const port = await freePort(); const base = `http://127.0.0.1:${port}`;
  const headers = { 'x-forwarded-proto': 'https', origin: `https://127.0.0.1:${port}` };
  const commonEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: fixture, NODE_ENV: 'production', NCRAFT_PORT: String(port),
    PANEL_TRUST_PROXY: '127.0.0.1/8,::1', DATA_DIR: path.join(fixture, 'data'), BEDROCK_SERVER_DIR: path.join(fixture, 'bedrock/server'),
    PORTWARP_BIN: path.join(fixture, 'missing-portwarp'), PLAYIT_BIN: path.join(fixture, 'missing-playit'), PLAYIT_CLI_BIN: path.join(fixture, 'missing-playit-cli'),
    NODE: process.execPath, SERVER: path.join(root, 'server.ts'),
  };
  const launch = async (managed: boolean) => {
    const script = 'exec {fd}< <(printf %s portwarp); writer=$!; wait "$writer"; export TUNNEL_PROVIDER=portwarp NCRAFT_MANAGED_DEFERRED_FD="$fd"; exec "$NODE" --import tsx "$SERVER"';
    child = managed ? spawn('bash', ['-c', script], { cwd: fixture, env: commonEnv, stdio: 'ignore' })
      : spawn(process.execPath, ['--import', 'tsx', path.join(root, 'server.ts')], { cwd: fixture, env: { ...commonEnv, TUNNEL_PROVIDER: 'portwarp', NCRAFT_MANAGED_DEFERRED_PROVIDER: 'portwarp' }, stdio: 'ignore' });
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      try { if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) })).ok) { ready = true; break; } } catch { /* Await fixture only. */ }
      await delay(100);
    }
    assert.ok(ready, 'isolated panel did not become ready');
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
    const get = async (route: string) => {
      const response = await fetch(`${base}/api/server/${route}`, { headers: { ...headers, cookie } });
      assert.equal(response.status, 200);
      return await response.json() as any;
    };
    const put = (patch: unknown) => fetch(`${base}/api/server/settings/runtime`, { method: 'PUT', headers: { ...headers, cookie, 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    return { get, put };
  };
  let api = await launch(true);
  const status = await api.get('status');
  assert.equal(parseStatusResponse(status).tunnelProvider, 'portwarp');
  assert.throws(() => parseStatusResponse({ ...status, lifecycleBusy: 'false' }));
  assert.throws(() => parseStatusResponse({ ...status, worldSwitchRecoveryRequired: true, lifecycleBusy: undefined }));
  assert.throws(() => parseStatusResponse({ ...status, deployBusy: false, lifecycleBusy: true }));
  assert.throws(() => parseStatusResponse({ ...status, deployBusy: false, worldSwitchRecoveryRequired: true, lifecycleBusy: false }));
  assert.doesNotThrow(() => parseStatusResponse({ ...status, deployBusy: true, worldSwitchRecoveryRequired: true, lifecycleBusy: false }));
  assert.ok(parseVersionList(await api.get('versions')).versions.length > 0);
  assert.deepEqual(parseWorldList(await api.get('worlds')).worlds, []);
  assert.ok(!(await api.get('settings/runtime')).externallyConfigured.includes('TUNNEL_PROVIDER'));
  const save = await api.put({ provider: 'playit', restartTime: '05:15' }); assert.equal(save.status, 200);
  assert.equal((await api.get('status')).scheduler.time, '04:00');
  await stop(child!); child = null;
  assert.equal(await readFile(envPath, 'utf8'), original);
  api = await launch(true);
  const activated = await api.get('status'); assert.equal(activated.tunnelProvider, 'playit'); assert.equal(activated.scheduler.time, '05:15');
  await stop(child!); child = null;
  api = await launch(false);
  const host = await api.get('settings/runtime');
  assert.equal(host.active.provider, 'portwarp'); assert.equal(host.active.restartTime, '05:15');
  assert.ok(host.externallyConfigured.includes('TUNNEL_PROVIDER'));
  assert.equal((await api.put({ provider: 'playit' })).status, 409);
  await stop(child!); child = null;
  const modified = original.replace('TUNNEL_PROVIDER=localtonet', 'TUNNEL_PROVIDER=playit');
  await writeFile(envPath, modified);
  api = await launch(true);
  const conflict = await api.get('settings/runtime');
  assert.equal(conflict.active.provider, 'portwarp'); assert.equal(conflict.active.restartTime, '05:15');
  assert.ok(conflict.conflicts.includes('TUNNEL_PROVIDER'));
  assert.equal(await readFile(envPath, 'utf8'), modified);
});
