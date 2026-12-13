import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Stats } from 'node:fs';

/** Errors deliberately contain no file contents or potentially secret values. */
export class SafeTextFileError extends Error {
  constructor(message: string) { super(message); this.name = 'SafeTextFileError'; }
}

const fields: Array<keyof Stats> = ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'];
function sameFile(a: Stats, b: Stats): boolean {
  return fields.every((field) => a[field] === b[field]);
}

/** Reject symlinked ancestors and directories replaceable by another user. */
export async function assertSafeDirectory(directory: string): Promise<void> {
  const absolute = path.resolve(directory);
  if (await realpath(absolute) !== absolute) throw new SafeTextFileError('Le chemin contient un lien symbolique ; écriture refusée.');
  let current = path.parse(absolute).root;
  let parent = await lstat(current);
  const trusted = (uid: number) => uid === 0 || uid === process.geteuid?.();
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const next = await lstat(current);
    if (!next.isDirectory() || next.isSymbolicLink()) throw new SafeTextFileError('Le chemin ne contient pas uniquement des dossiers physiques.');
    if ((parent.mode & 0o022) && (!(parent.mode & 0o1000) || !trusted(parent.uid) || !trusted(next.uid))) {
      throw new SafeTextFileError('Un dossier parent peut être modifié par un autre utilisateur.');
    }
    parent = next;
  }
  if ((parent.mode & 0o022) && (!(parent.mode & 0o1000) || !trusted(parent.uid))) {
    throw new SafeTextFileError('Le dossier du fichier peut être modifié par un autre utilisateur.');
  }
}

export interface SafeTextSnapshot {
  readonly text: string;
  readonly info: Stats;
}

/** Read a bounded, regular, non-shared UTF-8 file without following symlinks. */
export async function readSafeTextFile(filePath: string, maxBytes = 4 * 1024 * 1024): Promise<SafeTextSnapshot> {
  await assertSafeDirectory(path.dirname(filePath));
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxBytes) {
    throw new SafeTextFileError('Fichier absent, partagé, trop volumineux ou non régulier ; modification refusée.');
  }
  const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(info, await file.stat())) throw new SafeTextFileError('Le fichier a changé pendant sa lecture.');
    const bytes = await file.readFile();
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes) || text.includes('\0') || !sameFile(info, await file.stat()) || !sameFile(info, await lstat(filePath))) {
      throw new SafeTextFileError('Le fichier a changé ou son encodage n’est pas sûr.');
    }
    return { text, info };
  } finally { await file.close(); }
}

/**
 * Replace only after rechecking identity and contents. Optionally retain a
 * same-directory backup. An independent copy avoids leaving the live original
 * hard-linked if a process crashes between backup creation and replacement.
 * Cooperative callers serialize writes; an external writer can still race the
 * last check, so users must not edit the same file concurrently.
 */
