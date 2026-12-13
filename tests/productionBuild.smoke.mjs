import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

// Run after npm run build; no real Bedrock process, provider or tunnel is contacted.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'ncraft-production-build-'));
let child;
let logs = '';
async function stopChild() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  let timer;
  await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 10_000); })]);
  if (timer) clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
}
try {
  await mkdir(path.join(fixture, 'data'));
  await copyFile(path.join(root, 'data', 'versions.json'), path.join(fixture, 'data', 'versions.json'));
  await symlink(path.join(root, 'dist'), path.join(fixture, 'dist'));
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const token = randomBytes(32).toString('hex');
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'x-forwarded-proto': 'https', origin: `https://127.0.0.1:${port}` };
  const start = async () => {
    logs = '';
    child = spawn(process.execPath, [path.join(root, 'build/server.js')], {
      cwd: fixture,
      env: {
        PATH: process.env.PATH, HOME: fixture, NODE_ENV: 'production', NCRAFT_PORT: String(port),
        DATA_DIR: path.join(fixture, 'data'), BEDROCK_SERVER_DIR: path.join(fixture, 'bedrock/server'),
        PANEL_TOKEN: token, TUNNEL_PROVIDER: 'portwarp',
        PORTWARP_BIN: path.join(fixture, 'missing-portwarp'), BDS_RESTART_ENABLED: 'false',
        GEMINI_API_KEY: 'offline-fixture-key', NVIDIA_NIM_API_KEY: 'offline-fixture-key', CHATBOT_DAILY_LIMIT: '0', TZ: 'UTC',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { logs += chunk; });
    child.stderr.on('data', (chunk) => { logs += chunk; });
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      try { if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) })).ok) { ready = true; break; } } catch { /* Wait for fixture startup. */ }
      await delay(100);
    }
    assert.ok(ready, `compiled panel did not start: ${logs}`);
  };
  await start();

  assert.equal((await fetch(base)).status, 400, 'plain production HTTP is not an interactive path');
  const index = await fetch(base, { headers: { ...headers, accept: 'text/html' } });
  assert.equal(index.status, 200);
  assert.match(index.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
  const html = await index.text();
  assert.match(html, /Nebula Craft/);
  const bundle = html.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(bundle);
  assert.equal((await fetch(new URL(bundle, base), { headers })).status, 200);
  for (const retired of ['/demo.html', '/demo%2ehtml', '/%64emo.html']) {
    assert.equal((await fetch(`${base}${retired}`, { headers })).status, 404, retired);
  }
  const loginBody = JSON.stringify({ token });
  const forged = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { ...headers, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example', 'content-type': 'application/json' }, body: loginBody,
  });
  assert.equal(forged.status, 403, 'a forwarded Host cannot override the browser origin');
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: loginBody,
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /; HttpOnly; SameSite=Strict;.*; Secure$/);
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie);
  const status = await fetch(`${base}/api/server/status`, { headers: { ...headers, cookie } });
  assert.equal(status.status, 200);
  const payload = await status.json();
  assert.equal(payload.chatbot.geminiConfigured, true);
  assert.equal(payload.chatbot.nvidiaConfigured, true);
  assert.equal(payload.chatbot.dailyLimit, 0);
  assert.equal(payload.chatbot.serverOnline, false);

  const webSocket = new WebSocket(`ws://127.0.0.1:${port}/api/server/console`, { headers: { ...headers, cookie } });
  const snapshot = once(webSocket, 'message');
  await once(webSocket, 'open');
  assert.equal(JSON.parse((await snapshot)[0].toString()).type, 'snapshot');
  const closed = once(webSocket, 'close');
  webSocket.close(); await closed;
  for (const [route, method] of [['status', 'GET'], ['generate', 'POST'], ['animate', 'POST']]) {
    const response = await fetch(`${base}/api/pixel-studio/${route}`, {
      method, headers: { ...headers, cookie, 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    assert.equal(response.status, 404);
  }
  await stopChild();

  // An old .env remains untouched. The old explicit origin still works when a
  // different reverse proxy rewrites Host; the removed trust value is ignored.
  const envPath = path.join(fixture, '.env');
  const legacy = `# retained operator settings\nPANEL_ORIGIN=https://panel.example.test\nPANEL_TRUST_PROXY=invalid-old-value\n`;
  await writeFile(envPath, legacy, { mode: 0o600 });
  await start();
  const legacyLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { ...headers, origin: 'https://panel.example.test', 'content-type': 'application/json' }, body: loginBody,
  });
  assert.equal(legacyLogin.status, 200);
  assert.equal(await readFile(envPath, 'utf8'), legacy);
  console.log('PASS compiled production HTTPS-proxy login, secure cookie, WebSocket, CSRF, legacy settings and retired routes');
} finally {
  await stopChild();
  await rm(fixture, { recursive: true, force: true });
}
