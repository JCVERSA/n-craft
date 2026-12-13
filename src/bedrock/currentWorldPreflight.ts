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
export function selectWorldInProperties(properties: string, expectedLevelName: string, targetLevelName: string): string {
  if (/\r(?!\n)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(properties)) {
    throw new CurrentWorldPreflightError('server.properties contient une syntaxe ambiguë.');
  }
  // Escaped keys and continued lines can be interpreted differently by
  // properties parsers. Refuse rather than overlooking a second level-name.
  for (const line of properties.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const key = trimmed.split(/[=:\t ]/, 1)[0]!;
    const trailingSlashes = /\\+$/.exec(line)?.[0].length ?? 0;
    if (key.includes('\\') || trailingSlashes % 2 === 1) {
      throw new CurrentWorldPreflightError('server.properties contient une syntaxe ambiguë.');
    }
  }
  const lines = properties.split(/(\r?\n)/);
  const indexes = lines.flatMap((line, index) => /^[ \t\uFEFF]*level-name(?=[ \t:=]|$)/.test(line) ? [index] : []);
  const index = indexes.length === 1 ? indexes[0]! : -1;
  const match = index >= 0 ? /^([ \t]*level-name[ \t]*=[ \t]*)(.*?)([ \t]*)$/.exec(lines[index]!) : null;
  if (!match || match[2] !== expectedLevelName) {
    throw new CurrentWorldPreflightError('Le level-name de server.properties est absent, ambigu ou différent de la configuration active.');
  }
  if (!targetLevelName || targetLevelName.trim() !== targetLevelName || targetLevelName.length > 64
    || targetLevelName === '.' || targetLevelName === '..' || /[\\/#!=:\x00-\x1f\x7f-\x9f\u2028\u2029\uFEFF]/.test(targetLevelName)) {
    throw new CurrentWorldPreflightError('Le nom du monde cible ne peut pas être représenté sûrement.');
  }
  lines[index] = `${match[1]}${targetLevelName}${match[3]}`;
  return lines.join('');
}

export async function assertCurrentWorldConfiguration(serverDirectory: string, expectedLevelName: string): Promise<void> {
  let properties: string;
  try {
    properties = (await readSafeTextFile(path.join(serverDirectory, 'server.properties'), 1024 * 1024)).text;
  } catch {
    throw new CurrentWorldPreflightError('server.properties est absent ou non sûr ; comparaison impossible.');
  }
  selectWorldInProperties(properties, expectedLevelName, expectedLevelName);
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
