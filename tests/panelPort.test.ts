import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFile, chmod, copyFile, link, lstat, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import dotenv from 'dotenv';
import { scanEnvironment } from '../src/envFile.mjs';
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
const runtimeModules = ['panelPort.mjs', 'envFile.mjs'];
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
// Unit tests: resolvePanelPort precedence (NCRAFT_PORT > 3000; generic PORT ignored)
// ---------------------------------------------------------------------------

test('resolvePanelPort: NCRAFT_PORT=3000 with PORT=8080 resolves to 3000', () => {
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '3000', PORT: '8080' }), 3000);
});

test('resolvePanelPort: NCRAFT_PORT=4000 with PORT=8080 resolves to 4000', () => {
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '4000', PORT: '8080' }), 4000);
});

test('resolvePanelPort: generic PORT=8080 is ignored without NCRAFT_PORT', () => {
  assert.equal(resolvePanelPort({ PORT: '8080' }), 3000);
});

test('resolvePanelPort: .env generic PORT is ignored; dedicated file setting is honored', () => {
  assert.equal(resolvePanelPort({}, { PORT: '4000' }), 3000);
  assert.equal(resolvePanelPort({}, { PORT: '4000', NCRAFT_PORT: '3123' }), 3123);
  assert.equal(resolvePanelPort({ NCRAFT_PORT: '4123' }, { NCRAFT_PORT: '3123' }), 4123);
});

test('resolvePanelPort: both variables unset resolves to 3000', () => {
  assert.equal(resolvePanelPort({}), 3000);
});

test('resolvePanelPort: explicitly empty NCRAFT_PORT is invalid and never falls through', () => {
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '', PORT: '8080' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '  ', PORT: '8080' }), /entre 1 et 65535/);
});

test('resolvePanelPort: invalid values are rejected', () => {
  assert.equal(resolvePanelPort({ PORT: 'abc' }), 3000, 'generic host values do not control the panel');
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: 'abc' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '70000' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '0' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '3.5' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '0003000' }), /entre 1 et 65535/);
  assert.throws(() => resolvePanelPort({ NCRAFT_PORT: '' }, { NCRAFT_PORT: '3000' }), /entre 1 et 65535/);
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

test('manage.sh shares the dedicated resolver and never exports a replacement PORT', async () => {
  const source = await readFile(manageSource, 'utf8');
  const helper = await readFile(path.join(projectRoot, 'scripts', 'panel-port.mjs'), 'utf8');
  assert.match(source, /load_panel_config/);
  assert.match(source, /export NCRAFT_PORT="\$PANEL_PORT" NODE_ENV=production/);
  assert.doesNotMatch(source, /export PORT(?:[= ]|$)/m);
  assert.match(helper, /from '\.\.\/src\/panelPort\.mjs'/);
});

