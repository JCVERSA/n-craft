/**
 * Safe `.env` document editing.
 *
 * Rules enforced here:
 *   - every untouched line (comments, blank lines, unknown keys, `export`
 *     prefixes, inline comments) is preserved byte-for-byte;
 *   - quoting is preserved and values round-trip through `parseQuote`;
 *   - duplicate definitions of one key collapse to a single line on write;
 *   - writes are atomic (temp file in the same directory + rename) and the
 *     previous file is copied to `.env.backup-<timestamp>` first;
 *   - the file is `0600` and symlinks are refused instead of followed.
 */

import { randomBytes } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Recognize `KEY=value`, `export KEY=value`, and indented variants. */
export const ASSIGNMENT_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/**
 * Trailing `# comment` that followed a value on the same line, if any.
 * Kept so rewriting a value does not silently delete an operator's note.
 */
export function trailingComment(raw) {
  const value = raw.trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = closingQuoteIndex(value, quote);
    if (end !== -1) {
      const rest = value.slice(end + 1).trim();
      return rest.startsWith('#') ? rest : '';
    }
  }
  if (value.startsWith('#')) return '';
  const match = value.match(/\s+(#.*)$/);
  return match ? match[1] : '';
}

/**
 * Find the index just past the closing quote of a quoted value, or -1.
 * Backslash escapes only apply inside double quotes, matching dotenv.
 */
function closingQuoteIndex(value, quote) {
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index];
    if (quote === '"' && char === '\\') {
      index += 1;
      continue;
    }
    if (char === quote) return index;
  }
  return -1;
}

/**
 * Decode a raw right-hand side into a plain string.
 *
 * Handles the shapes dotenv accepts, including a trailing comment after a
 * quoted value (`PORT="3000"  # dev`) and `#` characters inside quotes.
 */
export function parseQuote(raw) {
  const value = raw.trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = closingQuoteIndex(value, quote);
    if (end !== -1) {
      const inner = value.slice(1, end);
      return quote === '"'
        ? inner
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\\\/g, '\\')
          .replace(/\\"/g, '"')
        : inner;
    }
  }
  return value.replace(/\s+#.*$/, '').trim();
}

