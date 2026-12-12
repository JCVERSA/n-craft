import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RuntimeSettingsManager } from '../src/runtimeSettings.ts';
import { readSafeTextFile, replaceSafeTextFile } from '../src/safeTextFile.ts';
import type { ScheduledRestartSnapshot } from '../src/types/backend.ts';

const secret = 'PRIVATE-fixture-token-01234567890123456789';
const scheduler: ScheduledRestartSnapshot = {
  enabled: true, time: '04:00', timeZone: 'Africa/Douala', warningMinutes: 5,
  nextRestartAt: null, phase: 'idle', countdownSeconds: null, error: null,
};
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-settings-test-'));
  const data = path.join(directory, 'data'); await mkdir(data);
  const file = path.join(directory, '.env');
  const original = `# user comment\r\nPANEL_TOKEN="${secret}"\r\nPORT=8999\r\nNCRAFT_PORT=4781\r\nCUSTOM="hello\\nworld"\r\nexport TUNNEL_PROVIDER = "portwarp"  # tunnel choice\r\nBDS_RESTART_ENABLED=true\r\nBDS_RESTART_TIME='04:00' # local\r\nBDS_RESTART_TIMEZONE=Africa/Douala\r\nBDS_RESTART_WARNING_MINUTES=5\r\n`;
  await writeFile(file, original, { mode: 0o640 });
  return { directory, data, file, original, sidecar: path.join(data, '.ncraft-runtime-settings.json'), manager: new RuntimeSettingsManager(directory, new Set(), data) };
}

