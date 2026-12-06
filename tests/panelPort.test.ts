import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { resolvePanelPort } from '../src/panelPort.ts';
import { KNOWN_KEYS } from '../scripts/env-schema.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manageSource = path.join(projectRoot, 'manage.sh');
const serverSource = path.join(projectRoot, 'server.ts');
const envManagerSource = path.join(projectRoot, 'scripts', 'env-manager.mjs');
const envManagerModules = ['env-manager.mjs', 'env-schema.mjs', 'env-doc.mjs', 'env-format.mjs', 'env-service.mjs', 'env-wizard.mjs'];
const exampleSource = path.join(projectRoot, '.env.example');
const testToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function httpCode(port: number, requestPath = '/api/health'): Promise<number> {
  return new Promise((resolve) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: requestPath, timeout: 2_000 }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', () => resolve(0));
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.end();
  });
}

async function waitForHttp(port: number, expected = 200, timeoutMs = 30_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let code = 0;
  while (Date.now() < deadline) {
    code = await httpCode(port);
    if (code === expected) return code;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return code;
}

// ---------------------------------------------------------------------------
// Unit tests: resolvePanelPort precedence (NCRAFT_PORT > PORT > 3000)
// ---------------------------------------------------------------------------

test('resolvePanelPort: NCRAFT_PORT=3000 with PORT=8080 resolves to 3000', () => {
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '3000', PORT: '8080' }), 3000);
});

test('resolvePanelPort: NCRAFT_PORT=4000 with PORT=8080 resolves to 4000', () => {
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '4000', PORT: '8080' }), 4000);
});

test('resolvePanelPort: NCRAFT_PORT unset with PORT=8080 resolves to 8080 (legacy behavior)', () => {
  assert.equal(resolvePanelPort({ PORT: '8080' }), 8080);
});

test('resolvePanelPort: system PORT unset with .env PORT=4000 resolves to 4000', () => {
  // dotenv merges .env into process.env, so the helper sees PORT=4000.
  assert.equal(resolvePanelPort({ PORT: '4000' }), 4000);
});

test('resolvePanelPort: both variables unset resolves to 3000', () => {
  assert.equal(resolvePanelPort({}), 3000);
});

test('resolvePanelPort: empty NCRAFT_PORT falls through to PORT', () => {
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '', PORT: '8080' }), 8080);
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '  ', PORT: '8080' }), 8080);
});

test('resolvePanelPort: invalid values are rejected', () => {
  assert.throws(() => resolvePanelPort({ PORT: 'abc' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '70000' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '0' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '3.5' }), /entre 1 et 65535/);
});

// ---------------------------------------------------------------------------
// Static wiring: server.ts, manage.sh, env-manager, .env.example stay in sync
// ---------------------------------------------------------------------------

test('server.ts resolves its listen port through resolvePanelPort', async () => {
  const source = await readFile(serverSource, 'utf8');
  assert.match(source, /import \{ resolvePanelPort \} from '\.\/src\/panelPort\.ts'/);
  assert.match(source, /const port = resolvePanelPort\(\)/);
  assert.doesNotMatch(source, /Number\(process\.env\.PORT \|\| 3000\)/);
});

test('manage.sh resolves NCRAFT_PORT before PORT and exports it to the child', async () => {
  const source = await readFile(manageSource, 'utf8');
  const ncraftRead = source.indexOf('read_env NCRAFT_PORT');
  const genericRead = source.indexOf('read_env PORT');
  assert.ok(ncraftRead !== -1, 'manage.sh must read NCRAFT_PORT');
  assert.ok(genericRead !== -1, 'manage.sh must read PORT');
  assert.ok(ncraftRead < genericRead, 'NCRAFT_PORT must be read before PORT');
  assert.match(source, /export PORT NCRAFT_PORT="\$PORT" NODE_ENV=production/);
});