test('manage.sh env menu delegates to the schema-driven manager', async () => {
  // Regression guard for `descriptions[$i]: unbound variable`: the menu no
  // longer keeps parallel arrays in Bash, it renders from scripts/env-schema.mjs.
  const source = await readFile(manageSource, 'utf8');
  assert.doesNotMatch(source, /^\s*keys=\(/m, 'Bash keys array must not come back');
  assert.doesNotMatch(source, /^\s*descriptions=\(/m, 'Bash descriptions array must not come back');
  assert.match(source, /node "\$ENV_HELPER" menu/, 'cmd_env_menu must launch the JS manager');
  for (const key of ['NCRAFT_PORT', 'GEMINI_API_KEY', 'NVIDIA_NIM_API_KEY', 'CHATBOT_GEMINI_MODEL', 'CHATBOT_NIM_MODEL']) {
    assert.ok(KNOWN_KEYS.includes(key), `${key} must stay available in the manager`);
  }
  assert.ok(!KNOWN_KEYS.includes('PIXEL_STUDIO_NIM_MODEL'));
  assert.ok(!KNOWN_KEYS.includes('PIXEL_STUDIO_GEMINI_MODEL'));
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
      env: isolatedEnvironment(root),
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^NCRAFT_PORT=/m);
    assert.match(result.stdout, /PORT générique est ignoré|PORT générique/);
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
  await mkdir(path.join(root, 'src'));
  await mkdir(path.join(root, 'node_modules'));
  await mkdir(path.join(root, 'build'));
  await mkdir(path.join(root, 'dist'));
  await mkdir(path.join(root, '.git'));
  await copyFile(manageSource, path.join(root, 'manage.sh'));
  for (const module of envManagerModules) {
    await copyFile(path.join(projectRoot, 'scripts', module), path.join(root, 'scripts', module));
  }
  await copyFile(path.join(projectRoot, 'scripts', 'panel-port.mjs'), path.join(root, 'scripts', 'panel-port.mjs'));
  for (const module of runtimeModules) await copyFile(path.join(projectRoot, 'src', module), path.join(root, 'src', module));
  await copyFile(exampleSource, path.join(root, '.env.example'));
  await writeFile(path.join(root, 'package.json'), '{"name":"fixture","type":"module"}\n');
  await writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><title>fixture</title>\n');
  await writeFile(
    path.join(root, 'build', 'server.js'),
    [
      "import http from 'node:http';",
      "import fs from 'node:fs';",
      "fs.appendFileSync('starts.log', `${process.env.NCRAFT_PORT}|${process.env.PORT ?? '-'}|${process.env.TUNNEL_PROVIDER ?? '-'}\\n`);",
      "if (process.env.FIXTURE_MODE === 'crash') { console.error('simulated app failure'); process.exit(2); }",
      "if (process.env.FIXTURE_MODE === 'mutate') fs.appendFileSync('.env', '\\nCUSTOM_EXTERNAL_EDIT=preserved\\n');",
      'const port = Number(process.env.NCRAFT_PORT || 3000);',
      "const server = http.createServer((req, res) => {",
      "  if (process.env.FIXTURE_MODE === 'unauthorized') { res.writeHead(401); res.end(); }",
      "  else if (process.env.FIXTURE_MODE === 'malformed') { res.writeHead(200); res.end('not JSON'); }",
      "  else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: process.env.FIXTURE_MODE !== 'wrong-ok', panelTokenConfigured: process.env.FIXTURE_MODE !== 'wrong-health' })); }",
      "  if (['wrong-health', 'wrong-ok', 'malformed', 'unauthorized'].includes(process.env.FIXTURE_MODE)) setTimeout(() => server.close(() => process.exit(2)), 50);",
      "});",
      "const listen = () => server.listen(port, '0.0.0.0', () => console.log(`fake panel on ${port}`));",
      "if (process.env.FIXTURE_MODE === 'slow-listen') setTimeout(listen, 1200); else listen();",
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

function isolatedEnvironment(root: string): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: root };
  for (const key of Object.keys(childEnv)) {
    if (/(?:TOKEN|API_KEY|SECRET|PASSWORD|CREDENTIAL|PRIVATE_KEY|AUTH)/i.test(key)) delete childEnv[key];
  }
  for (const key of ['DATA_DIR', 'NCRAFT_PORT', 'PORT', 'PANEL_TOKEN', 'TUNNEL_PROVIDER', 'DOTENV_KEY', 'FIXTURE_MODE', 'NODE_OPTIONS']) delete childEnv[key];
  return childEnv;
}

/**
 * Async on purpose: manage.sh probes ports, so an unmanaged
 * service started by the test must stay responsive while the script runs.
 * A synchronous spawn would block this event loop and curl would see no answer.
 */
function runManage(root: string, args: string[], env: NodeJS.ProcessEnv): Promise<ManageResult> {
  const childEnv = isolatedEnvironment(root);
  for (const [key, value] of Object.entries(env)) { if (value === undefined) delete childEnv[key]; else childEnv[key] = value; }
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

test('manage.sh ignores .env PORT and uses 3000 when the dedicated port is absent', async (t) => {
  const root = await createManageFixture();
  const fromEnvFile = await getFreePort();
  const original = `PANEL_TOKEN=${testToken}\nPORT=${fromEnvFile}\n`;
  await writeFile(path.join(root, '.env'), original, { mode: 0o600 });
  t.after(async () => {
    await runManage(root, ['stop'], {});
    await rm(root, { recursive: true, force: true });
  });

  let result = await runManage(root, ['start'], {});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(3000), 200, 'default must be used when dedicated setting is absent');
  assert.equal(await httpCode(fromEnvFile), 0, '.env PORT must not be bound');
  assert.match(result.stdout, /port 3000/);
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original, 'no repair without a confirmed conflict');

  result = await runManage(root, ['status'], {});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /port 3000/, 'status must probe the dedicated default');
  await runManage(root, ['stop'], {});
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

test('manage.sh: an occupied generic PORT triggers only the dedicated-port recovery', async (t) => {
  const root = await createManageFixture();
  const unmanagedPort = await getFreePort();
  const unmanaged = createServer((_req, res) => { res.writeHead(401); res.end('unauthorized'); });
  await new Promise<void>((resolve, reject) => { unmanaged.once('error', reject); unmanaged.listen(unmanagedPort, '127.0.0.1', resolve); });
  const env: NodeJS.ProcessEnv = { PORT: String(unmanagedPort) };
  t.after(async () => {
    await runManage(root, ['stop'], env);
    await new Promise<void>((resolve) => unmanaged.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.equal(await waitForHttp(3000), 200);
  assert.equal(await httpCode(unmanagedPort), 401, 'unmanaged service must remain untouched');
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /^NCRAFT_PORT=3000$/m);
});

// ---------------------------------------------------------------------------
// Integration: server.ts listens on NCRAFT_PORT despite a generic PORT
// ---------------------------------------------------------------------------

test('server.ts listens on NCRAFT_PORT when PORT points elsewhere', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-server-test-'));
  await mkdir(path.join(root, 'bedrock', 'server'), { recursive: true });
  await symlink(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const panelPort = await getFreePort();
  const genericPort = await getFreePort();
  const child = spawn(process.execPath, ['--import', 'tsx', serverSource], {
    cwd: root,
    env: {
      ...isolatedEnvironment(root),
      NCRAFT_PORT: String(panelPort),
      PORT: String(genericPort),
      DATA_DIR: path.join(root, 'data'),
      BEDROCK_SERVER_DIR: path.join(root, 'bedrock', 'server'),
      PANEL_TOKEN: testToken,
      NODE_ENV: 'production',
      TUNNEL_PROVIDER: 'portwarp',
      PORTWARP_BIN: path.join(root, 'missing-pwrp'),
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

// ---------------------------------------------------------------------------
// Auto Port Recovery: disposable fixtures only. Port 8080 below is a mock,
// never a real Railway service. Tests fail rather than commandeer a listener.
// ---------------------------------------------------------------------------

async function listenHttp401(port: number) {
  const server = createServer((_request, response) => { response.writeHead(401); response.end('mock ttyd'); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

async function closeServer(server: ReturnType<typeof createServer> | ReturnType<typeof createNetServer>) {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function backups(root: string) {
  return (await readdir(root)).filter((name) => name.startsWith('.env.backup-')).sort();
}

async function starts(root: string) {
  return (await readFile(path.join(root, 'starts.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
}

function assertNoSecrets(result: ManageResult, ...secrets: string[]) {
  for (const secret of secrets) {
    assert.ok(!(result.stdout + result.stderr).includes(secret), 'a diagnostic must not expose a secret');
  }
}

test('dotenv scanner matches the locked dotenv parser for unusual and multiline values', () => {
  const samples = [
    `# note\nPANEL_TOKEN=${testToken}\nPORT=8080\n`,
    `export PANEL_TOKEN: '${testToken}'\rPORT: 8080\r`,
    `\ufeffPANEL_TOKEN\u00a0=\u00a0"${testToken}"\nexport\u00a0PORT\u00a0=\u00a08080\n`,
    `PANEL_TOKEN="${testToken}" # note\r\nCUSTOM="line one\r\nNCRAFT_PORT=9876\r\nline # two"\r\nPORT: 8080`,
    'A=`backtick\nwith=equals`\nB="quoted # text"\nC=plain#comment\n',
    "X='single\nline'\nY=\"escaped\\nnewlines\"\nX=last\n",
    '\n# comments\n\nexport NCRAFT_PORT = "3000"\n',
  ];
  for (const source of samples) {
    const scan = scanEnvironment(source);
    assert.deepEqual({ ...scan.values }, dotenv.parse(source));
    assert.deepEqual(scan.issues, [], 'ordinary dotenv syntax should be safe to append to');
  }
  assert.ok(scanEnvironment('PANEL_TOKEN:bad\n').issues.length, 'ambiguous panel token must be refused');
  assert.ok(scanEnvironment('\ufeffNCRAFT_PORT:bad\n').issues.length, 'ambiguous BOM-prefixed dedicated port must be refused');
  assert.ok(scanEnvironment('CUSTOM="unclosed\n').issues.length, 'unclosed quotes must be refused');
});

test('Railway mock: recover on 3000, preserve bytes/metadata/secrets, back up privately, and remain idempotent', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const env = { PORT: '8080' };
  t.after(async () => {
    await runManage(root, ['stop'], env);
    await closeServer(ttyd);
    await rm(root, { recursive: true, force: true });
  });
  const privateKey = 'dummy-gemini-key-for-recovery-fixture';
  const otherKey = 'dummy-nvidia-key-for-recovery-fixture';
  const multilineSecret = 'dummy-multiline-continuation-never-print';
  const original = [
    '# Operator settings and unusual dotenv syntax',
    `PANEL_TOKEN: "${testToken}"  # unchanged`,
    `GEMINI_API_KEY="${privateKey}"`,
    `NVIDIA_NIM_API_KEY: ${otherKey}`,
    `CUSTOM_PRIVATE_KEY="first line\r\nNCRAFT_PORT=4567\r\n${multilineSecret}"`,
    'export FEATURE_FLAG=`enabled # literal`',
    'TUNNEL_PROVIDER=localtonet',
    'NCRAFT_TUNNEL_PROVIDER_MIGRATION=portwarp-v1',
    'PORT=12345',
    '# no final newline',
  ].join('\r\n');
  const envPath = path.join(root, '.env');
  await writeFile(envPath, original, { mode: 0o640 });
  await chmod(envPath, 0o640);
  const before = await stat(envPath);
  assert.equal(await httpCode(8080), 401);

  let result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.match(result.stdout, /Une seule tentative/);
  assert.match(result.stdout, /Récupération du port enregistrée/);
  assertNoSecrets(result, testToken, privateKey, otherKey);
  assert.equal(await httpCode(8080), 401, 'mock ttyd must stay alive and unchanged');
  assert.equal(await waitForHttp(3000), 200);
  assert.deepEqual(await starts(root), ['3000|8080|localtonet'], 'one attempt, generic PORT inherited intact');

  const after = await stat(envPath);
  assert.equal(after.ino, before.ino, 'in-place append preserves inode, ACLs and extended attributes');
  assert.equal(after.uid, before.uid);
  assert.equal(after.gid, before.gid);
  assert.equal(after.mode & 0o7777, before.mode & 0o7777);
  const repaired = await readFile(envPath, 'utf8');
  assert.equal(repaired, `${original}\r\nNCRAFT_PORT=3000\r\n`);
  assert.deepEqual(dotenv.parse(repaired), { ...dotenv.parse(original), NCRAFT_PORT: '3000' });
  let saved = await backups(root);
  assert.equal(saved.length, 1);
  assert.equal(await readFile(path.join(root, saved[0]), 'utf8'), original, 'backup precedes the edit');
  assert.equal((await stat(path.join(root, saved[0]))).mode & 0o777, 0o600);

  result = await runManage(root, ['status'], env);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /health API et identité vérifiées/);
  assertNoSecrets(result, testToken, privateKey, otherKey, multilineSecret);
  result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(await starts(root), ['3000|8080|localtonet'], 'already-running start is a no-op');
  assert.deepEqual(await backups(root), saved);

  result = await runManage(root, ['stop'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await httpCode(8080), 401, 'stopping the dashboard must not stop ttyd');
  result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await readFile(envPath, 'utf8'), repaired);
  saved = await backups(root);
  assert.equal(saved.length, 1, 'subsequent starts must not repair or back up again');
  assert.equal((await starts(root)).length, 2, 'only the requested starts launch a process');
});

test('recovery refuses an occupied non-HTTP 3000 and leaves both services alone', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const other = createNetServer();
  await new Promise<void>((resolve, reject) => { other.once('error', reject); other.listen(3000, '127.0.0.1', resolve); });
  t.after(async () => { await closeServer(other); await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  const envPath = path.join(root, '.env');
  const original = await readFile(envPath);
  const result = await runManage(root, ['start'], { PORT: '8080' });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.match(result.stderr, /Récupération impossible.*occupé/);
  assert.deepEqual(await readFile(envPath), original);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), []);
  assert.equal(await httpCode(8080), 401);
  assert.ok(other.listening, 'non-HTTP listener on 3000 must remain active');
});

test('an unmanaged HTTP 200 with an imitation health body is never accepted as the panel', async (t) => {
  const root = await createManageFixture();
  const impostor = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, panelTokenConfigured: true }));
  });
  await new Promise<void>((resolve, reject) => { impostor.once('error', reject); impostor.listen(3000, '127.0.0.1', resolve); });
  t.after(async () => { await closeServer(impostor); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'));
  const result = await runManage(root, ['start'], {});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /occupé sans PID/);
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.deepEqual(await starts(root), []);
  const status = await runManage(root, ['status'], {});
  assert.match(status.stdout, /occupé sans PID/);
  assert.doesNotMatch(status.stdout, /identité vérifiées/);
  assert.equal(await httpCode(3000), 200, 'the unrelated listener must not be stopped');
});

test('explicit custom panel port is preserved despite occupied 3000 and generic 8080', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const other = createNetServer();
  await new Promise<void>((resolve, reject) => { other.once('error', reject); other.listen(3000, '127.0.0.1', resolve); });
  const port = await getFreePort();
  const original = `PANEL_TOKEN=${testToken}\nexport NCRAFT_PORT: ${port}\nPORT=12345\nCUSTOM_FLAG=keep\n`;
  await writeFile(path.join(root, '.env'), original);
  const env = { PORT: '8080' };
  t.after(async () => {
    await runManage(root, ['stop'], env);
    await closeServer(other);
    await closeServer(ttyd);
    await rm(root, { recursive: true, force: true });
  });
  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await httpCode(port), 200);
  assert.equal(await httpCode(8080), 401);
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), [`${port}|8080|-`]);
  assert.doesNotMatch(result.stdout, /Récupération/);
});

test('invalid explicit NCRAFT_PORT, including blank, never falls back or gets overwritten', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  t.after(async () => { await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  for (const value of ['', '0', '70000', '3000.5', 'not-a-port', '0003000']) {
    const original = `PANEL_TOKEN=${testToken}\nNCRAFT_PORT=${value}\nPORT=12345\n`;
    await writeFile(path.join(root, '.env'), original);
    const result = await runManage(root, ['start'], { PORT: '8080' });
    assert.notEqual(result.status, 0, `explicit ${JSON.stringify(value)} must fail`);
    assert.match(result.stderr, /NCRAFT_PORT/);
    assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
    assertNoSecrets(result, testToken);
  }
  const original = `PANEL_TOKEN=${testToken}\nNCRAFT_PORT=4321\n`;
  await writeFile(path.join(root, '.env'), original);
  const override = await runManage(root, ['start'], { PORT: '8080', NCRAFT_PORT: '' });
  assert.notEqual(override.status, 0, 'an explicitly empty shell setting must not fall through to the file');
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), []);
  assert.equal(await httpCode(8080), 401);
});

test('missing .env, build, npm dependencies, or token never launches recovery', async (t) => {
  const ttyd = await listenHttp401(8080);
  t.after(async () => closeServer(ttyd));
  for (const problem of ['env', 'build', 'dependencies', 'incomplete-dependencies', 'token'] as const) {
    const root = await createManageFixture();
    try {
      const envPath = path.join(root, '.env');
      if (problem === 'env') await rm(envPath);
      if (problem === 'build') await rm(path.join(root, 'build', 'server.js'));
      if (problem === 'dependencies') await rm(path.join(root, 'node_modules'), { recursive: true });
      if (problem === 'incomplete-dependencies') {
        await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', dependencies: { 'ncraft-nonexistent-dependency': '1.0.0' } }));
      }
      if (problem === 'token') await writeFile(envPath, 'PANEL_TOKEN=short\nPORT=8080\n');
      const before = await readFile(envPath).catch(() => null);
      const result = await runManage(root, ['start'], { PORT: '8080' });
      assert.notEqual(result.status, 0, problem);
      assert.match(result.stderr, problem === 'env' ? /\.env absent/ : problem === 'build' ? /Build absent/ : problem === 'token' ? /PANEL_TOKEN/ : /Dépendances npm/);
      assert.deepEqual(await readFile(envPath).catch(() => null), before);
      assert.deepEqual(await backups(root), []);
      assert.deepEqual(await starts(root), [], `${problem} must be caught before a retry`);
      assertNoSecrets(result, testToken);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
  assert.equal(await httpCode(8080), 401);
});

test('unrelated invalid configuration is diagnosed without a retry or a write', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  t.after(async () => { await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  for (const setting of ['TUNNEL_PROVIDER=unknown', 'BDS_RESTART_TIME=28:00', 'GEMINI_API_KEY="bad key"']) {
    const original = `PANEL_TOKEN=${testToken}\n${setting}\nPORT=8080\n`;
    await writeFile(path.join(root, '.env'), original);
    const result = await runManage(root, ['start'], { PORT: '8080' });
    assert.notEqual(result.status, 0, setting);
    assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
    assert.match(result.stderr, /configuration invalide/);
    assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
    assertNoSecrets(result, testToken, 'bad key');
  }
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), []);
  assert.equal(await httpCode(8080), 401);
});

test('retired proxy settings do not block managed startup or rewrite the existing file', async (t) => {
  const root = await createManageFixture();
  const env = { NCRAFT_PORT: String(await getFreePort()) };
  t.after(async () => { await runManage(root, ['stop'], env); await rm(root, { recursive: true, force: true }); });
  const original = `PANEL_TOKEN=${testToken}\nPANEL_ORIGIN=not-an-origin\nPANEL_TRUST_PROXY=invalid-old-value\n`;
  await writeFile(path.join(root, '.env'), original, { mode: 0o600 });
  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await waitForHttp(Number(env.NCRAFT_PORT)), 200);
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
});

test('application failures are not retried without a confirmed legacy conflict', async (t) => {
  const root = await createManageFixture();
  t.after(async () => { await runManage(root, ['stop'], {}); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'));
  const result = await runManage(root, ['start'], { FIXTURE_MODE: 'crash' });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout + result.stderr, /Conflit de l’ancien choix|Récupération/);
  assert.equal((await starts(root)).length, 1, 'one ordinary start, no automatic retry');
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.deepEqual(await backups(root), []);
});

test('a failed recovery attempt is tried only once and reports both failures without editing .env', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const env = { PORT: '8080', FIXTURE_MODE: 'crash' };
  t.after(async () => { await runManage(root, ['stop'], env); await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'));
  const result = await runManage(root, ['start'], env);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.match(result.stderr, /tentative unique de récupération a échoué/);
  assert.equal((await starts(root)).length, 1);
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.deepEqual(await backups(root), []);
  assert.equal(await httpCode(8080), 401);
  assertNoSecrets(result, testToken);
});

test('malformed HTTP 200, either false health flag, and HTTP 401 cannot complete a recovery', async (t) => {
  const ttyd = await listenHttp401(8080);
  t.after(async () => closeServer(ttyd));
  for (const mode of ['wrong-health', 'wrong-ok', 'malformed', 'unauthorized']) {
    const root = await createManageFixture();
    const env = { PORT: '8080', FIXTURE_MODE: mode };
    try {
      const original = await readFile(path.join(root, '.env'));
      const result = await runManage(root, ['start'], env);
      assert.notEqual(result.status, 0, mode);
      assert.match(result.stderr, /tentative unique de récupération a échoué/);
      assert.equal((await starts(root)).length, 1);
      assert.deepEqual(await readFile(path.join(root, '.env')), original);
      assert.deepEqual(await backups(root), []);
    } finally {
      await runManage(root, ['stop'], env);
      await rm(root, { recursive: true, force: true });
    }
  }
  assert.equal(await httpCode(8080), 401);
});

test('a concurrent .env edit aborts persistence after healthy startup and reports both problems', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const env = { PORT: '8080', FIXTURE_MODE: 'mutate' };
  t.after(async () => { await runManage(root, ['stop'], env); await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'), 'utf8');
  const result = await runManage(root, ['start'], env);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.match(result.stderr, /\.env a changé/);
  assert.match(result.stderr, /récupération.*n’a pas pu être enregistrée/);
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), `${original}\nCUSTOM_EXTERNAL_EDIT=preserved\n`);
  assert.deepEqual(await backups(root), []);
  assert.equal((await starts(root)).length, 1);
  assert.equal(await httpCode(3000), 200, 'verified panel is not killed on persistence failure');
  assert.equal(await httpCode(8080), 401);
});

test('ambiguous, symlinked, hardlinked, non-UTF-8 and setuid .env files are never repaired', async (t) => {
  const ttyd = await listenHttp401(8080);
  t.after(async () => closeServer(ttyd));
  for (const kind of ['ambiguous', 'symlink', 'hardlink', 'encoding', 'special-mode'] as const) {
    const root = await createManageFixture();
    try {
      const envPath = path.join(root, '.env');
      const content = `PANEL_TOKEN=${testToken}\nPORT=8080\n${kind === 'ambiguous' ? 'UNFINISHED="never closed\n' : ''}`;
      await writeFile(envPath, content);
      if (kind === 'symlink') {
        const target = path.join(root, 'shared.env');
        await writeFile(target, content);
        await rm(envPath);
        await symlink(target, envPath);
      } else if (kind === 'hardlink') {
        await link(envPath, path.join(root, 'shared.env'));
      } else if (kind === 'encoding') {
        await appendFile(envPath, Buffer.from([0xff]));
      } else if (kind === 'special-mode') {
        await chmod(envPath, 0o4600);
      }
      const before = await readFile(envPath);
      const entry = await lstat(envPath);
      const result = await runManage(root, ['start'], { PORT: '8080' });
      assert.notEqual(result.status, 0, kind);
      assert.match(result.stderr, /récupération|Récupération/);
      assert.deepEqual(await readFile(envPath), before, kind);
      assert.equal((await lstat(envPath)).ino, entry.ino);
      assert.equal((await lstat(envPath)).mode & 0o7777, entry.mode & 0o7777);
      assert.deepEqual(await backups(root), []);
      assert.deepEqual(await starts(root), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('a dotenv vault blocks managed recovery without disclosing the key or modifying either file', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  t.after(async () => { await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'));
  const vault = 'disposable-vault-content-not-a-real-secret\n';
  await writeFile(path.join(root, '.env.vault'), vault);
  const vaultKey = 'dotenv://disposable-test-key-that-must-not-be-logged';
  const result = await runManage(root, ['start'], { PORT: '8080', DOTENV_KEY: vaultKey });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DOTENV_KEY/);
  assertNoSecrets(result, testToken, vaultKey);
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.equal(await readFile(path.join(root, '.env.vault'), 'utf8'), vault);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), []);
  assert.equal(await httpCode(8080), 401);
});

test('DOTENV_KEY without a vault allows normal management but never auto-edits plaintext .env', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const vaultKey = 'dotenv://disposable-test-key-that-must-not-be-logged';
  const env = { PORT: '8080', DOTENV_KEY: vaultKey };
  t.after(async () => { await runManage(root, ['stop'], env); await closeServer(ttyd); await rm(root, { recursive: true, force: true }); });
  const original = await readFile(path.join(root, '.env'));
  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /Conflit de l’ancien choix|Récupération/);
  assertNoSecrets(result, testToken, vaultKey);
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), ['3000|8080|-']);
  assert.equal(await httpCode(3000), 200);
  assert.equal(await httpCode(8080), 401);
  const stopped = await runManage(root, ['stop'], env);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(await httpCode(8080), 401);
});

test('forged PID with build/server.js in ttyd arguments cannot cause a stop or takeover', async (t) => {
  const root = await createManageFixture();
  await mkdir(path.join(root, 'data'));
  await writeFile(path.join(root, 'ttyd-mock.js'), [
    "import http from 'node:http';",
    "http.createServer((_req,res)=>{res.writeHead(401);res.end('mock ttyd');}).listen(8080,'127.0.0.1',()=>console.log('ready'));",
  ].join('\n'));
  const mock = spawn(process.execPath, ['ttyd-mock.js', 'build/server.js'], { cwd: root, env: isolatedEnvironment(root), stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((resolve) => mock.once('exit', () => resolve()));
  t.after(async () => {
    if (mock.exitCode === null && mock.signalCode === null) mock.kill('SIGTERM'); // only our mock
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    let text = '';
    mock.stdout.on('data', (chunk) => { text += chunk.toString(); if (text.includes('ready')) resolve(); });
    mock.once('error', reject);
    mock.once('exit', () => reject(new Error('mock ttyd exited before listening')));
  });
  await writeFile(path.join(root, 'data', 'panel.pid'), `${mock.pid}\n`);
  const before = await readFile(path.join(root, '.env'));
  for (const action of ['stop', 'start', 'restart']) {
    const result = await runManage(root, [action], { PORT: '8080' });
    assert.notEqual(result.status, 0, action);
    assert.match(result.stderr, /PID.*non vérifié|processus non vérifié/);
    assert.equal(await httpCode(8080), 401, 'the mock ttyd must remain alive');
    assert.equal(await readFile(path.join(root, 'data', 'panel.pid'), 'utf8'), `${mock.pid}\n`);
  }
  assert.deepEqual(await readFile(path.join(root, '.env')), before);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), []);
});

test('a listener that wins the 3000 preflight race is never taken over and no repair is written', async (t) => {
  const root = await createManageFixture();
  const ttyd = await listenHttp401(8080);
  const lateService = createNetServer();
  const env = { PORT: '8080', FIXTURE_MODE: 'slow-listen' };
  let lateListening = false;
  t.after(async () => {
    await runManage(root, ['stop'], env);
    if (lateListening) await closeServer(lateService);
    await closeServer(ttyd);
    await rm(root, { recursive: true, force: true });
  });
  const original = await readFile(path.join(root, '.env'));
  const running = runManage(root, ['start'], env);
  const deadline = Date.now() + 8000;
  while (!(await starts(root)).length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await starts(root)).length, 1, 'fake child must have passed the availability check');
  await new Promise<void>((resolve, reject) => { lateService.once('error', reject); lateService.listen(3000, '127.0.0.1', resolve); });
  lateListening = true;
  const result = await running;
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Conflit de l’ancien choix détecté/);
  assert.match(result.stderr, /tentative unique de récupération a échoué/);
  assert.deepEqual(await readFile(path.join(root, '.env')), original);
  assert.deepEqual(await backups(root), []);
  assert.equal((await starts(root)).length, 1);
  assert.equal(await httpCode(8080), 401);
  assert.ok(lateService.listening, 'the unrelated service that won the race must remain active');
});

test('server.ts defaults to 3000 with Railway PORT=8080 and does not disturb the mock terminal', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-server-default-'));
  const ttyd = await listenHttp401(8080);
  await symlink(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const env: NodeJS.ProcessEnv = {
    ...isolatedEnvironment(root),
    PORT: '8080',
    DATA_DIR: path.join(root, 'data'),
    BEDROCK_SERVER_DIR: path.join(root, 'bedrock', 'server'),
    PANEL_TOKEN: testToken,
    NODE_ENV: 'production',
    TUNNEL_PROVIDER: 'portwarp',
    PORTWARP_BIN: path.join(root, 'missing-pwrp'),
  };
  delete env.NCRAFT_PORT;
  delete env.DOTENV_KEY;
  const child = spawn(process.execPath, ['--import', 'tsx', serverSource], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); // only our disposable panel
    await exited;
    await closeServer(ttyd);
    await rm(root, { recursive: true, force: true });
  });
  assert.equal(await waitForHttp(3000, 200, 45_000), 200, `real panel should start on 3000: ${output.slice(-500)}`);
  const health = await new Promise<unknown>((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: 3000, path: '/api/health', timeout: 2_000 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('health timeout')));
    request.end();
  });
  assert.deepEqual(health, { ok: true, panelTokenConfigured: true });
  assert.equal(await httpCode(8080), 401);
  child.kill('SIGTERM');
  assert.equal(await exited, 0, 'disposable server should stop gracefully');
  assert.equal(await httpCode(8080), 401);
  assert.ok(!output.includes(testToken));
});

