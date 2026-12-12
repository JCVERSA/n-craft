#!/usr/bin/env node
/** Records only files actually created by this installation, never shared packages. */
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readlink, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST = '.ncraft-install.json';
const origins = new Set([
  'https://github.com/JCVERSA/n-craft',
  'https://github.com/JCVERSA/n-craft.git',
  'git@github.com:JCVERSA/n-craft.git',
]);
const names = new Set(['pwrp', 'playit', 'playitd']);
const fields = ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'];
export const same = (a, b, extra = []) => [...fields, ...extra].every((key) => a[key] === b[key]);
const record = (stat) => Object.fromEntries(fields.map((key) => [key, stat[key]]));
export function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}
export function binDirectories() {
  const result = ['/usr/local/bin'];
  if (process.env.HOME && path.isAbsolute(process.env.HOME)) result.push(path.resolve(process.env.HOME, '.local/bin'));
  return [...new Set(result)];
}

/** Refuse symlinked paths and parents another user could replace. */
export async function safeParents(dir) {
  const absolute = path.resolve(dir);
  let current = path.parse(absolute).root;
  let parent = await lstat(current);
  const trusted = (uid) => uid === 0 || uid === process.geteuid();
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const next = await lstat(current);
    if (!next.isDirectory() || next.isSymbolicLink()) throw new Error('Répertoire parent non physique.');
    if ((parent.mode & 0o022) && (!(parent.mode & 0o1000) || !trusted(parent.uid) || !trusted(next.uid))) {
      throw new Error('Répertoire parent modifiable par un autre utilisateur.');
    }
    parent = next;
  }
  if ((parent.mode & 0o022) && (!(parent.mode & 0o1000) || !trusted(parent.uid))) throw new Error('Répertoire modifiable par un autre utilisateur.');
}

async function trustedGit() {
  for (const candidate of ['/usr/bin/git', '/bin/git']) {
    try {
      const resolved = await realpath(candidate);
      const info = await lstat(resolved);
      if (!info.isFile() || (info.mode & 0o022) || (info.uid !== 0 && info.uid !== process.geteuid())) continue;
      await safeParents(path.dirname(resolved));
      return resolved;
    } catch { /* Try the next system location. */ }
  }
  throw new Error('Git système fiable introuvable.');
}

