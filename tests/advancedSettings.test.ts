import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readAdvancedBedrockSettings, writeAdvancedBedrockSettings } from '../src/bedrock/advancedSettings.ts';
import { DeployPipeline } from '../src/bedrock/deployPipeline.ts';
import type { StateStore } from '../src/state.ts';
import type { BedrockConsole } from '../src/bedrock/console.ts';
import type { SystemInspector } from '../src/preflight.ts';

async function fixture() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ncraft-advanced-'));
  const server = path.join(base, 'server');
  const data = path.join(base, 'data');
  await mkdir(server); await mkdir(data);
  const file = path.join(server, 'server.properties');
  const original = '# custom\r\nserver-name=My Test\r\nPORT=1234\r\ntick-distance=4   # keep\r\nplayer-idle-timeout=30\r\ntexturepack-required=false\r\ncompression-threshold=1\r\nsimulation-distance=17\r\nlevel-type=custom\r\n';
  await writeFile(file, original, { mode: 0o640 });
  await writeFile(path.join(server, 'bedrock_server'), 'fixture');
  return { base, server, data, file, original };
}

test('writes only explicitly requested supported Bedrock settings while preserving custom fields and permissions', async () => {
  const f = await fixture();
  try {
    const before = await lstat(f.file);
    const initial = await readAdvancedBedrockSettings(f.server, '1.21.130.4');
    assert.equal(initial.values?.tickDistance, 4);
    assert.equal(initial.values?.compressionThreshold, 1);
    assert.ok(initial.writable.includes('compressionThreshold'));
    const result = await writeAdvancedBedrockSettings(f.server, '1.21.130.4', {
      tickDistance: 8, playerIdleTimeout: 0, texturePackRequired: true, compressionThreshold: 256,
    });
    assert.equal(result.changed, true);
    assert.match(result.backupName ?? '', /^server\.properties\.ncraft-backup-[a-f0-9]{24}$/);
    const backupPath = path.join(f.server, result.backupName!);
    assert.equal(await readFile(backupPath, 'utf8'), f.original);
    const backupInfo = await lstat(backupPath);
    assert.deepEqual([backupInfo.ino, backupInfo.uid, backupInfo.gid, backupInfo.mode], [before.ino, before.uid, before.gid, before.mode]);
    const expected = f.original.replace('tick-distance=4', 'tick-distance=8')
      .replace('player-idle-timeout=30', 'player-idle-timeout=0')
      .replace('texturepack-required=false', 'texturepack-required=true')
      .replace('compression-threshold=1', 'compression-threshold=256');
    assert.equal(await readFile(f.file, 'utf8'), expected);
    const after = await lstat(f.file);
    assert.deepEqual([after.uid, after.gid, after.mode], [before.uid, before.gid, before.mode]);
    const next = await readAdvancedBedrockSettings(f.server, '1.21.130.4');
    assert.deepEqual(next.values, { tickDistance: 8, playerIdleTimeout: 0, compressionThreshold: 256, texturePackRequired: true });
    const namesBeforeNoop = await readdir(f.server);
    assert.deepEqual(await writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 8 }), { changed: false, backupName: null });
    assert.deepEqual((await readdir(f.server)).sort(), namesBeforeNoop.sort(), 'no backup or temporary file for no-op');
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('old versions, ambiguous duplicate keys and malformed values are not silently rewritten', async () => {
  const f = await fixture();
  try {
    const withoutCompression = f.original.replace('compression-threshold=1\r\n', '');
    await writeFile(f.file, withoutCompression);
    const old = await readAdvancedBedrockSettings(f.server, '1.19.50.02');
    assert.ok(!old.writable.includes('compressionThreshold'));
    assert.ok(old.issues.some((issue) => issue.includes('compatibilité')));
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.19.50.02', { compressionThreshold: 10 }), /vérification manuelle/);
    assert.ok(!(await readAdvancedBedrockSettings(f.server, '1.21.130.4')).writable.includes('compressionThreshold'));
    assert.ok((await readAdvancedBedrockSettings(f.server, '1.20.0.20')).writable.includes('compressionThreshold'));
    assert.ok(!(await readAdvancedBedrockSettings(f.server, '1.20.0.21')).writable.includes('compressionThreshold'));
    const duplicate = `${f.original}tick-distance=5\r\n`;
    await writeFile(f.file, duplicate);
    const status = await readAdvancedBedrockSettings(f.server, '1.21.130.4');
    assert.ok(!status.writable.includes('tickDistance'));
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 6 }), /vérification manuelle/);
    assert.equal(await readFile(f.file, 'utf8'), duplicate);
    const malformed = `${f.original}compression-threshold: 1\r\n`;
    await writeFile(f.file, malformed);
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', { compressionThreshold: 0 }), /vérification manuelle/);
    assert.equal(await readFile(f.file, 'utf8'), malformed);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('validates Bedrock ranges, unknown fields, shared files and symlinks', async () => {
  const f = await fixture();
  try {
    for (const invalid of [
      {}, { tickDistance: 3 }, { tickDistance: 13 }, { playerIdleTimeout: -1 }, { playerIdleTimeout: 1.5 },
      { compressionThreshold: 65536 }, { texturePackRequired: 'true' }, { simulationDistance: 6 }, { levelType: 'flat' },
    ]) await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', invalid));
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    await link(f.file, path.join(f.base, 'hardlink'));
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 6 }));
    await rm(path.join(f.base, 'hardlink'));
    const external = path.join(f.base, 'external'); await writeFile(external, 'untouched');
    await rm(f.file); await symlink(external, f.file);
    assert.equal((await readAdvancedBedrockSettings(f.server, '1.21.130.4')).available, false);
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 6 }));
    assert.equal(await readFile(external, 'utf8'), 'untouched');
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('pipeline refuses advanced writes when running, transitioning, or busy and never starts Bedrock', async () => {
  const f = await fixture();
  try {
    let status: 'stopped' | 'running' | 'starting' = 'running';
    let running = true;
    const state = { getSnapshot: () => ({ activeConfig: { version: '1.21.130.4' }, server: { status, pid: running ? 123 : null } }) } as unknown as StateStore;
    const consoleMock = { get isRunning() { return running; } } as unknown as BedrockConsole;
    const pipeline = new DeployPipeline(state, consoleMock, {} as SystemInspector, f.data, f.server, () => undefined);
    await assert.rejects(pipeline.saveAdvancedSettings({ tickDistance: 6 }), /Arrête Bedrock/);
    running = false; status = 'starting';
    await assert.rejects(pipeline.saveAdvancedSettings({ tickDistance: 6 }), /Arrête Bedrock/);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    status = 'stopped';
    await pipeline.saveAdvancedSettings({ tickDistance: 6 });
    assert.match(await readFile(f.file, 'utf8'), /tick-distance=6/);
    assert.equal(running, false);
  } finally { await chmod(f.base, 0o700).catch(() => undefined); await rm(f.base, { recursive: true, force: true }); }
});