test('process NCRAFT_PORT, PANEL_TOKEN and DATA_DIR override .env without changing host PORT', async (t) => {
  const root = await createManageFixture();
  const shellPort = await getFreePort();
  const filePort = await getFreePort();
  const dataDir = path.join(root, 'alternate-data');
  const original = `PANEL_TOKEN=too-short\nNCRAFT_PORT=${filePort}\nDATA_DIR=./file-data\nPORT=12345\n`;
  await writeFile(path.join(root, '.env'), original);
  const env = { NCRAFT_PORT: String(shellPort), PANEL_TOKEN: testToken, DATA_DIR: dataDir, PORT: '8080' };
  t.after(async () => { await runManage(root, ['stop'], env); await rm(root, { recursive: true, force: true }); });
  const result = await runManage(root, ['start'], env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(await httpCode(shellPort), 200);
  assert.equal(await httpCode(filePort), 0);
  assert.ok((await readFile(path.join(dataDir, 'panel.pid'), 'utf8')).trim());
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), original);
  assert.deepEqual(await backups(root), []);
  assert.deepEqual(await starts(root), [`${shellPort}|8080|-`]);
  assertNoSecrets(result, testToken);
});

test('concurrent starts are serialized and cannot overwrite the managed PID', async (t) => {
  const root = await createManageFixture();
  const port = await getFreePort();
  const env = { NCRAFT_PORT: String(port), FIXTURE_MODE: 'slow-listen' };
  t.after(async () => { await runManage(root, ['stop'], env); await rm(root, { recursive: true, force: true }); });
  const first = runManage(root, ['start'], env);
  const deadline = Date.now() + 8000;
  while (!(await starts(root)).length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await starts(root)).length, 1);
  const second = await runManage(root, ['start'], env);
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /autre opération.*en cours|verrou/);
  const result = await first;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal((await starts(root)).length, 1);
  assert.equal(await httpCode(port), 200);
});