test('staged settings never write .env, preserve secrets and metadata, and apply only after startup', async () => {
  const f = await fixture();
  try {
    const before = await lstat(f.file);
    assert.equal(await f.manager.update({ provider: 'localtonet', restartTime: '05:30', restartWarningMinutes: 8 }), true);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    const after = await lstat(f.file);
    assert.deepEqual([after.ino, after.uid, after.gid, after.mode, after.mtimeMs, after.ctimeMs], [before.ino, before.uid, before.gid, before.mode, before.mtimeMs, before.ctimeMs]);
    assert.deepEqual(await readdir(f.directory), ['.env', 'data']);
    const sidecar = await readFile(f.sidecar, 'utf8');
    assert.ok(!sidecar.includes(secret)); assert.equal((await lstat(f.sidecar)).mode & 0o777, 0o600);
    const status = await f.manager.getSnapshot('portwarp', scheduler);
    assert.equal(status.active.provider, 'portwarp'); assert.equal(status.active.restartTime, '04:00');
    assert.equal(status.stored?.provider, 'localtonet'); assert.equal(status.stored?.restartTime, '05:30');
    assert.deepEqual(status.conflicts, []); assert.ok(!JSON.stringify(status).includes(secret));
    const env = { PORT: 'unrelated', NCRAFT_PORT: 'custom', TUNNEL_PROVIDER: 'portwarp', BDS_RESTART_TIME: '04:00' };
    assert.deepEqual(await f.manager.applyAtStartup(env), ['provider', 'restartTime', 'restartWarningMinutes']);
    assert.deepEqual(env, { PORT: 'unrelated', NCRAFT_PORT: 'custom', TUNNEL_PROVIDER: 'localtonet', BDS_RESTART_TIME: '05:30', BDS_RESTART_WARNING_MINUTES: '8' });
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('inherited settings, invalid input and reset are handled without touching .env', async () => {
  const f = await fixture();
  try {
    await f.manager.update({ provider: 'playit', restartTime: '07:30' });
    const manager = new RuntimeSettingsManager(f.directory, new Set(['TUNNEL_PROVIDER', 'BDS_RESTART_TIME']), f.data);
    assert.deepEqual((await manager.getSnapshot('portwarp', scheduler)).externallyConfigured, ['TUNNEL_PROVIDER', 'BDS_RESTART_TIME']);
    await assert.rejects(manager.update({ provider: 'portwarp' }), /imposé par l’environnement/);
    await assert.rejects(manager.update({ restartTime: '00:01' }), /imposé par l’environnement/);
    const env = { TUNNEL_PROVIDER: 'portwarp', BDS_RESTART_TIME: '02:00' };
    assert.deepEqual(await manager.applyAtStartup(env), []); assert.equal(env.TUNNEL_PROVIDER, 'portwarp');
    await manager.update({ provider: null });
    assert.equal((await manager.getSnapshot('portwarp', scheduler)).stored?.provider, null);
    for (const input of [
      { provider: 'shell-command' }, { restartEnabled: 'true' }, { restartTime: '25:99' },
      { restartTimeZone: '../../invalid' }, { restartWarningMinutes: 0 }, { restartWarningMinutes: 31 },
      { PORT: '3000' }, { toString: 'surprise' }, {},
    ]) await assert.rejects(f.manager.update(input));
    assert.equal(await readFile(f.file, 'utf8'), f.original);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('changes to targeted .env keys invalidate only the corresponding override', async () => {
  const f = await fixture();
  try {
    await f.manager.update({ provider: 'localtonet', restartTime: '06:00' });
    const changed = f.original.replace("BDS_RESTART_TIME='04:00'", "BDS_RESTART_TIME='08:00'") + '# unrelated edit\r\n';
    await writeFile(f.file, changed);
    const status = await f.manager.getSnapshot('portwarp', scheduler);
    assert.deepEqual(status.conflicts, ['BDS_RESTART_TIME']);
    const env = { TUNNEL_PROVIDER: 'portwarp', BDS_RESTART_TIME: '08:00' };
    assert.deepEqual(await f.manager.applyAtStartup(env), ['provider']);
    assert.equal(env.TUNNEL_PROVIDER, 'localtonet'); assert.equal(env.BDS_RESTART_TIME, '08:00');
    await f.manager.update({ restartTime: '09:00' });
    assert.deepEqual((await f.manager.getSnapshot('portwarp', scheduler)).conflicts, []);
    assert.equal(await readFile(f.file, 'utf8'), changed);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('ambiguous .env, vaults, symlinks and unknown stores fail closed without leaking secrets', async () => {
  const f = await fixture();
  try {
    const duplicate = `${f.original}BDS_RESTART_TIME=11:00\n`;
    await writeFile(f.file, duplicate);
    assert.equal((await f.manager.getSnapshot('portwarp', scheduler)).editable, false);
    await assert.rejects(f.manager.update({ restartTime: '06:00' }), /Définition multiple/);
    assert.equal(await readFile(f.file, 'utf8'), duplicate);
    await writeFile(f.file, `${f.original}BDS_RESTART_TIME blah\n`);
    await assert.rejects(f.manager.update({ restartTime: '06:00' }), /ambiguë/);
    await writeFile(f.file, f.original); await writeFile(path.join(f.directory, '.env.vault'), 'encrypted');
    assert.ok(!JSON.stringify(await f.manager.getSnapshot('portwarp', scheduler)).includes(secret));
    await assert.rejects(f.manager.update({ restartTime: '06:00' }), /vault/);
    await rm(path.join(f.directory, '.env.vault'));
    const target = path.join(f.directory, 'external'); await writeFile(target, f.original);
    await rm(f.file); await symlink(target, f.file);
    await assert.rejects(f.manager.update({ restartEnabled: false }));
    assert.equal(await readFile(target, 'utf8'), f.original);
    await rm(f.file); await writeFile(f.file, f.original);
    await writeFile(f.sidecar, '{"other":"user data"}');
    await assert.rejects(f.manager.update({ restartEnabled: false }), /inconnu/);
    assert.equal(await readFile(f.sidecar, 'utf8'), '{"other":"user data"}');
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('locks, shared sidecars and already changed files are never overwritten', async () => {
  const f = await fixture();
  try {
    await f.manager.update({ restartEnabled: false });
    await link(f.sidecar, path.join(f.data, 'hardlink'));
    await assert.rejects(f.manager.update({ restartEnabled: true }));
    await rm(path.join(f.data, 'hardlink'));
    await mkdir(path.join(f.directory, '.ncraft-uninstall.lock'));
    await assert.rejects(f.manager.update({ restartEnabled: true }), /Désinstallation/);
    await rm(path.join(f.directory, '.ncraft-uninstall.lock'), { recursive: true });
    const prior = await readSafeTextFile(f.sidecar);
    await writeFile(f.sidecar, `${prior.text} `);
    await assert.rejects(replaceSafeTextFile(f.sidecar, prior, 'replacement'), /changé/);
    assert.equal(await readFile(f.sidecar, 'utf8'), `${prior.text} `);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('multiline unrelated values never become settings and .env without trailing newline is unchanged', async () => {
  const f = await fixture();
  try {
    const text = `PANEL_TOKEN="multi\nBDS_RESTART_TIME=secret-not-a-setting\n${secret}"\n# note\nOTHER=abc`;
    await writeFile(f.file, text);
    await f.manager.update({ restartTime: '07:00' });
    assert.equal(await readFile(f.file, 'utf8'), text);
    assert.ok(!JSON.stringify(await f.manager.getSnapshot('portwarp', scheduler)).includes(secret));
    await writeFile(f.file, 'BDS_RESTART_TIME="unterminated');
    await assert.rejects(f.manager.update({ restartTime: '08:00' }));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('a cleanup failure after publishing a new sidecar is reported as a committed write', async () => {
  const f = await fixture();
  try {
    const moduleUrl = new URL('../src/runtimeSettings.ts', import.meta.url).href;
    const program = `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const realUnlink = fs.unlink;
      fs.unlink = async (name) => {
        if (String(name).includes('.ncraft-runtime-') && String(name).endsWith('.tmp')) {
          const error = new Error('fixture cleanup denied'); error.code = 'EACCES'; throw error;
        }
        return realUnlink(name);
      };
      syncBuiltinESMExports();
      const { RuntimeSettingsManager, RuntimeSettingsCommittedError } = await import(${JSON.stringify(moduleUrl)});
      const manager = new RuntimeSettingsManager(process.argv[1], new Set(), process.argv[2]);
      try { await manager.update({provider: 'playit'}); process.exitCode = 1; }
      catch (error) { if (!(error instanceof RuntimeSettingsCommittedError)) { console.error(error); process.exitCode = 2; } }
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program, f.directory, f.data], { cwd: process.cwd(), encoding: 'utf8', timeout: 15_000 });
    assert.equal(child.status, 0, child.stderr);
    const names = await readdir(f.data);
    assert.equal(names.filter((name) => name.startsWith('.ncraft-runtime-') && name.endsWith('.tmp')).length, 1);
    assert.equal((await lstat(f.sidecar)).nlink, 2);
    assert.equal(JSON.parse(await readFile(f.sidecar, 'utf8')).overrides.provider.value, 'playit');
    assert.equal((await f.manager.getSnapshot('portwarp', scheduler)).editable, false);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