test('safe replacement preserves extended attributes on filesystems that support them', async (context) => {
  const f = await fixture();
  try {
    const set = spawnSync('python3', ['-c', 'import os,sys; os.setxattr(sys.argv[1],b"user.ncraft_fixture",b"retained")', f.file], { encoding: 'utf8' });
    if (set.status !== 0) {
      context.diagnostic('Extended-attribute fixture unavailable; ordinary mode/ownership are covered separately.');
      return;
    }
    const result = await writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 7 });
    for (const file of [f.file, path.join(f.server, result.backupName!)]) {
      const get = spawnSync('python3', ['-c', 'import os,sys; sys.stdout.buffer.write(os.getxattr(sys.argv[1],b"user.ncraft_fixture"))', file], { encoding: 'utf8' });
      assert.equal(get.status, 0, get.stderr); assert.equal(get.stdout, 'retained');
    }
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('only specifically evidenced versions can add absent properties; unknown values are not invented', async () => {
  const f = await fixture();
  try {
    const text = 'server-name=Fixture\nlevel-name=Alpha\n';
    await writeFile(f.file, text);
    const current = await readAdvancedBedrockSettings(f.server, '1.21.130.4');
    assert.deepEqual(current.values, { tickDistance: null, playerIdleTimeout: null, compressionThreshold: null, texturePackRequired: null });
    assert.deepEqual(current.writable.sort(), ['playerIdleTimeout', 'texturePackRequired', 'tickDistance'].sort());
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.4', { compressionThreshold: 0 }), /vérification manuelle/);
    assert.equal(await readFile(f.file, 'utf8'), text);
    await assert.rejects(writeAdvancedBedrockSettings(f.server, '1.21.130.3', { tickDistance: 7 }), /vérification manuelle/);
    const result = await writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 7 });
    assert.equal(await readFile(path.join(f.server, result.backupName!), 'utf8'), text);
    assert.equal(await readFile(f.file, 'utf8'), `${text}tick-distance=7\n`);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('advanced settings are instance-wide and preserve all world data and per-world files', async () => {
  const f = await fixture();
  try {
    for (const name of ['Alpha', 'Beta']) {
      const world = path.join(f.server, 'worlds', name);
      await mkdir(world, { recursive: true });
      await writeFile(path.join(world, 'level.dat'), `binary-fixture-${name}`);
      await writeFile(path.join(world, 'world_resource_packs.json'), `[{"fixture":"${name}"}]`);
      await writeFile(path.join(world, 'server.properties'), `custom-world-property=${name}\n`);
    }
    const first = await writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 6 });
    const second = await writeAdvancedBedrockSettings(f.server, '1.21.130.4', { tickDistance: 9 });
    assert.notEqual(first.backupName, second.backupName);
    assert.equal(await readFile(path.join(f.server, first.backupName!), 'utf8'), f.original);
    assert.equal(await readFile(path.join(f.server, second.backupName!), 'utf8'), f.original.replace('tick-distance=4', 'tick-distance=6'));
    for (const name of ['Alpha', 'Beta']) {
      const world = path.join(f.server, 'worlds', name);
      assert.equal(await readFile(path.join(world, 'level.dat'), 'utf8'), `binary-fixture-${name}`);
      assert.equal(await readFile(path.join(world, 'world_resource_packs.json'), 'utf8'), `[{"fixture":"${name}"}]`);
      assert.equal(await readFile(path.join(world, 'server.properties'), 'utf8'), `custom-world-property=${name}\n`);
    }
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('backup hard-link failure leaves the original and all other files untouched', async () => {
  const f = await fixture();
  try {
    const before = (await readdir(f.server)).sort();
    const moduleUrl = new URL('../src/bedrock/advancedSettings.ts', import.meta.url).href;
    const program = `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      fs.link = async () => { const error = new Error('fixture unsupported hard links'); error.code = 'EOPNOTSUPP'; throw error; };
      syncBuiltinESMExports();
      const { writeAdvancedBedrockSettings } = await import(${JSON.stringify(moduleUrl)});
      try { await writeAdvancedBedrockSettings(process.argv[1], '1.21.130.4', {tickDistance: 6}); process.exitCode = 1; }
      catch (error) { if (error.code !== 'EOPNOTSUPP') { console.error(error); process.exitCode = 2; } }
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program, f.server], { cwd: process.cwd(), encoding: 'utf8', timeout: 15_000 });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    assert.deepEqual((await readdir(f.server)).sort(), before, 'staged file and backup cleaned up');
    assert.equal((await lstat(f.file)).nlink, 1);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('metadata preservation failure refuses replacement and cleans its temporary file', async () => {
  const f = await fixture();
  try {
    const before = (await readdir(f.server)).sort();
    const bin = path.join(f.base, 'bin'); await mkdir(bin);
    await writeFile(path.join(bin, 'cp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const moduleUrl = new URL('../src/bedrock/advancedSettings.ts', import.meta.url).href;
    const program = `
      const { writeAdvancedBedrockSettings } = await import(${JSON.stringify(moduleUrl)});
      try { await writeAdvancedBedrockSettings(process.argv[1], '1.21.130.4', {tickDistance: 6}); process.exitCode = 1; }
      catch (error) { if (!String(error.message).includes('attributs et ACL')) { console.error(error); process.exitCode = 2; } }
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program, f.server], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 15_000, env: { ...process.env, PATH: bin },
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    assert.deepEqual((await readdir(f.server)).sort(), before);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('backup directory sync failure refuses replacement and removes the staged link', async () => {
  const f = await fixture();
  try {
    const before = (await readdir(f.server)).sort();
    const originalInfo = await lstat(f.file);
    const moduleUrl = new URL('../src/bedrock/advancedSettings.ts', import.meta.url).href;
    const program = `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const realOpen = fs.open;
      fs.open = async (name, ...args) => {
        const handle = await realOpen(name, ...args);
        if (String(name) === process.argv[1]) handle.sync = async () => { const error = new Error('fixture directory sync unsupported'); error.code = 'EINVAL'; throw error; };
        return handle;
      };
      syncBuiltinESMExports();
      const { writeAdvancedBedrockSettings } = await import(${JSON.stringify(moduleUrl)});
      try { await writeAdvancedBedrockSettings(process.argv[1], '1.21.130.4', {tickDistance: 6}); process.exitCode = 1; }
      catch (error) { if (error.code !== 'EINVAL') { console.error(error); process.exitCode = 2; } }
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program, f.server], { cwd: process.cwd(), encoding: 'utf8', timeout: 15_000 });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(f.file, 'utf8'), f.original);
    assert.deepEqual((await readdir(f.server)).sort(), before);
    const after = await lstat(f.file);
    assert.equal(after.ino, originalInfo.ino); assert.equal(after.nlink, 1);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