test('during recovery the old Localtonet migration is deferred without changing its runtime decision', async (t) => {
  const ttyd = await listenHttp401(8080);
  t.after(async () => closeServer(ttyd));
  for (const [setting, expected, externalProvider] of [
    ['TUNNEL_PROVIDER=localtonet\n', 'portwarp', undefined],
    ['TUNNEL_PROVIDER=localtonet\n', 'portwarp', '  '],
    ['TUNNEL_PROVIDER=localtonet\n', 'portwarp', ''],
    ['TUNNEL_PROVIDER=localtonet\nNCRAFT_TUNNEL_PROVIDER_MIGRATION=portwarp-v1\n', 'localtonet', undefined],
    ['TUNNEL_PROVIDER: localtonet\nNCRAFT_TUNNEL_PROVIDER_MIGRATION: portwarp-v1\n', 'portwarp', undefined],
    ['CUSTOM_PRIVATE_KEY="first\nTUNNEL_PROVIDER=localtonet\nlast"\n', 'portwarp', undefined],
  ]) {
    const root = await createManageFixture();
    const env = { PORT: '8080', TUNNEL_PROVIDER: externalProvider };
    try {
      const original = `PANEL_TOKEN=${testToken}\n${setting}PORT=12345\n`;
      await writeFile(path.join(root, '.env'), original);
      const result = await runManage(root, ['start'], env);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.deepEqual(await starts(root), [`3000|8080|${expected}`]);
      assert.equal(await readFile(path.join(root, '.env'), 'utf8'), `${original}NCRAFT_PORT=3000\n`);
    } finally {
      await runManage(root, ['stop'], env);
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('a managed-looking process cannot borrow another service’s matching health response', async (t) => {
  const root = await createManageFixture();
  const impostor = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, panelTokenConfigured: true }));
  });
  await new Promise<void>((resolve, reject) => { impostor.once('error', reject); impostor.listen(3000, '127.0.0.1', resolve); });
  await writeFile(path.join(root, 'build', 'server.js'), "setInterval(() => {}, 1000);\n");
  await mkdir(path.join(root, 'data'));
  const child = spawn(process.execPath, ['build/server.js'], { cwd: root, env: isolatedEnvironment(root), stdio: 'ignore' });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); // own disposable process
    await exited;
    await closeServer(impostor);
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(path.join(root, 'data', 'panel.pid'), `${child.pid}\n`);
  const result = await runManage(root, ['start'], {});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /n’est pas sain/);
  const status = await runManage(root, ['status'], {});
  assert.match(status.stdout, /identité du port ou health API non vérifiée/);
  assert.doesNotMatch(status.stdout, /health API et identité vérifiées/);
  assert.equal(await httpCode(3000), 200);
  assert.deepEqual(await backups(root), []);
});
