import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const secret = 'fixture-secret-never-print-01234567890123456789';
interface Fixture { base: string; app: string; home: string; bin: string; outside: string; env: NodeJS.ProcessEnv }
async function fixture(): Promise<Fixture> {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ncraft-uninstall-test-'));
  const app = path.join(base, 'app');
  const home = path.join(base, 'home');
  const bin = path.join(home, '.local/bin');
  const outside = path.join(base, 'outside');
  await Promise.all([mkdir(path.join(app, 'scripts'), { recursive: true }), mkdir(path.join(app, 'src'), { recursive: true }), mkdir(bin, { recursive: true }), mkdir(outside)]);
  await copyFile(path.join(project, 'manage.sh'), path.join(app, 'manage.sh'));
  await copyFile(path.join(project, 'src/envFile.mjs'), path.join(app, 'src/envFile.mjs'));
  for (const file of ['uninstall.mjs', 'uninstall-processes.mjs', 'install-manifest.mjs', 'install-portwarp.sh']) {
    await copyFile(path.join(project, 'scripts', file), path.join(app, 'scripts', file));
  }
  await writeFile(path.join(app, 'package.json'), '{"name":"nebula-craft"}\n');
  // Restrict the fixture's mocked /proc listing to processes it actually
  // spawned. Same-UID processes on CI may still hide cwd/exe or descriptors;
  // production must fail closed for those, but they are not test fixtures.
  // Children inherit the unique marker, including panels and orphan fixtures.
  const procMock = path.join(base, 'isolated-proc.cjs');
  await writeFile(procMock, `const fs = require('node:fs');
    const list = fs.readdirSync, readFile = fs.readFileSync, readlink = fs.readlinkSync;
    fs.readdirSync = function(p, ...args) {
      const entries = list.call(this, p, ...args);
      if (String(p) !== '/proc') return entries;
      const marker = 'NCRAFT_UNINSTALL_TEST_FIXTURE=' + process.env.NCRAFT_UNINSTALL_TEST_FIXTURE;
      return entries.filter((name) => {
        if (!/^[0-9]+$/.test(String(name))) return true;
        try { return readFile('/proc/' + name + '/environ', 'utf8').split(String.fromCharCode(0)).includes(marker); }
        catch { return false; }
      });
    };
    fs.readlinkSync = function(p, ...args) {
      if (process.env.FIXTURE_HIDDEN_PID && String(p) === '/proc/' + process.env.FIXTURE_HIDDEN_PID + '/cwd') {
        const e = new Error('fixture denied'); e.code = 'EACCES'; throw e;
      }
      return readlink.call(this, p, ...args);
    };
    require('node:module').syncBuiltinESMExports();\n`);
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, LANG: 'C.UTF-8', NODE_OPTIONS: `--require=${procMock}`, NCRAFT_UNINSTALL_TEST_FIXTURE: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  assert.equal(spawnSync('/usr/bin/git', ['init', '-q', app], { env }).status, 0);
  assert.equal(spawnSync('/usr/bin/git', ['-C', app, 'config', 'remote.origin.url', 'https://github.com/JCVERSA/n-craft.git'], { env }).status, 0);
  return { base, app, home, bin, outside, env };
}
function run(f: Fixture, args: string[], input = '', extra: NodeJS.ProcessEnv = {}) {
  const env = { ...f.env, ...extra, NODE_OPTIONS: [f.env.NODE_OPTIONS, extra.NODE_OPTIONS].filter(Boolean).join(' ') };
  const result = spawnSync('bash', [path.join(f.app, 'manage.sh'), ...args], { cwd: f.base, env, input, encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.ok(!`${result.stdout}${result.stderr}`.includes(secret), 'must not print fixture secret');
  return result;
}
function manifest(f: Fixture, args: string[]) {
  return spawnSync(process.execPath, [path.join(f.app, 'scripts/install-manifest.mjs'), ...args], { cwd: f.base, env: f.env, encoding: 'utf8', timeout: 10_000 });
}
async function makeLauncher(f: Fixture) {
  const file = path.join(f.bin, 'ncraft');
  await symlink(path.join(f.app, 'manage.sh'), file);
  return file;
}
async function recorded(f: Fixture, name: 'pwrp' | 'playit' | 'playitd', data: string | Buffer) {
  const file = path.join(f.bin, name);
  await writeFile(file, data, { mode: 0o755 });
  await chmod(file, 0o755);
  const info = await stat(file);
  const digest = createHash('sha256').update(await readFile(file)).digest('hex');
  const result = manifest(f, ['binary', name, file, `${info.dev}:${info.ino}`, digest]);
  assert.equal(result.status, 0, result.stderr);
  return file;
}
async function exists(file: string) {
  try { await lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function saved(f: Fixture) {
  const entries = (await readdir(f.base)).filter((item) => item.startsWith('app-ncraft-backup-'));
  assert.equal(entries.length, 1);
  return path.join(f.base, entries[0]);
}
async function snapshot(dir: string): Promise<string[]> {
  const result: string[] = [];
  async function walk(rel: string) {
    const file = path.join(dir, rel);
    const info = await lstat(file);
    const data = `${rel}:${info.mode}:${info.uid}:${info.gid}:${info.ino}:${info.size}:${info.mtimeMs}`;
    if (info.isSymbolicLink()) result.push(`${data}:link:${await readlink(file)}`);
    else if (info.isDirectory()) { result.push(`${data}:dir`); for (const name of (await readdir(file)).sort()) await walk(path.join(rel, name)); }
    else if (info.isFile()) result.push(`${data}:file:${createHash('sha256').update(await readFile(file)).digest('hex')}`);
  }
  await walk('.');
  return result;
}
async function waitExit(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); child.removeListener('exit', done); resolve(); };
    const timer = setTimeout(done, 2000); timer.unref(); child.once('exit', done);
  });
}
async function terminate(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM'); await waitExit(child);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await waitExit(child); }
}
async function startCopiedProcess(executable: string, cwd: string, env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  // The copied Bash binary stays alive in its read builtin with stdin open.
  // Unlike some multi-call /bin/sleep binaries, Bash supports arbitrary names.
  const child = spawn(executable, ['-c', 'read -r'], { cwd, env, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  try {
    await once(child, 'spawn');
    await delay(100);
    assert.equal(child.exitCode, null, `process fixture exited early: ${stderr}`);
    assert.equal(child.signalCode, null, `process fixture was killed early: ${stderr}`);
    assert.ok(child.pid, 'process fixture has a PID');
    assert.equal(await readlink(`/proc/${child.pid}/exe`), await realpath(executable));
    return child;
  } catch (error) {
    await terminate(child);
    throw error;
  }
}
async function ready(child: ChildProcess) {
  assert.ok(child.stdout);
  return Promise.race([
    once(child.stdout, 'data').then(([data]) => String(data).trim()),
    once(child, 'exit').then(() => { throw new Error('fixture exited before readiness'); }),
    delay(8000, undefined, { ref: false }).then(() => { throw new Error('fixture readiness timeout'); }),
  ]);
}
async function panel(f: Fixture, leavesChild = false) {
  await mkdir(path.join(f.app, 'build'));
  const marker = `ncraft-fixture-${path.basename(f.base)}`;
  const childCode = "process.on('SIGTERM',()=>process.exit(0)); process.stdout.write('ready\\n'); setInterval(()=>{},1000)";
  const code = `const {spawn}=require('node:child_process'); const fs=require('node:fs');
    const c=spawn(process.execPath,['-e',${JSON.stringify(childCode)},${JSON.stringify(marker)}],{stdio:['ignore','pipe','ignore']});
    c.stdout.once('data',()=>console.log(c.pid));
    process.on('SIGTERM',()=>{${leavesChild ? 'process.exit(0);' : "c.once('exit',()=>{fs.writeFileSync('stopped','yes');process.exit(0)});c.kill('SIGTERM');"}});
    setInterval(()=>{},1000);`;
  await writeFile(path.join(f.app, 'build/server.js'), code);
  const child = spawn(process.execPath, ['build/server.js'], { cwd: f.app, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
  return { child, nested: Number(await ready(child)), marker };
}
async function terminateNested(pid: number, marker: string) {
  if (!pid) return;
  try { if ((await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes(marker)) process.kill(pid, 'SIGTERM'); }
  catch (error) { if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
}

test('uninstall help, typo, unknown option and dry-run never modify or signal', async () => {
  const f = await fixture();
  let instance: Awaited<ReturnType<typeof panel>> | undefined;
  try {
    await makeLauncher(f);
    await writeFile(path.join(f.app, '.env'), `PANEL_TOKEN=${secret}\n`, { mode: 0o600 });
    await recorded(f, 'pwrp', '#!/bin/sh\nexit 0\n');
    instance = await panel(f);
    const before = await snapshot(f.base);
    assert.match(run(f, ['help']).stdout, /uninstall/);
    assert.match(run(f, ['uninstall', '--help']).stdout, /--purge/);
    assert.match(run(f, ['unistall']).stderr, /ncraft uninstall/);
    assert.notEqual(run(f, ['uninstall', '--bad']).status, 0);
    const result = run(f, ['uninstall', '--dry-run', '--purge', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PURGE IRRÉVERSIBLE/);
    assert.match(result.stdout, /panneaux|Panneaux/);
    assert.deepEqual(await snapshot(f.base), before);
    assert.doesNotThrow(() => process.kill(instance!.nested, 0));
  } finally { if (instance) { await terminate(instance.child); await terminateNested(instance.nested, instance.marker); } await rm(f.base, { recursive: true, force: true }); }
});

test('confirmation rejects EOF, decline and wrong purge phrase without modifications', async () => {
  const f = await fixture();
  try {
    await makeLauncher(f);
    const before = await snapshot(f.base);
    assert.notEqual(run(f, ['uninstall']).status, 0);
    assert.notEqual(run(f, ['uninstall'], 'non\n').status, 0);
    assert.notEqual(run(f, ['uninstall', '--purge'], 'yes\n').status, 0);
    assert.deepEqual(await snapshot(f.base), before);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('normal uninstall preserves the entire clone, metadata, unknown files, symlinks and external data', async () => {
  const f = await fixture();
  try {
    const launcher = await makeLauncher(f);
    const owned = await recorded(f, 'pwrp', '#!/bin/sh\nexit 0\n');
    await mkdir(path.join(f.app, 'data/snapshots'), { recursive: true });
    await mkdir(path.join(f.app, 'bedrock/server/worlds'), { recursive: true });
    await mkdir(path.join(f.app, 'custom'));
    await writeFile(path.join(f.app, '.env'), `PANEL_TOKEN=${secret}\nPORT=8080\nNCRAFT_PORT=4781\nDATA_DIR=../outside\n`, { mode: 0o600 });
    await link(path.join(f.app, '.env'), path.join(f.app, '.env.copy'));
    await writeFile(path.join(f.app, 'data/snapshots/world.mcworld'), 'snapshot');
    await writeFile(path.join(f.app, 'bedrock/server/worlds/level.dat'), 'world');
    await writeFile(path.join(f.app, 'custom/user.txt'), 'unknown file');
    await writeFile(path.join(f.outside, 'keep'), 'external');
    await writeFile(path.join(f.home, '.profile'), 'custom profile\n');
    await symlink('../outside', path.join(f.app, 'external-link'));
    const before = await lstat(path.join(f.app, '.env'));
    const result = run(f, ['uninstall'], 'oui\n');
    assert.equal(result.status, 0, result.stderr);
    const backup = await saved(f);
    assert.match(result.stdout, new RegExp(path.basename(backup)));
    assert.equal(await exists(f.app), false);
    assert.equal(await exists(launcher), false);
    assert.equal(await exists(owned), false);
    const after = await lstat(path.join(backup, '.env'));
    assert.deepEqual([after.ino, after.uid, after.gid, after.mode, after.nlink], [before.ino, before.uid, before.gid, before.mode, before.nlink]);
    assert.match(await readFile(path.join(backup, '.env'), 'utf8'), /PORT=8080\nNCRAFT_PORT=4781/);
    assert.equal(await readFile(path.join(backup, 'data/snapshots/world.mcworld'), 'utf8'), 'snapshot');
    assert.equal(await readFile(path.join(backup, 'bedrock/server/worlds/level.dat'), 'utf8'), 'world');
    assert.equal(await readFile(path.join(backup, 'custom/user.txt'), 'utf8'), 'unknown file');
    assert.equal(await readlink(path.join(backup, 'external-link')), '../outside');
    assert.equal(await readFile(path.join(f.outside, 'keep'), 'utf8'), 'external');
    assert.equal(await readFile(path.join(f.home, '.profile'), 'utf8'), 'custom profile\n');
    assert.equal(await exists(path.join(backup, '.ncraft-uninstall.lock')), false);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('purge confirms explicitly, never follows links or removes external paths or legacy binaries', async () => {
  const f = await fixture();
  try {
    await makeLauncher(f);
    await writeFile(path.join(f.outside, 'secret'), 'external secret');
    await writeFile(path.join(f.bin, 'playitd'), 'unowned');
    await symlink('../outside/secret', path.join(f.app, '.env'));
    await symlink('../outside', path.join(f.app, 'data'));
    // With an untrusted .env symlink, inherited paths explicitly identify the
    // same external runtime rather than guessing what that file contains.
    const result = run(f, ['uninstall', '--purge'], 'PURGE\n', { DATA_DIR: f.outside, BEDROCK_SERVER_DIR: f.outside });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PURGE IRRÉVERSIBLE/);
    assert.equal(await exists(f.app), false);
    assert.equal(await readFile(path.join(f.outside, 'secret'), 'utf8'), 'external secret');
    assert.equal(await readFile(path.join(f.bin, 'playitd'), 'utf8'), 'unowned');
    assert.equal((await readdir(f.base)).filter((name) => name.startsWith('app-ncraft-backup-')).length, 0);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('only recorded unchanged unused binaries are removed; modified, shared and symlinked files survive', async () => {
  const f = await fixture();
  try {
    const changed = await recorded(f, 'pwrp', 'original');
    const swapped = await recorded(f, 'playit', 'original');
    const removed = await recorded(f, 'playitd', 'owned');
    await writeFile(changed, 'modified');
    await rm(swapped);
    await writeFile(path.join(f.outside, 'target'), 'unrelated');
    await symlink(path.join(f.outside, 'target'), swapped);
    const result = run(f, ['uninstall', '--purge', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(changed, 'utf8'), 'modified');
    assert.equal(await readlink(swapped), path.join(f.outside, 'target'));
    assert.equal(await readFile(path.join(f.outside, 'target'), 'utf8'), 'unrelated');
    assert.equal(await exists(removed), false);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('hardlinked and insecure-manifest binaries cannot be claimed or deleted', async () => {
  const f = await fixture();
  try {
    const owned = await recorded(f, 'pwrp', 'data');
    const shared = path.join(f.bin, 'playit');
    await writeFile(shared, 'shared');
    await link(shared, path.join(f.outside, 'hardlink'));
    const info = await stat(shared);
    const hash = createHash('sha256').update(await readFile(shared)).digest('hex');
    assert.notEqual(manifest(f, ['binary', 'playit', shared, `${info.dev}:${info.ino}`, hash]).status, 0);
    await chmod(path.join(f.app, '.ncraft-install.json'), 0o666);
    const result = run(f, ['uninstall', '--purge', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(owned, 'utf8'), 'data');
    assert.equal(await readFile(shared, 'utf8'), 'shared');
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('active recorded optional binary is retained without stopping an unrelated process', async () => {
  const f = await fixture();
  let unrelated: ChildProcess | undefined;
  try {
    const binary = await recorded(f, 'pwrp', await readFile('/bin/bash'));
    unrelated = await startCopiedProcess(binary, f.outside, f.env);
    const result = run(f, ['uninstall', '--purge', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(`${result.stdout}${result.stderr}`, /potentiellement utilisé/);
    assert.equal(await exists(binary), true);
    assert.doesNotThrow(() => process.kill(unrelated!.pid!, 0));
  } finally { if (unrelated) await terminate(unrelated); await rm(f.base, { recursive: true, force: true }); }
});

test('verified panel is stopped gracefully before saving data', async () => {
  const f = await fixture();
  let instance: Awaited<ReturnType<typeof panel>> | undefined;
  try {
    await makeLauncher(f);
    instance = await panel(f);
    const result = run(f, ['uninstall', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /panneau vérifié PID/);
    assert.equal(await readFile(path.join(await saved(f), 'stopped'), 'utf8'), 'yes');
    await waitExit(instance.child);
  } finally { if (instance) { await terminate(instance.child); await terminateNested(instance.nested, instance.marker); } await rm(f.base, { recursive: true, force: true }); }
});

test('surviving child aborts removal, leaves a retryable installation and is never forcibly killed', async () => {
  const f = await fixture();
  let instance: Awaited<ReturnType<typeof panel>> | undefined;
  try {
    await makeLauncher(f);
    instance = await panel(f, true);
    const clock = path.join(f.outside, 'clock.cjs');
    await writeFile(clock, 'const now=Date.now;let n=0;Date.now=()=>now()+(++n*36000);\n');
    const failed = run(f, ['uninstall', '--yes'], '', { NODE_OPTIONS: `--require=${clock}` });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Arrêt incomplet/);
    assert.equal(await exists(f.app), true);
    assert.equal(await exists(path.join(f.app, '.ncraft-uninstall.lock')), false);
    assert.doesNotThrow(() => process.kill(instance!.nested, 0));
    await waitExit(instance.child);
    await terminateNested(instance.nested, instance.marker);
    await delay(150);
    const retry = run(f, ['uninstall', '--yes']);
    assert.equal(retry.status, 0, retry.stderr);
  } finally { if (instance) { await terminate(instance.child); await terminateNested(instance.nested, instance.marker); } await rm(f.base, { recursive: true, force: true }); }
});

test('a process using this clone and an external Bedrock orphan block deletion without a signal', async () => {
  const f = await fixture();
  let process1: ChildProcess | undefined;
  let process2: ChildProcess | undefined;
  try {
    await makeLauncher(f);
    const server = path.join(f.outside, 'server'); await mkdir(server);
    const binary = path.join(server, 'bedrock_server'); await copyFile('/bin/bash', binary); await chmod(binary, 0o755);
    await writeFile(path.join(f.app, '.env'), `PANEL_TOKEN=${secret}\nBEDROCK_SERVER_DIR=${server}\n`);
    process1 = spawn('/bin/sleep', ['300'], { cwd: f.app, env: f.env, stdio: 'ignore' });
    await once(process1, 'spawn');
    process2 = await startCopiedProcess(binary, server, f.env);
    assert.equal(process1.exitCode, null, 'in-clone process exited before the check');
    const result = run(f, ['uninstall', '--purge', '--yes']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /processus non gérés/);
    assert.equal(await exists(f.app), true);
    assert.doesNotThrow(() => process.kill(process1!.pid!, 0));
    assert.doesNotThrow(() => process.kill(process2!.pid!, 0));
    await terminate(process1); await terminate(process2);
    assert.equal(run(f, ['uninstall', '--purge', '--yes']).status, 0);
    assert.equal(await exists(binary), true);
  } finally { if (process1) await terminate(process1); if (process2) await terminate(process2); await rm(f.base, { recursive: true, force: true }); }
});

test('backup failures are reported with clone, launcher, secret, and lock safe for retry', async () => {
  const f = await fixture();
  try {
    const launcher = await makeLauncher(f);
    await writeFile(path.join(f.app, '.env'), `PANEL_TOKEN=${secret}\n`);
    const fault = path.join(f.outside, 'fault.cjs');
    await writeFile(fault, `const fs=require('node:fs'); const sync=require('node:module').syncBuiltinESMExports; const old=fs.promises.rename; fs.promises.rename=async(...a)=>{if(String(a[1]).includes('-ncraft-backup-')){const e=new Error('fixture');e.code='EIO';throw e}return old(...a)};sync();\n`);
    const result = run(f, ['uninstall', '--yes'], '', { NODE_OPTIONS: `--require=${fault}` });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Sauvegarde atomique impossible/);
    assert.equal(await exists(f.app), true);
    assert.equal(await exists(launcher), true);
    assert.equal(await exists(path.join(f.app, '.ncraft-uninstall.lock')), false);
    assert.equal(run(f, ['uninstall', '--yes']).status, 0);
    assert.equal(await readFile(path.join(await saved(f), '.env'), 'utf8'), `PANEL_TOKEN=${secret}\n`);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('invalid origin, lifecycle lock, unsafe directory and repeated attempts fail safely', async () => {
  const f = await fixture();
  try {
    await mkdir(path.join(f.app, 'data/.panel-lifecycle.lock'), { recursive: true });
    assert.notEqual(run(f, ['uninstall', '--yes']).status, 0);
    assert.equal(await exists(path.join(f.app, 'data/.panel-lifecycle.lock')), true);
    await rm(path.join(f.app, 'data/.panel-lifecycle.lock'), { recursive: true });
    assert.equal(spawnSync('/usr/bin/git', ['-C', f.app, 'config', '--add', 'remote.origin.url', 'https://example.invalid/other.git'], { env: f.env }).status, 0);
    assert.notEqual(run(f, ['uninstall', '--purge', '--yes']).status, 0);
    assert.equal(spawnSync('/usr/bin/git', ['-C', f.app, 'config', '--unset-all', 'remote.origin.url', 'https://example.invalid/other.git'], { env: f.env }).status, 0);
    await chmod(f.base, 0o777);
    assert.notEqual(run(f, ['uninstall', '--purge', '--yes']).status, 0);
    await chmod(f.base, 0o700);
    assert.equal(run(f, ['uninstall', '--purge', '--yes']).status, 0);
    assert.notEqual(run(f, ['uninstall', '--purge', '--yes']).status, 0);
    assert.equal(await exists(f.outside), true);
  } finally { await chmod(f.base, 0o700).catch(() => undefined); await rm(f.base, { recursive: true, force: true }); }
});

test('private malformed manifest errors never expose file contents', async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.app, 'package.json'), `{"name":"nebula-craft","private":"${secret}" INVALID}`);
    const result = manifest(f, ['init']);
    assert.notEqual(result.status, 0);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(secret));
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('fixture isolation excludes partially hidden same-user processes outside the fixture', async () => {
  const f = await fixture();
  let foreign: ChildProcess | undefined;
  try {
    // Deliberately omit the fixture marker. This models a same-UID runner
    // process which happens to have an unreadable cwd or executable.
    foreign = spawn('/bin/sleep', ['300'], {
      cwd: f.outside,
      env: { HOME: f.home, PATH: f.env.PATH, LANG: 'C.UTF-8' },
      stdio: 'ignore',
    });
    await once(foreign, 'spawn');
    await delay(100);
    const result = run(f, ['uninstall', '--dry-run'], '', { FIXTURE_HIDDEN_PID: String(foreign.pid) });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotThrow(() => process.kill(foreign!.pid!, 0));
    assert.equal(await exists(f.app), true);
  } finally { if (foreign) await terminate(foreign); await rm(f.base, { recursive: true, force: true }); }
});

test('partially hidden processes block uninstall instead of being assumed unrelated', async () => {
  const f = await fixture();
  let unrelated: ChildProcess | undefined;
  try {
    await makeLauncher(f);
    unrelated = spawn('/bin/sleep', ['30'], { cwd: f.outside, env: f.env, stdio: 'ignore' });
    await delay(100);
    const before = await snapshot(f.base);
    const result = run(f, ['uninstall', '--purge', '--yes'], '', { FIXTURE_HIDDEN_PID: String(unrelated.pid) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /processus non vérifiables/);
    assert.deepEqual(await snapshot(f.base), before);
    assert.doesNotThrow(() => process.kill(unrelated!.pid!, 0));
  } finally { if (unrelated) await terminate(unrelated); await rm(f.base, { recursive: true, force: true }); }
});

test('unknown runtime paths or live operation markers block uninstall, and uninstall marker blocks writers', async () => {
  const f = await fixture();
  try {
    await symlink(path.join(f.outside, 'unknown-env'), path.join(f.app, '.env'));
    await writeFile(path.join(f.outside, 'unknown-env'), `DATA_DIR=somewhere\nPANEL_TOKEN=${secret}\n`);
    const unknown = run(f, ['uninstall', '--yes']);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /chemins ou verrou lifecycle non vérifiable/);
    await rm(path.join(f.app, '.env'));
    for (const name of ['.ncraft-installer.lock', '.ncraft-portwarp-install.lock', '.ncraft-manager.lock', '.ncraft-manifest.lock']) {
      await mkdir(path.join(f.app, name));
      const blocked = run(f, ['uninstall', '--yes']);
      assert.notEqual(blocked.status, 0, name);
      assert.ok(blocked.stderr.includes(name));
      await rm(path.join(f.app, name), { recursive: true });
    }
    await mkdir(path.join(f.app, '.ncraft-uninstall.lock'));
    assert.notEqual(run(f, ['env', 'list']).status, 0);
    const portwarp = spawnSync('bash', [path.join(f.app, 'scripts/install-portwarp.sh')], { cwd: f.base, env: f.env, encoding: 'utf8' });
    assert.notEqual(portwarp.status, 0);
    assert.match(portwarp.stderr, /Désinstallation en cours/);
    const installer = spawnSync('sh', [path.join(project, 'scripts/install.sh'), '--dir', f.app], { cwd: f.base, env: f.env, encoding: 'utf8' });
    assert.notEqual(installer.status, 0);
    assert.match(installer.stderr, /Désinstallation en cours/);
    assert.equal(await exists(path.join(f.app, '.ncraft-manager.lock')), false);
    await rm(path.join(f.app, '.ncraft-uninstall.lock'), { recursive: true });
    assert.equal(run(f, ['uninstall', '--yes']).status, 0);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('an unrelated ttyd-like process outside the clone is never stopped', async () => {
  const f = await fixture();
  let ttyd: ChildProcess | undefined;
  try {
    const executable = path.join(f.outside, 'ttyd');
    await copyFile('/bin/bash', executable); await chmod(executable, 0o755);
    ttyd = await startCopiedProcess(executable, f.outside, f.env);
    const result = run(f, ['uninstall', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotThrow(() => process.kill(ttyd!.pid!, 0));
  } finally { if (ttyd) await terminate(ttyd); await rm(f.base, { recursive: true, force: true }); }
});