/** Encode a value for `.env`, quoting only when required. */
export function encodeValue(value) {
  if (/[\r\n\0]/.test(value)) {
    throw new Error('Les valeurs .env ne peuvent pas contenir de saut de ligne ni de NUL.');
  }
  if (/^[A-Za-z0-9_./:@+-]*$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export class EnvDocument {
  /** @param {string} content raw `.env` text ('' when the file is absent) */
  constructor(content) {
    this.original = content ?? '';
    this.lines = this.original === '' ? [] : this.original.split(/\r?\n/);
    // A trailing newline produces a final '' entry; keep it so untouched
    // files round-trip exactly.
    this.entries = this.lines.map((line, index) => {
      const match = line.match(ASSIGNMENT_PATTERN);
      return match
        ? { index, key: match[1], raw: match[2], value: parseQuote(match[2]), assignment: true }
        : { index, key: null, raw: line, value: line, assignment: false };
    });
  }

  static async read(envPath) {
    try {
      return new EnvDocument(await readFile(envPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return new EnvDocument('');
      throw error;
    }
  }

  get isEmpty() {
    return this.original === '';
  }

  /** Keys in file order, duplicates included. */
  get keys() {
    return this.entries.filter((entry) => entry.assignment).map((entry) => entry.key);
  }

  /** First definition wins, matching shell and dotenv semantics. */
  values() {
    const values = new Map();
    for (const entry of this.entries) {
      if (entry.assignment && !values.has(entry.key)) values.set(entry.key, entry.value);
    }
    return values;
  }

  /**
   * Keys commented out in the template (`# KEY=value`), which is how optional
   * variables are shipped. Returns the documented value for each.
   */
  commentedValues() {
    const values = new Map();
    for (const line of this.lines) {
      const match = line.match(/^\s*#\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
      if (!match) continue;
      if (values.has(match[1])) continue;
      values.set(match[1], parseQuote(match[2]));
    }
    return values;
  }

  /** Every key defined more than once, with its line numbers. */
  duplicates() {
    const seen = new Map();
    for (const entry of this.entries) {
      if (!entry.assignment) continue;
      const positions = seen.get(entry.key) ?? [];
      positions.push(entry.index + 1);
      seen.set(entry.key, positions);
    }
    return [...seen.entries()]
      .filter(([, positions]) => positions.length > 1)
      .map(([key, positions]) => ({ key, positions }));
  }

  has(key) {
    return this.entries.some((entry) => entry.assignment && entry.key === key);
  }

  get(key) {
    return this.values().get(key) ?? '';
  }

  /** Position of the definition that writes take effect on (the last one). */
  #writeTarget(key) {
    let target = -1;
    for (const entry of this.entries) {
      if (entry.assignment && entry.key === key) target = entry.index;
    }
    return target;
  }

  /**
   * Set a key, preserving its original position and `export` prefix.
   * Duplicate definitions of the same key are dropped in favour of one line.
   */
  set(key, value) {
    const target = this.#writeTarget(key);
    const comment = target === -1 ? '' : trailingComment(this.entries[target].raw);
    const suffix = comment ? `  ${comment}` : '';
    const line = `${this.#linePrefix(key)}${key}=${encodeValue(value)}${suffix}`;
    const positions = this.entries
      .filter((entry) => entry.assignment && entry.key === key)
      .map((entry) => entry.index);
    if (positions.length === 0) {
      this.#appendLine(line);
      return this;
    }
    const keep = positions.at(-1);
    for (const position of positions) {
      if (position === keep) this.lines[position] = line;
      else this.lines[position] = null; // dropped duplicate
    }
    this.#rebuild();
    return this;
  }

  /** Remove every definition of a key. */
  unset(key) {
    let removed = false;
    for (const entry of this.entries) {
      if (entry.assignment && entry.key === key) {
        this.lines[entry.index] = null;
        removed = true;
      }
    }
    if (removed) this.#rebuild();
    return this;
  }

  /** `export ` prefix of the first existing definition, else ''. */
  #linePrefix(key) {
    const entry = this.entries.find((candidate) => candidate.assignment && candidate.key === key);
    if (!entry) return '';
    const original = this.lines[entry.index] ?? '';
    return /^\s*export\s+/.test(original) ? 'export ' : '';
  }

  #appendLine(line) {
    if (this.lines.length === 0) {
      this.lines = [line];
    } else if (this.lines.at(-1) === '') {
      this.lines.splice(this.lines.length - 1, 0, line); // before the final ''
    } else {
      this.lines.push(line);
    }
    this.#rebuild();
  }

  /** Re-index after structural changes. */
  #rebuild() {
    this.lines = this.lines.filter((line) => line !== null);
    this.entries = this.lines.map((line, index) => {
      const match = line.match(ASSIGNMENT_PATTERN);
      return match
        ? { index, key: match[1], raw: match[2], value: parseQuote(match[2]), assignment: true }
        : { index, key: null, raw: line, value: line, assignment: false };
    });
  }

  /** Serialize, guaranteeing exactly one trailing newline. */
  toString() {
    const body = this.lines.filter((line) => line !== null).join('\n').replace(/\n+$/, '');
    return body === '' ? '' : `${body}\n`;
  }
}

/** Refuse to rewrite a symlinked `.env` (its target may be shared). */
export async function assertWritableTarget(envPath) {
  try {
    const entry = await lstat(envPath);
    if (entry.isSymbolicLink()) {
      throw new Error('.env est un lien symbolique ; modifie sa cible manuellement pour éviter tout écrasement involontaire.');
    }
    if (!entry.isFile()) throw new Error('.env n’est pas un fichier régulier ; écriture refusée.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/** Copy the current `.env` next to itself; returns the backup path or null. */
export async function backupEnv(envPath) {
  let exists = true;
  try {
    const entry = await lstat(envPath);
    if (entry.isSymbolicLink() || !entry.isFile()) exists = false;
  } catch (error) {
    if (error.code === 'ENOENT') exists = false;
    else throw error;
  }
  if (!exists) return null;

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  let target = `${envPath}.backup-${stamp}`;
  for (let attempt = 1; attempt < 100; attempt += 1) {
    try {
      await stat(target);
      target = `${envPath}.backup-${stamp}-${attempt}`;
    } catch {
      break;
    }
  }
  await copyFile(envPath, target);
  await chmod(target, 0o600);
  return target;
}

/** Atomically replace `.env` with new content, keeping mode 0600. */
export async function atomicWriteEnv(envPath, content) {
  await assertWritableTarget(envPath);
  await mkdir(path.dirname(envPath), { recursive: true });
  const temporary = `${envPath}.tmp-${process.pid}-${randomBytes(5).toString('hex')}`;
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, envPath);
    await chmod(envPath, 0o600);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Persist a document: back up the previous file, then write atomically.
 * @returns {Promise<{changed:boolean, backup:string|null}>}
 */
export async function saveDocument(envPath, document) {
  await assertWritableTarget(envPath);
  const content = document.toString();
  const current = await readFile(envPath, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (current === content) return { changed: false, backup: null };
  const backup = current === null ? null : await backupEnv(envPath);
  await atomicWriteEnv(envPath, content);
  document.original = content;
  return { changed: true, backup };
}
