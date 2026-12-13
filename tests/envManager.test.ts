import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperSource = path.join(projectRoot, 'scripts', 'env-manager.mjs');
// The helper is split into focused modules; a fixture must ship them all.
const helperModules = ['env-manager.mjs', 'env-schema.mjs', 'env-doc.mjs', 'env-format.mjs', 'env-service.mjs', 'env-wizard.mjs'];
const exampleSource = path.join(projectRoot, '.env.example');

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-env-test-'));
  await mkdir(path.join(root, 'scripts'));
  for (const module of helperModules) {
    await copyFile(path.join(projectRoot, 'scripts', module), path.join(root, 'scripts', module));
  }
  await copyFile(exampleSource, path.join(root, '.env.example'));
  return root;
}

function invoke(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

test('env init generates a private token and preserves an existing .env', async (t) => {
  const root = await createFixture();
  t.after(async () => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');

  let result = invoke(root, 'init');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\.env créé/);
  let content = await readFile(envPath, 'utf8');
  const generatedToken = content.match(/^PANEL_TOKEN=(.+)$/m)?.[1];
  assert.ok(generatedToken);
  assert.equal(generatedToken.length, 64);
  assert.doesNotMatch(result.stdout, new RegExp(generatedToken));
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);

  content = `# local operator settings\nPORT=32123\nPANEL_TOKEN=${generatedToken}\nCUSTOM_FLAG=kept\n`;
  await writeFile(envPath, content, { mode: 0o600 });
  await chmod(envPath, 0o600);
  const inodeBeforeInit = (await stat(envPath)).ino;
  result = invoke(root, 'init');
  assert.equal(result.status, 0, result.stderr);
  assert.equal((await stat(envPath)).ino, inodeBeforeInit, 'a valid existing .env must not be rewritten');
  const preserved = await readFile(envPath, 'utf8');
  assert.match(preserved, /^# local operator settings$/m);
  assert.match(preserved, /^PORT=32123$/m);
  assert.match(preserved, new RegExp(`^PANEL_TOKEN=${generatedToken}$`, 'm'));
  assert.match(preserved, /^CUSTOM_FLAG=kept$/m);

  const emptyRoot = await createFixture();
  t.after(async () => rm(emptyRoot, { recursive: true, force: true }));
  await writeFile(path.join(emptyRoot, '.env'), '', { mode: 0o600 });
  result = invoke(emptyRoot, 'init');
  assert.equal(result.status, 0, result.stderr);
  const initializedEmpty = await readFile(path.join(emptyRoot, '.env'), 'utf8');
  assert.match(initializedEmpty, /^PANEL_TOKEN=[0-9a-f]{64}$/m);
  assert.doesNotMatch(initializedEmpty, /Generated automatically/);
});

test('env set/unset preserves unrelated values and masks secrets by default', async (t) => {
  const root = await createFixture();
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), '# keep this comment\nPANEL_TOKEN=0123456789abcdef0123456789abcdef\nPLAYIT_SECRET_KEY=0123456789abcdef0123456789abcdef\n', { mode: 0o600 });

  let result = invoke(root, 'set', 'PORT', '32123');
  assert.equal(result.status, 0, result.stderr);
  result = invoke(root, 'set', 'PANEL_ORIGIN', 'https://panel.example.test');
  assert.equal(result.status, 0, result.stderr);
  let content = await readFile(path.join(root, '.env'), 'utf8');
  assert.match(content, /^# keep this comment$/m);
  assert.match(content, /^PORT=32123$/m);
  assert.match(content, /^PANEL_ORIGIN=https:\/\/panel\.example\.test$/m);
  assert.match(content, /^PLAYIT_SECRET_KEY=0123456789abcdef0123456789abcdef$/m);
  assert.equal((await stat(path.join(root, '.env'))).mode & 0o777, 0o600);

  result = invoke(root, 'get', 'PANEL_TOKEN');
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /0123456789abcdef0123456789abcdef/);
  assert.match(result.stdout, /…/);
  result = invoke(root, 'list');
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /0123456789abcdef0123456789abcdef/);

  for (const [key, secret] of [
    ['LOCALTONET_AUTH_TOKEN', 'localtonet-auth-token-private'],
    ['LOCALTONET_API_KEY', 'localtonet-api-key-private'],
  ]) {
    result = spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), 'set-stdin', key], {
      cwd: root,
      input: secret,
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, new RegExp(secret));
  }
  result = invoke(root, 'list');
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /localtonet-auth-token-private|localtonet-api-key-private/);
  assert.match(result.stdout, /LOCALTONET_AUTH_TOKEN=loc…te/);
  assert.match(result.stdout, /LOCALTONET_API_KEY=loc…te/);

  result = invoke(root, 'set', 'PLAYIT_SECRET_KEY', 'must-not-be-stored');
  assert.notEqual(result.status, 0);
  result = invoke(root, 'set', 'GEMINI_API_KEY', 'fake-gemini-key-must-not-be-stored');
  assert.notEqual(result.status, 0);
  result = invoke(root, 'set', 'NVIDIA_NIM_API_KEY', 'fake-nvidia-key-must-not-be-stored');
  assert.notEqual(result.status, 0);
  content = await readFile(path.join(root, '.env'), 'utf8');
  assert.doesNotMatch(content, /must-not-be-stored/);

  for (const [key, secret] of [
    ['GEMINI_API_KEY', 'fake-gemini-api-key-private'],
    ['NVIDIA_NIM_API_KEY', 'fake-nvidia-nim-api-key-private'],
  ]) {
    result = spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), 'set-stdin', key], {
      cwd: root,
      input: secret,
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, new RegExp(secret));
  }
  result = invoke(root, 'list');
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /fake-gemini-api-key-private|fake-nvidia-nim-api-key-private/);

  result = spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), 'set-stdin', 'PANEL_TOKEN'], {
    cwd: root,
    input: 'fedcba9876543210fedcba9876543210',
    encoding: 'utf8',
    timeout: 5_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /^PANEL_TOKEN=fedcba9876543210fedcba9876543210$/m);

  result = invoke(root, 'unset', 'PLAYIT_SECRET_KEY');
  assert.equal(result.status, 0, result.stderr);
  content = await readFile(path.join(root, '.env'), 'utf8');
  assert.doesNotMatch(content, /^PLAYIT_SECRET_KEY=/m);
  assert.match(content, /^PORT=32123$/m);
});

