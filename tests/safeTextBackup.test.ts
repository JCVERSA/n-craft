import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { readSafeTextFile } from '../src/safeTextFile.ts';

test('an independent backup remains separate if replacement is interrupted or fails', async (context) => {
  if (process.platform !== 'linux') return context.skip('Linux filesystem fixture');
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-independent-backup-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'replace.mjs');
  const moduleUrl = JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src/safeTextFile.ts')).href);
  await writeFile(script, `
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    const fs = createRequire(import.meta.url)('node:fs/promises');
    const rename = fs.rename;
    fs.rename = async (source, target) => {
      if (target === process.env.INPUT_FILE) {
        await fs.writeFile(process.env.READY_FILE, 'backup durable');
        if (process.env.FIXTURE_MODE === 'fail') throw new Error('injected rename failure');
        await new Promise(() => setInterval(() => {}, 1000));
      }
      return rename(source, target);
    };
    syncBuiltinESMExports();
    const { readSafeTextFile, replaceSafeTextFile } = await import(${moduleUrl});
    try {
      const original = await readSafeTextFile(process.env.INPUT_FILE);
      await replaceSafeTextFile(process.env.INPUT_FILE, original, 'level-name=New\\n', { keepBackup: true, independentBackup: true });
      throw new Error('fixture did not intercept replacement');
    } catch (error) {
      if (process.env.FIXTURE_MODE !== 'fail' || error.message !== 'injected rename failure') throw error;
    }
  `);

  async function makeInput(label: string) {
    const directory = path.join(root, label); await mkdir(directory);
    const input = path.join(directory, 'server.properties');
    await writeFile(input, 'level-name=Old\nonline-mode=true\n', { mode: 0o640 });
    return { directory, input, ready: path.join(root, `${label}.ready`) };
  }
  function start(input: string, ready: string, mode: 'crash' | 'fail') {
    const child = spawn(process.execPath, ['--import', 'tsx', script], {
      cwd: process.cwd(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, INPUT_FILE: input, READY_FILE: ready, FIXTURE_MODE: mode },
    });
    let log = '';
    child.stdout.on('data', (chunk: Buffer) => { log += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString(); });
    return { child, log: () => log };
  }

  const crash = await makeInput('crash');
  // Check xattr preservation when the test host supplies Python and supports
  // user xattrs; the core inode/content assertions always run.
  const setAttribute = spawnSync('python3', ['-c', 'import os,sys; os.setxattr(sys.argv[1], b"user.ncraft-fixture", b"fixture-attribute")', crash.input]);
  const original = await lstat(crash.input);
  const running = start(crash.input, crash.ready, 'crash');
  try {
    const deadline = Date.now() + 8_000;
    let backupReady = false;
    while (Date.now() < deadline) {
      if (running.child.exitCode !== null) throw new Error(`Fixture exited before replacement: ${running.log()}`);
      if (await lstat(crash.ready).then(() => true, () => false)) { backupReady = true; break; }
      await delay(20);
    }
    assert.equal(backupReady, true, `backup not reached: ${running.log()}`);
    const backupName = (await readdir(crash.directory)).find((name) => /^server\.properties\.ncraft-backup-[0-9a-f]+$/.test(name));
    assert.ok(backupName);
    const backup = path.join(crash.directory, backupName);
    const backupInfo = await lstat(backup);
    assert.equal(await readFile(backup, 'utf8'), 'level-name=Old\nonline-mode=true\n');
    assert.notEqual(backupInfo.ino, original.ino);
    assert.equal(backupInfo.nlink, 1);
    assert.deepEqual([backupInfo.uid, backupInfo.gid, backupInfo.mode], [original.uid, original.gid, original.mode]);
    if (setAttribute.status === 0) {
      const verifyAttribute = spawnSync('python3', ['-c', 'import os,sys; assert os.getxattr(sys.argv[1], b"user.ncraft-fixture") == b"fixture-attribute"', backup]);
      assert.equal(verifyAttribute.status, 0, verifyAttribute.stderr.toString());
    }
    const exited = once(running.child, 'exit');
    assert.ok(running.child.pid);
    process.kill(-running.child.pid, 'SIGKILL');
    await exited;
    const live = await readSafeTextFile(crash.input);
    assert.equal(live.info.ino, original.ino);
    assert.equal(live.info.nlink, 1);
    assert.equal(live.text, 'level-name=Old\nonline-mode=true\n');
  } finally {
    if (running.child.exitCode === null && running.child.signalCode === null && running.child.pid) {
      process.kill(-running.child.pid, 'SIGKILL');
      await once(running.child, 'exit').catch(() => undefined);
    }
  }

  const failure = await makeInput('failure');
  const failing = start(failure.input, failure.ready, 'fail');
  const [code, signal] = await once(failing.child, 'exit');
  assert.deepEqual([code, signal], [0, null], failing.log());
  assert.equal((await readSafeTextFile(failure.input)).text, 'level-name=Old\nonline-mode=true\n');
  assert.equal((await lstat(failure.input)).nlink, 1);
  assert.deepEqual(await readdir(failure.directory), ['server.properties'], 'failed replacement cleans its temporary and backup entries');
});
