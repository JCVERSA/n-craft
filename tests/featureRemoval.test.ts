import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyProductionFrontend } from '../scripts/verifyProductionArtifacts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function availablePort(): Promise<number> {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve) => socket.close(() => resolve()));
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

test('retired demo and Pixel Studio routes are inaccessible in isolated development and production panels', async (t) => {
  for (const mode of ['development', 'production'] as const) {
    await t.test(mode, async (subtest) => {
      const fixture = await mkdtemp(path.join(os.tmpdir(), `ncraft-removal-${mode}-`));
      let child: ChildProcess | null = null;
      subtest.after(async () => { if (child) await stop(child); await rm(fixture, { recursive: true, force: true }); });
      await mkdir(path.join(fixture, 'data'));
      await copyFile(path.join(root, 'data', 'versions.json'), path.join(fixture, 'data', 'versions.json'));
      for (const name of ['index.html', 'vite.config.ts', 'package.json', 'src', 'public', 'scripts', 'node_modules']) {
        await symlink(path.join(root, name), path.join(fixture, name));
      }
      // A stale pre-removal entry must not bypass the app's retired-path guard.
      await writeFile(path.join(fixture, 'demo.html'), 'stale development demo must not be served');
      await mkdir(path.join(fixture, 'dist'));
      await writeFile(path.join(fixture, 'dist', 'index.html'), '<!doctype html><title>Fixture panel</title>');
      await writeFile(path.join(fixture, 'dist', 'demo.html'), 'stale production demo must not be served');
      const token = randomBytes(32).toString('hex');
      const port = await availablePort();
      const base = `http://127.0.0.1:${port}`;
      const origin = `https://127.0.0.1:${port}`;
      const headers = { 'x-forwarded-proto': 'https', origin };
      let logs = '';
      child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'server.ts')], {
        cwd: fixture,
        env: {
          PATH: process.env.PATH, HOME: fixture, NODE_ENV: mode, NCRAFT_PORT: String(port),
          DATA_DIR: path.join(fixture, 'data'), BEDROCK_SERVER_DIR: path.join(fixture, 'bedrock/server'),
          PANEL_TOKEN: token, PANEL_TRUST_PROXY: '127.0.0.1/8,::1', TUNNEL_PROVIDER: 'portwarp',
          PORTWARP_BIN: path.join(fixture, 'missing-portwarp'), BDS_RESTART_ENABLED: 'false', TZ: 'UTC',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk) => { logs += chunk; });
      child.stderr?.on('data', (chunk) => { logs += chunk; });
      let ready = false;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        try { if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) })).ok) { ready = true; break; } } catch { /* Wait for isolated panel. */ }
        await delay(100);
      }
      assert.ok(ready, `isolated ${mode} panel did not start: ${logs}`);
      assert.equal((await fetch(base, { headers: { ...headers, accept: 'text/html' } })).status, 200, 'live entry remains accessible');
      for (const retired of ['/demo.html', '/demo.html?old=1', '/demo.html/', '/DEMO.HTML', '/demo%2ehtml', '/%64emo.html', '//demo.html']) {
        const response = await fetch(`${base}${retired}`, { headers: { ...headers, accept: 'text/html' } });
        assert.equal(response.status, 404, retired);
        assert.doesNotMatch(await response.text(), /stale .* demo|<title>Fixture panel<\/title>/);
      }
      assert.equal((await fetch(`${base}/demo.html`, { method: 'HEAD', headers })).status, 404);
      const checkRemovedApi = async (cookie?: string) => {
        for (const [route, method] of [['status', 'GET'], ['generate', 'POST'], ['animate', 'POST']] as const) {
          const response = await fetch(`${base}/api/pixel-studio/${route}`, {
            method, headers: { ...headers, ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
            ...(method === 'POST' ? { body: '{}' } : {}),
          });
          assert.equal(response.status, 404, `${method} ${route}, ${cookie ? 'authenticated' : 'anonymous'}`);
          assert.deepEqual(await response.json(), { error: 'Route API introuvable.' });
        }
      };
      await checkRemovedApi();
      const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie);
      await checkRemovedApi(cookie);
      assert.equal((await fetch(`${base}/api/server/status`, { headers: { ...headers, cookie } })).status, 200, 'authenticated server API remains available');
    });
  }
});

test('removed implementations and exclusive dependency are absent without dropping the shared chatbot dependency', async () => {
  for (const name of [
    'demo.html', 'src/demo', 'src/pixelStudio', 'src/routes/pixelStudio.routes.ts',
    'src/views/PixelStudioView.tsx', 'src/utils/pixelStudio.ts', 'src/utils/pixelStudioExport.ts', 'src/types/gifenc.d.ts',
  ]) {
    await assert.rejects(access(path.join(root, name)), { code: 'ENOENT' }, `${name} must not return`);
  }
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  assert.equal(manifest.dependencies.gifenc, undefined);
  assert.ok(manifest.dependencies['@google/genai'], 'the chatbot still needs the shared AI package');
  const stylesheet = await readFile(path.join(root, 'src/index.css'), 'utf8');
  assert.doesNotMatch(stylesheet, /pixel-studio/i);
  assert.match(stylesheet, /\.panel-loading\s*\{/);
});

test('production artifact check catches additional entries and recognizable removed code', async (t) => {
  const fixture = await mkdtemp(path.join(os.tmpdir(), 'ncraft-artifact-check-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(path.join(fixture, 'assets'));
  await writeFile(path.join(fixture, 'index.html'), '<!doctype html><title>panel</title>');
  const bundle = path.join(fixture, 'assets', 'panel.js');
  await writeFile(bundle, 'console.log("live panel");');
  await assert.doesNotReject(verifyProductionFrontend(fixture));
  await writeFile(path.join(fixture, 'demo.html'), '<title>old entry</title>');
  await assert.rejects(verifyProductionFrontend(fixture), /only the live index.html/);
  await rm(path.join(fixture, 'demo.html'));
  await writeFile(bundle, 'console.log("Pixel Studio");');
  await assert.rejects(verifyProductionFrontend(fixture), /Removed feature marker/);
  await writeFile(bundle, 'console.log("mockPanelData");');
  await assert.rejects(verifyProductionFrontend(fixture), /Removed feature marker/);
  await writeFile(bundle, 'console.log("live panel");');
  await writeFile(path.join(fixture, 'assets', 'pixel-studio.js'), '');
  await assert.rejects(verifyProductionFrontend(fixture), /Removed feature artifact/);
});