export async function replaceSafeTextFile(filePath: string, original: SafeTextSnapshot, next: string, options: { keepBackup?: boolean; independentBackup?: boolean } = {}): Promise<{ changed: boolean; backupName: string | null }> {
  if (original.text === next) return { changed: false, backupName: null };
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.ncraft-${randomBytes(12).toString('hex')}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let backup: string | null = null;
  let backupCreated = false;
  let temporaryCreated = false;
  let committed = false;
  try {
    await assertSafeDirectory(path.dirname(filePath));
    handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, original.info.mode & 0o7777);
    temporaryCreated = true;
    const created = await handle.stat();
    if (created.uid !== original.info.uid || created.gid !== original.info.gid) await handle.chown(original.info.uid, original.info.gid);
    await handle.chmod(original.info.mode & 0o7777);
    await handle.writeFile(next, 'utf8');
    // GNU cp preserves POSIX ACLs and extended attributes as well as ordinary
    // mode/ownership. Fail closed if it cannot do so; Node has no xattr API.
    // The destination was exclusively created in a trusted directory.
    try {
      await promisify(execFile)('cp', ['--attributes-only', '--preserve=mode,ownership,xattr', '--no-target-directory', '--', filePath, temporary], { timeout: 5_000, maxBuffer: 16 * 1024 });
    } catch {
      throw new SafeTextFileError('Préservation des attributs et ACL impossible ; modification refusée.');
    }
    await handle.sync();
    const staged = await handle.stat();
    if (staged.uid !== original.info.uid || staged.gid !== original.info.gid || (staged.mode & 0o7777) !== (original.info.mode & 0o7777)) {
      throw new SafeTextFileError('Impossible de préserver le propriétaire ou les permissions.');
    }
    await handle.close();
    handle = null;
    const current = await readSafeTextFile(filePath);
    if (!sameFile(original.info, current.info) || original.text !== current.text) throw new SafeTextFileError('Le fichier a changé entre-temps ; aucune modification enregistrée.');
    if (options.keepBackup) {
      backup = path.join(path.dirname(filePath), `${path.basename(filePath)}.ncraft-backup-${randomBytes(12).toString('hex')}`);
      if (options.independentBackup) {
        const stage = `${backup}.stage`;
        let stageCreated = false;
        let copy: Awaited<ReturnType<typeof open>> | null = null;
        try {
          copy = await open(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, original.info.mode & 0o7777);
          stageCreated = true;
          const created = await copy.stat();
          if (created.uid !== original.info.uid || created.gid !== original.info.gid) await copy.chown(original.info.uid, original.info.gid);
          await copy.chmod(original.info.mode & 0o7777);
          await copy.writeFile(original.text, 'utf8');
          try {
            await promisify(execFile)('cp', ['--attributes-only', '--preserve=mode,ownership,xattr', '--no-target-directory', '--', filePath, stage], { timeout: 5_000, maxBuffer: 16 * 1024 });
          } catch {
            throw new SafeTextFileError('Préservation des attributs de la sauvegarde impossible.');
          }
          await copy.sync();
          await copy.close();
          copy = null;
          const saved = await readSafeTextFile(stage);
          const verified = await readSafeTextFile(filePath);
          if (saved.text !== original.text || saved.info.uid !== original.info.uid || saved.info.gid !== original.info.gid
            || (saved.info.mode & 0o7777) !== (original.info.mode & 0o7777)
            || !sameFile(original.info, verified.info) || verified.text !== original.text) {
            throw new SafeTextFileError('Le fichier a changé pendant la sauvegarde ; modification refusée.');
          }
          await link(stage, backup); // Never overwrite an existing backup.
          backupCreated = true;
          await unlink(stage);
          stageCreated = false;
        } finally {
          if (copy) await copy.close().catch(() => undefined);
          if (stageCreated) await unlink(stage).catch(() => undefined);
        }
      } else {
        await link(filePath, backup); // Exclusive: never replace an existing backup.
        backupCreated = true;
        const linked = await lstat(filePath);
        const backupInfo = await lstat(backup);
        const stableFields: Array<keyof Stats> = ['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeMs'];
        if (linked.nlink !== 2 || stableFields.some((key) => linked[key] !== original.info[key]) || !sameFile(linked, backupInfo)) {
          throw new SafeTextFileError('Le fichier a changé pendant la sauvegarde ; modification refusée.');
        }
        const reader = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          if (!sameFile(linked, await reader.stat()) || (await reader.readFile()).toString('utf8') !== original.text ||
              !sameFile(linked, await reader.stat()) || !sameFile(linked, await lstat(filePath))) {
            throw new SafeTextFileError('Le fichier a changé pendant la sauvegarde ; modification refusée.');
          }
        } finally { await reader.close(); }
      }
      // Make the backup directory entry durable before replacing the original.
      // If the filesystem cannot sync directories, fail before changing it.
      const directory = await open(path.dirname(filePath), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await directory.sync(); } finally { await directory.close(); }
    }
    await rename(temporary, filePath);
    // The temporary name no longer belongs to us after rename. Do not unlink
    // a file that a non-cooperating process might create at that name later.
    temporaryCreated = false;
    committed = true;
    return { changed: true, backupName: backup ? path.basename(backup) : null };
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    if (temporaryCreated) await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    if (backup && backupCreated && !committed) await unlink(backup).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
}