test('manage.sh env menu delegates to the schema-driven manager', async () => {
  // Regression guard for `descriptions[$i]: unbound variable`: the menu no
  // longer keeps parallel arrays in Bash, it renders from scripts/env-schema.mjs.
  const source = await readFile(manageSource, 'utf8');
  assert.doesNotMatch(source, /^\s*keys=\(/m, 'Bash keys array must not come back');
  assert.doesNotMatch(source, /^\s*descriptions=\(/m, 'Bash descriptions array must not come back');
  assert.match(source, /node "\$ENV_HELPER" menu/, 'cmd_env_menu must launch the JS manager');
  for (const key of ['NCRAFT_PORT', 'PIXEL_STUDIO_NIM_MODEL', 'PIXEL_STUDIO_GEMINI_MODEL']) {
    assert.ok(KNOWN_KEYS.includes(key), `${key} must stay available in the manager`);
  }
});

test('every schema key still has one description record', async () => {
  const schema = await readFile(path.join(projectRoot, 'scripts', 'env-schema.mjs'), 'utf8');
  assert.doesNotMatch(schema, /\bknown\s*=\s*\[/, 'the duplicate flat key list must not come back');
  for (const key of KNOWN_KEYS) {
    assert.ok(schema.includes(`key: '${key}'`), `${key} must keep its metadata record`);
  }
});

test('env-manager lists NCRAFT_PORT and .env.example documents it', async () => {
  const example = await readFile(exampleSource, 'utf8');
  assert.match(example, /^# NCRAFT_PORT=3000$/m);
  assert.match(example, /Railway/);

  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-env-list-'));
  try {
    await mkdir(path.join(root, 'scripts'));
    for (const module of envManagerModules) {
    await copyFile(path.join(projectRoot, 'scripts', module), path.join(root, 'scripts', module));
  }
    await copyFile(exampleSource, path.join(root, '.env.example'));
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), 'list'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^NCRAFT_PORT=/m);
    assert.match(result.stdout, /[Pp]rioritaire sur PORT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Integration: manage.sh lifecycle with a fake panel + unmanaged HTTP 401
// ---------------------------------------------------------------------------

async function createManageFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-manage-test-'));
  await mkdir(path.join(root, 'scripts'));
  await mkdir(path.join(root, 'build'));
  await mkdir(path.join(root, 'dist'));
  await mkdir(path.join(root, '.git'));
  await copyFile(manageSource, path.join(root, 'manage.sh'));
  for (const module of envManagerModules) {
    await copyFile(path.join(projectRoot, 'scripts', module), path.join(root, 'scripts', module));
  }
  await copyFile(exampleSource, path.join(root, '.env.example'));
  await writeFile(path.join(root, 'package.json'), '{"name":"fixture","type":"module"}\n');
  await writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><title>fixture</title>\n');
  await writeFile(
    path.join(root, 'build', 'server.js'),
    [
      "import http from 'node:http';",
      'const port = Number(process.env.NCRAFT_PORT || process.env.PORT || 3000);',
      "http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, port })); })",
      "  .listen(port, '0.0.0.0', () => console.log(`fake panel on ${port}`));",
      '',
    ].join('\n'),
  );
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${testToken}\nPORT=3000\n`, { mode: 0o600 });
  return root;
}

interface ManageResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Async on purpose: manage.sh probes the port with curl, so an unmanaged
 * service started by the test must stay responsive while the script runs.
 * A synchronous spawn would block this event loop and curl would see no answer.
 */
function runManage(root: string, args: string[], env: NodeJS.ProcessEnv): Promise<ManageResult> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
  delete childEnv.DATA_DIR;
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [path.join(root, 'manage.sh'), ...args], {
      cwd: root,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`manage.sh ${args.join(' ')} timed out\n${stdout}\n${stderr}`));
    }, 60_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

test('manage.sh reads .env PORT when the shell defines neither variable', async (t) => {
  const root = await createManageFixture();
  const fromEnvFile = await getFreePort();
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${testToken}\nPORT=${fromEnvFile}\n`, { mode: 0o600 });
  t.after(async () => {
    await runManage(root, ['stop'], {});
    await rm(root, { recursive: true, force: true });
  });

  const env: NodeJS.ProcessEnv = { PORT: '', NCRAFT_PORT: '' };
  let result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(fromEnvFile), 200, '.env PORT must be used when no shell override exists');
  assert.match(result.stdout, new RegExp(`port ${fromEnvFile}`), 'start must announce the .env port');

  result = await runManage(root, ['status'], env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`port ${fromEnvFile}`), 'status must probe the .env port');

  await runManage(root, ['stop'], env);
});

test('manage.sh: shell NCRAFT_PORT beats an .env PORT', async (t) => {
  const root = await createManageFixture();
  const fromEnvFile = await getFreePort();
  const fromShell = await getFreePort();
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${testToken}\nPORT=${fromEnvFile}\n`, { mode: 0o600 });
  t.after(async () => {
    await runManage(root, ['stop'], {});
    await rm(root, { recursive: true, force: true });
  });

  const env: NodeJS.ProcessEnv = { NCRAFT_PORT: String(fromShell) };
  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(fromShell), 200, 'shell NCRAFT_PORT must win over .env PORT');
  assert.equal(await httpCode(fromEnvFile), 0, '.env PORT must not be bound when NCRAFT_PORT is set');

  await runManage(root, ['stop'], env);
});

test('manage.sh: NCRAFT_PORT bypasses an unmanaged HTTP 401 service on PORT', async (t) => {
  const root = await createManageFixture();
  const panelPort = await getFreePort();
  const unmanagedPort = await getFreePort();
  const unmanaged = createServer((_req, res) => {
    res.writeHead(401);
    res.end('unauthorized');
  });
  await new Promise<void>((resolve) => unmanaged.listen(unmanagedPort, '127.0.0.1', resolve));
  t.after(async () => {
    await runManage(root, ['stop'], { NCRAFT_PORT: String(panelPort), PORT: String(unmanagedPort) });
    await new Promise<void>((resolve) => unmanaged.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  assert.equal(await httpCode(unmanagedPort), 401, 'unmanaged service must answer 401 before start');

  const env = { NCRAFT_PORT: String(panelPort), PORT: String(unmanagedPort) };
  let result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(panelPort), 200, 'panel must answer health on NCRAFT_PORT');
  assert.equal(await httpCode(unmanagedPort), 401, 'unmanaged service must be untouched');

  result = await runManage(root, ['status'], env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`port ${panelPort}`), 'status must check the resolved port');

  result = await runManage(root, ['restart'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(panelPort), 200, 'restart must preserve NCRAFT_PORT');

  result = await runManage(root, ['stop'], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await httpCode(panelPort), 0, 'panel must be stopped');
  assert.equal(await httpCode(unmanagedPort), 401, 'unmanaged service must never be stopped');
});

test('manage.sh: without NCRAFT_PORT an unmanaged service on PORT still blocks startup', async (t) => {
  const root = await createManageFixture();
  const unmanagedPort = await getFreePort();
  const unmanaged = createServer((_req, res) => {
    res.writeHead(401);
    res.end('unauthorized');
  });
  await new Promise<void>((resolve) => unmanaged.listen(unmanagedPort, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => unmanaged.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  const env: NodeJS.ProcessEnv = { PORT: String(unmanagedPort) };
  delete env.NCRAFT_PORT;
  const result = await runManage(root, ['start'], env);
  assert.notEqual(result.status, 0, 'start must refuse when PORT is held by an unmanaged service');
  assert.match(result.stderr, /sans PID ncraft/);
  assert.equal(await httpCode(unmanagedPort), 401, 'unmanaged service must be untouched');
});

// ---------------------------------------------------------------------------
// Integration: server.ts listens on NCRAFT_PORT despite a generic PORT
// ---------------------------------------------------------------------------

test('server.ts listens on NCRAFT_PORT when PORT points elsewhere', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-server-test-'));
  await mkdir(path.join(root, 'bedrock', 'server'), { recursive: true });
  const panelPort = await getFreePort();
  const genericPort = await getFreePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NCRAFT_PORT: String(panelPort),
      PORT: String(genericPort),
      DATA_DIR: path.join(root, 'data'),
      BEDROCK_SERVER_DIR: path.join(root, 'bedrock', 'server'),
      PANEL_TOKEN: testToken,
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  // Resolve once: tests can be cancelled, so never wait for a second exit event.
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    await rm(root, { recursive: true, force: true });
  });

  const code = await waitForHttp(panelPort, 200, 45_000);
  assert.equal(code, 200, `server must answer health on NCRAFT_PORT; output: ${output.slice(-500)}`);
  assert.equal(await httpCode(genericPort), 0, 'server must not listen on the generic PORT');
  child.kill('SIGTERM');
  const exitCode = await exited;
  assert.equal(exitCode, 0, `server must shut down cleanly; output: ${output.slice(-500)}`);
});