test('removed model settings remain untouched as inert custom values during unrelated env edits', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  const oldLines = 'PIXEL_STUDIO_NIM_MODEL=old/model\nPIXEL_STUDIO_GEMINI_MODEL=old-gemini\n';
  await writeFile(envPath, `PANEL_TOKEN=0123456789abcdef0123456789abcdef\n${oldLines}`, { mode: 0o600 });
  const result = invoke(root, 'set', 'CHATBOT_GEMINI_MODEL', 'gemini-test');
  assert.equal(result.status, 0, result.stderr);
  assert.ok((await readFile(envPath, 'utf8')).includes(oldLines));
});

test('migrates the old Localtonet default once and preserves later explicit choices', async (t) => {
  const root = await createFixture();
  t.after(async () => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  const token = '0123456789abcdef0123456789abcdef';
  await writeFile(envPath, `# keep settings\nPANEL_TOKEN=${token}\nTUNNEL_PROVIDER=localtonet\nLOCALTONET_AUTH_TOKEN=private-localtonet-secret\n`, { mode: 0o600 });

  let result = invoke(root, 'migrate-tunnel-provider-default');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'portwarp');
  let content = await readFile(envPath, 'utf8');
  assert.match(content, /^TUNNEL_PROVIDER=portwarp$/m);
  assert.match(content, /^NCRAFT_TUNNEL_PROVIDER_MIGRATION=portwarp-v1$/m);
  assert.match(content, new RegExp(`^PANEL_TOKEN=${token}$`, 'm'));
  assert.match(content, /^LOCALTONET_AUTH_TOKEN=private-localtonet-secret$/m);
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);

  result = invoke(root, 'set', 'TUNNEL_PROVIDER', 'localtonet');
  assert.equal(result.status, 0, result.stderr);
  result = invoke(root, 'migrate-tunnel-provider-default');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'localtonet', 'an explicit fallback choice after migration must remain active');
  content = await readFile(envPath, 'utf8');
  assert.match(content, /^TUNNEL_PROVIDER=localtonet$/m);
});

test('env refuses to rewrite an existing .env symlink', async (t) => {
  const root = await createFixture();
  t.after(async () => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'settings', 'panel.env');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, 'PANEL_TOKEN=0123456789abcdef0123456789abcdef\n', { mode: 0o600 });
  await symlink(target, path.join(root, '.env'));

  const result = invoke(root, 'set', 'PORT', '32124');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /lien symbolique/);
  assert.equal((await lstat(path.join(root, '.env'))).isSymbolicLink(), true);
  const targetContent = await readFile(target, 'utf8');
  assert.equal(targetContent, 'PANEL_TOKEN=0123456789abcdef0123456789abcdef\n');
});
