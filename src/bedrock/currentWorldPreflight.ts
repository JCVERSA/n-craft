import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { readSafeTextFile } from '../safeTextFile.ts';

/** No property contents are included in the error or exposed to lower roles. */
export class CurrentWorldPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CurrentWorldPreflightError';
  }
}

/**
 * Compare the on-disk configuration, without changing it. This is only a
 * point-in-time check; it does not establish the world Bedrock actually loaded
 * and cannot prevent an external writer from changing the file afterwards.
 */
export async function assertCurrentWorldConfiguration(serverDirectory: string, expectedLevelName: string): Promise<void> {
  let properties: string;
  try {
    properties = (await readSafeTextFile(path.join(serverDirectory, 'server.properties'), 1024 * 1024)).text;
  } catch {
    throw new CurrentWorldPreflightError('server.properties est absent ou non sûr ; comparaison impossible.');
  }
  if (/\r(?!\n)/.test(properties)) throw new CurrentWorldPreflightError('server.properties contient une syntaxe ambiguë.');
  const candidates = properties.split(/\r?\n/).filter((line) => /^[ \t\uFEFF]*level-name(?=[ \t:=]|$)/.test(line));
  const match = candidates.length === 1 ? /^[ \t]*level-name[ \t]*=[ \t]*(.*?)[ \t]*$/.exec(candidates[0]!) : null;
  if (!match || match[1] !== expectedLevelName) {
    throw new CurrentWorldPreflightError('Le level-name de server.properties est absent, ambigu ou différent de la configuration active.');
  }
}

/**
 * Reject an obviously missing or redirected current world before reopening it.
 * This checks only the top-level structure, not its integrity or the world the
 * running child actually loaded. External processes can still race the check.
 */
export async function assertConfiguredWorldTree(serverDirectory: string, expectedLevelName: string): Promise<void> {
  if (!expectedLevelName || expectedLevelName.length > 64 || expectedLevelName === '.' || expectedLevelName === '..'
    || /[\\/\0\r\n]/.test(expectedLevelName) || /^[A-Za-z]:/.test(expectedLevelName)) {
    throw new CurrentWorldPreflightError('Le nom du monde configuré n’est pas sûr ; redémarrage refusé.');
  }
  const worldsDirectory = path.join(serverDirectory, 'worlds');
  const worldDirectory = path.join(worldsDirectory, expectedLevelName);
  try {
    const [worlds, world, level, database] = await Promise.all([
      lstat(worldsDirectory), lstat(worldDirectory), lstat(path.join(worldDirectory, 'level.dat')), lstat(path.join(worldDirectory, 'db')),
    ]);
    if (!worlds.isDirectory() || worlds.isSymbolicLink() || !world.isDirectory() || world.isSymbolicLink()
      || !level.isFile() || level.isSymbolicLink() || !database.isDirectory() || database.isSymbolicLink()) {
      throw new Error('unsafe world tree');
    }
  } catch {
    throw new CurrentWorldPreflightError('Le monde configuré est absent, incomplet ou non sûr ; redémarrage refusé.');
  }
}