/** Refuse generic/system directories, foreign owners, symlinks and non-Nebula clones. */
export async function verifyRoot(dir) {
  if (process.platform !== 'linux') throw new Error('Linux est requis.');
  const absolute = path.resolve(dir);
  const info = await lstat(absolute);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.geteuid() || await realpath(absolute) !== absolute) {
    throw new Error('L’installation doit être un dossier physique appartenant à l’utilisateur courant.');
  }
  await safeParents(absolute);
  const broad = new Set(['/', '/home', '/root', '/tmp', '/var', '/opt', '/srv', '/usr', '/usr/local', '/etc', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys']);
  const forbidden = ['/etc', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys', '/usr/bin', '/usr/sbin', '/usr/lib'];
  if (broad.has(absolute) || forbidden.some((item) => within(item, absolute)) || binDirectories().some((item) => within(absolute, item)) ||
      (process.env.HOME && within(absolute, path.resolve(process.env.HOME)))) throw new Error('Chemin d’installation trop général ou sensible.');
  const passwd = await open('/etc/passwd', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await passwd.stat();
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) throw new Error('Répertoires personnels non vérifiables.');
    for (const line of (await passwd.readFile('utf8')).split('\n')) {
      const home = line.split(':')[5];
      if (home && home !== '/' && path.isAbsolute(home) && within(absolute, path.resolve(home))) throw new Error('Un répertoire personnel se trouve dans l’installation.');
    }
  } finally { await passwd.close(); }
  const gitDir = await lstat(path.join(absolute, '.git'));
  const manager = await lstat(path.join(absolute, 'manage.sh'));
  const packageInfo = await lstat(path.join(absolute, 'package.json'));
  if (!gitDir.isDirectory() || gitDir.isSymbolicLink() || !manager.isFile() || manager.isSymbolicLink() ||
      !packageInfo.isFile() || packageInfo.isSymbolicLink() || packageInfo.size > 1024 * 1024) throw new Error('Fichiers d’identité non sûrs.');
  const pkg = await open(path.join(absolute, 'package.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(packageInfo, await pkg.stat())) throw new Error('Identité du paquet modifiée.');
    const data = JSON.parse(await pkg.readFile('utf8'));
    if (data.name !== 'nebula-craft' || !same(packageInfo, await pkg.stat())) throw new Error('Paquet Nebula Craft non vérifié.');
  } finally { await pkg.close(); }
  let gitOutput;
  try {
    const executable = await trustedGit();
    gitOutput = await execute(executable, ['-C', absolute, 'config', '--local', '--get-all', 'remote.origin.url'], {
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || '/', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      timeout: 5000, maxBuffer: 8192,
    });
  } catch { throw new Error('Origine Git non vérifiable.'); }
  const urls = gitOutput.stdout.trim().split('\n').map((value) => value.trim());
  if (!urls.length || urls.some((url) => !origins.has(url))) throw new Error('Origine Git différente de l’installateur Nebula Craft.');
  return info;
}

export async function fingerprint(file) {
  await safeParents(path.dirname(file));
  const entry = await lstat(file);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) throw new Error('Binaire non régulier ou partagé.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!same(entry, stat)) throw new Error('Binaire modifié pendant la vérification.');
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    if (!same(stat, await handle.stat()) || !same(stat, await lstat(file))) throw new Error('Binaire modifié pendant la vérification.');
    return { ...record(stat), sha256: hash.digest('hex') };
  } finally { await handle.close(); }
}

export async function launcherIdentity(dir, file) {
  if (path.basename(file) !== 'ncraft' || !binDirectories().includes(path.dirname(file))) throw new Error('Lanceur hors emplacement autorisé.');
  await safeParents(path.dirname(file));
  const entry = await lstat(file);
  if (!entry.isSymbolicLink()) throw new Error('Le lanceur n’est pas un lien.');
  const target = await readlink(file);
  if (await realpath(path.resolve(path.dirname(file), target)) !== await realpath(path.join(dir, 'manage.sh')) || !same(entry, await lstat(file))) {
    throw new Error('Le lanceur ne pointe pas vers cette installation.');
  }
  return { ...record(entry), link: target };
}

export async function readManifest(dir) {
  const file = path.join(dir, MANIFEST);
  const entry = await lstat(file).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  if (!entry) return null;
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || (entry.mode & 0o022) || entry.size > 256 * 1024) throw new Error('Manifeste non sûr.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let result;
  try {
    if (!same(entry, await handle.stat())) throw new Error('Manifeste modifié.');
    result = JSON.parse(await handle.readFile('utf8'));
    if (!same(entry, await handle.stat())) throw new Error('Manifeste modifié.');
  } finally { await handle.close(); }
  const info = await lstat(dir);
  if (result?.version !== 1 || result.root !== dir || result.rootDev !== info.dev || result.rootIno !== info.ino ||
      result.ownerUid !== entry.uid || !Array.isArray(result.binaries) || result.binaries.length > 32 || !Array.isArray(result.launchers) || result.launchers.length > 32) {
    throw new Error('Manifeste invalide ou associé à une autre installation.');
  }
  return result;
}

async function update(change) {
  const info = await verifyRoot(root);
  const uninstallLock = path.join(root, '.ncraft-uninstall.lock');
  const assertUnlocked = async () => {
    const active = await lstat(uninstallLock).then(() => true, (error) => { if (error.code === 'ENOENT') return false; throw error; });
    if (active) throw new Error('Désinstallation en cours.');
  };
  await assertUnlocked();
  const lock = path.join(root, '.ncraft-manifest.lock');
  await mkdir(lock, { mode: 0o700 });
  try {
    await assertUnlocked();
    const manifest = await readManifest(root) ?? { version: 1, root, rootDev: info.dev, rootIno: info.ino, ownerUid: process.geteuid(), binaries: [], launchers: [] };
    if (manifest.ownerUid !== process.geteuid()) throw new Error('Manifeste appartenant à un autre utilisateur.');
    await change(manifest);
    const temporary = path.join(root, `.ncraft-install-${process.pid}-${randomBytes(8).toString('hex')}.tmp`);
    let handle;
    try {
      handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`);
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temporary, path.join(root, MANIFEST));
    } finally {
      if (handle) await handle.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
    }
  } finally { await rmdir(lock); }
}

async function main() {
  const [command, first, second, expectedId, expectedHash, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('Arguments invalides.');
  if (command === 'init' && !first) return update(async () => {});
  if (command === 'launcher' && first && !second) {
    const file = path.resolve(first);
    return update(async (manifest) => {
      const identity = await launcherIdentity(root, file);
      manifest.launchers = manifest.launchers.filter((entry) => entry.path !== file);
      manifest.launchers.push({ path: file, ...identity });
    });
  }
  if (command === 'binary' && names.has(first) && second && /^\d+:\d+$/.test(expectedId ?? '') && /^[a-f0-9]{64}$/.test(expectedHash ?? '')) {
    const file = path.resolve(second);
    if (path.basename(file) !== first || !binDirectories().includes(path.dirname(file))) throw new Error('Binaire hors emplacement autorisé.');
    return update(async (manifest) => {
      const identity = await fingerprint(file);
      if (`${identity.dev}:${identity.ino}` !== expectedId || identity.sha256 !== expectedHash || identity.uid !== manifest.ownerUid) throw new Error('Binaire publié remplacé.');
      manifest.binaries = manifest.binaries.filter((entry) => entry.path !== file);
      manifest.binaries.push({ name: first, path: file, ...identity });
    });
  }
  throw new Error('Commande de manifeste invalide.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    // Never echo parser errors: they can contain secrets from a malformed file.
    const reason = error?.message === 'Désinstallation en cours.' ? error.message : /^[A-Z][A-Z0-9_]*$/.test(error?.code ?? '') ? error.code : 'vérification impossible';
    console.error(`Manifeste d’installation : ${reason}.`);
    process.exitCode = 1;
  });
}
