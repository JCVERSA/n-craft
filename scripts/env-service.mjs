/**
 * Programmatic API of the environment manager.
 *
 * Every operation is a pure function of an `.env` path plus explicit
 * arguments, which keeps the CLI, the interactive wizard, and the test suite
 * on exactly the same code path. No module here prints a secret.
 */

import { randomBytes } from 'node:crypto';
import { chmod, lstat, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  KNOWN_KEYS,
  READ_ONLY_REASONS,
  SECRET_KEYS,
  VARIABLES,
  VARIABLE_BY_KEY,
  categoryTitle,
  isEnvName,
  isSecretKey,
  validateValue,
} from './env-schema.mjs';
import { EnvDocument, atomicWriteEnv, saveDocument } from './env-doc.mjs';

export const DEFAULT_TOKEN_PLACEHOLDER = 'replace-with-a-long-random-token';
export const MIN_TOKEN_LENGTH = 32;
// Keep old values in existing files, but do not offer or import them as settings.
const LEGACY_PROXY_KEYS = new Set(['PANEL_ORIGIN', 'PANEL_TRUST_PROXY']);

/** Locate `.env` for the current checkout. */
export function resolvePaths(appDirectory) {
  return {
    appDirectory,
    envPath: path.join(appDirectory, '.env'),
    examplePath: path.join(appDirectory, '.env.example'),
  };
}

/**
 * Tighten `.env` to 0600 without rewriting it. A symlinked file is reported
 * but never chmod-ed (the target may be shared).
 */
async function ensurePrivatePermissions(envPath) {
  const entry = await lstat(envPath);
  const target = await stat(envPath);
  if ((target.mode & 0o077) === 0) return;
  if (entry.isSymbolicLink()) {
    console.warn('Avertissement : .env est un lien symbolique ; les permissions de sa cible ne sont pas modifiées automatiquement.');
    return;
  }
  await chmod(envPath, 0o600);
}

function refusalFor(key) {
  return READ_ONLY_REASONS.get(key) ?? null;
}

/**
 * Validate a user-supplied value for a known key, mirroring the historical
 * CLI rules (PANEL_TOKEN length, removed PLAYIT_SECRET_KEY, ...).
 * @returns {string|null} an error message, or null when accepted
 */
export function checkAssignment(key, value) {
  const refusal = refusalFor(key);
  if (refusal) return refusal;
  if (!isEnvName(key)) return 'Nom de variable invalide. Utilise A-Z, 0-9 et _ uniquement (première lettre A-Z).';
  if (/[\r\n\0]/.test(value)) return 'Une valeur ne peut pas contenir de saut de ligne ni de NUL.';
  if (key === 'PANEL_TOKEN' && (value.length < MIN_TOKEN_LENGTH || value === DEFAULT_TOKEN_PLACEHOLDER)) {
    return `PANEL_TOKEN doit contenir au moins ${MIN_TOKEN_LENGTH} caractères aléatoires.`;
  }
  const validation = validateValue(key, value);
  if (validation && validation.level === 'error') return validation.message;
  return null;
}

/** Reject secrets that arrive through argv (shell history, `ps`). */
export function assertNotOnCommandLine(key) {
  if (SECRET_KEYS.includes(key)) {
    throw new Error(`Ne passe pas ${key} en argument ; utilise la saisie masquée : ncraft env set ${key}`);
  }
}

export async function loadDocument(envPath) {
  return EnvDocument.read(envPath);
}

/** Snapshot of every known variable plus unknown keys found in the file. */
export async function inspect(envPath) {
  const document = await loadDocument(envPath);
  const values = document.values();
  const known = VARIABLES.map((entry) => {
    const storedValue = values.has(entry.key) ? values.get(entry.key) : undefined;
    return {
      entry,
      storedValue,
      configured: storedValue !== undefined && storedValue !== '',
      validation: storedValue === undefined ? null : validateValue(entry.key, storedValue),
    };
  });
  const unknown = [...values.entries()]
    .filter(([key]) => !VARIABLE_BY_KEY.has(key) && !LEGACY_PROXY_KEYS.has(key))
    .map(([key, value]) => ({ key, value, secret: isSecretKey(key) }));
  return { document, values, known, unknown, duplicates: document.duplicates() };
}

export async function getValue(envPath, key) {
  const document = await loadDocument(envPath);
  return document.get(key);
}

/**
 * Set one key. `force` replaces an existing different value; without it an
 * existing key is reported instead of silently overwritten.
 * @returns {Promise<{changed:boolean, existed:boolean, backup:string|null}>}
 */
export async function setVariable(envPath, key, value, { force = false } = {}) {
  const error = checkAssignment(key, value);
  if (error) throw new Error(error);
  const document = await loadDocument(envPath);
  const existed = document.has(key);
  if (existed && !force && document.get(key) !== value) {
    return { changed: false, existed: true, backup: null, current: document.get(key) };
  }
  if (existed && document.get(key) === value && !document.duplicates().some((item) => item.key === key)) {
    return { changed: false, existed: true, backup: null };
  }
  document.set(key, value);
  const result = await saveDocument(envPath, document);
  return { ...result, existed };
}

/** Remove a key; a missing key is not an error. */
export async function unsetVariable(envPath, key) {
  if (!isEnvName(key)) throw new Error('Nom de variable invalide.');
  const document = await loadDocument(envPath);
  if (!document.has(key)) return { changed: false, backup: null, existed: false };
  document.unset(key);
  const result = await saveDocument(envPath, document);
  return { ...result, existed: true };
}

/**
 * Add every key that `.env.example` defines but `.env` does not.
 * Existing values are never touched.
 */
export async function importMissingDefaults({ envPath, examplePath }) {
  let exampleContent;
  try {
    exampleContent = await readFile(examplePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('.env.example est absent ; import impossible.');
    throw error;
  }
  const example = new EnvDocument(exampleContent);
  // Include keys the template ships commented out (e.g. `# NCRAFT_PORT=3000`).
  const documented = new Map([...example.commentedValues(), ...example.values()]);
  const document = await loadDocument(envPath);
  const added = [];
  for (const [key, value] of documented) {
    if (document.has(key) || LEGACY_PROXY_KEYS.has(key)) continue;
    if (value === '' || value === DEFAULT_TOKEN_PLACEHOLDER) continue; // never import blanks/placeholders
    if (refusalFor(key)) continue;
    document.set(key, value);
    added.push(key);
  }
  if (added.length === 0) return { added, changed: false, backup: null };
  const result = await saveDocument(envPath, document);
  return { added, ...result };
}

/**
 * Validation of the whole configuration.
 *
 * Only rules that exist in the project are applied: no network call is made and
 * a non-empty API key is never reported as "valid" — merely present.
 *
 * @returns {Promise<{results:Array<{key:string,level:string,message:string}>, counts:object, ok:boolean}>}
 */
export async function validateConfiguration({ envPath, examplePath }) {
  const document = await loadDocument(envPath);
  const values = document.values();
  const example = new EnvDocument(await readFile(examplePath, 'utf8').catch(() => ''));
  const exampleValues = example.values();
  const knownKeys = new Set(KNOWN_KEYS);

  const results = [];
  const push = (key, level, message) => results.push({ key, level, message });

  for (const entry of VARIABLES) {
    const configured = values.has(entry.key) && values.get(entry.key) !== '';
    if (entry.key === 'NCRAFT_PORT' && values.has(entry.key) && (values.get(entry.key) ?? '').trim() === '') {
      push(entry.key, 'ERROR', 'NCRAFT_PORT explicite ne peut pas être vide.');
      continue;
    }
    if (entry.required && !configured) {
      push(entry.key, 'ERROR', 'valeur requise manquante.');
      continue;
    }
    if (!configured) {
      if (entry.legacy) continue;
      const fallback = entry.default || exampleValues.get(entry.key) || '';
      push(entry.key, 'OPTIONAL', fallback ? `non défini ; défaut ${fallback}.` : 'non défini.');
      continue;
    }
    const value = values.get(entry.key);
    const validation = validateValue(entry.key, value);
    if (validation && validation.level === 'error') {
      push(entry.key, 'ERROR', validation.message);
      continue;
    }
    if (validation && validation.level === 'warning') {
      push(entry.key, 'WARNING', validation.message);
      continue;
    }
    if (entry.secret) {
      push(entry.key, 'VALID', 'présent (non vérifié auprès du fournisseur).');
      continue;
    }
    push(entry.key, 'VALID', 'conforme.');
  }

  // Cross-variable consistency the project actually enforces.
  const provider = (values.get('TUNNEL_PROVIDER') ?? 'portwarp').trim().toLowerCase() || 'portwarp';
  if (provider === 'localtonet') {
    if (!(values.get('LOCALTONET_AUTH_TOKEN') ?? '').trim()) {
      push('LOCALTONET_AUTH_TOKEN', 'WARNING', 'requis par TUNNEL_PROVIDER=localtonet mais absent.');
    }
    if (!(values.get('LOCALTONET_API_KEY') ?? '').trim()) {
      push('LOCALTONET_API_KEY', 'WARNING', 'facultatif ; l’adresse publique ne sera pas détectée automatiquement.');
    }
  } else if (provider === 'playit') {
    if ((values.get('PLAYIT_SECRET_KEY') ?? '').trim()) {
      push('PLAYIT_SECRET_KEY', 'WARNING', 'obsolète avec Playit 1.x ; supprime cette valeur.');
    }
  }

  if (values.has('NCRAFT_PORT') && values.has('PORT') && values.get('NCRAFT_PORT') !== values.get('PORT') &&
    !validateValue('NCRAFT_PORT', values.get('NCRAFT_PORT'))) {
    push('NCRAFT_PORT', 'VALID', 'port dédié du panneau ; PORT générique est ignoré.');
  }

  for (const duplicate of document.duplicates()) {
    if (!LEGACY_PROXY_KEYS.has(duplicate.key)) push(duplicate.key, 'WARNING', `défini plusieurs fois (lignes ${duplicate.positions.join(', ')}).`);
  }
  for (const [key] of values) {
    if (!knownKeys.has(key) && !LEGACY_PROXY_KEYS.has(key)) push(key, 'VALID', 'clé personnalisée conservée.');
  }

  const counts = {
    valid: results.filter((item) => item.level === 'VALID').length,
    warning: results.filter((item) => item.level === 'WARNING').length,
    error: results.filter((item) => item.level === 'ERROR').length,
    optional: results.filter((item) => item.level === 'OPTIONAL').length,
  };
  return { results, counts, ok: counts.error === 0 };
}

/** Generate a strong dashboard token (the only value the manager creates). */
export function generateToken() {
  return randomBytes(32).toString('hex');
}

/**
 * Create `.env` from `.env.example` when missing, or add a missing token to an
 * existing file. An existing valid token is never regenerated.
 */
export async function initEnvironment({ envPath, examplePath }) {
  let current = null;
  try {
    current = await readFile(envPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (current === null) {
    const template = await readFile(examplePath, 'utf8').catch(() => '');
    const document = new EnvDocument(template);
    document.set('PANEL_TOKEN', generateToken());
    const content = document.toString();
    await atomicWriteEnv(envPath, content);
    return { created: true, tokenGenerated: true, output: '.env créé avec un PANEL_TOKEN aléatoire (permissions 0600).' };
  }
  const document = new EnvDocument(current);
  const token = document.get('PANEL_TOKEN');
  if (token && token !== DEFAULT_TOKEN_PLACEHOLDER) {
    // A valid .env is never rewritten: only its permissions are tightened.
    await ensurePrivatePermissions(envPath);
    return { created: false, tokenGenerated: false, output: '.env existant conservé sans réécriture ; valeurs préservées.' };
  }
  document.set('PANEL_TOKEN', generateToken());
  const result = await saveDocument(envPath, document);
  return {
    created: false,
    tokenGenerated: true,
    backup: result.backup,
    output: '.env existant complété avec un PANEL_TOKEN aléatoire ; les autres valeurs sont préservées.',
  };
}

/** Category metadata for the interactive menu. */
export function categories() {
  return VARIABLES.reduce((list, entry) => {
    const existing = list.find((category) => category.id === entry.category);
    if (existing) existing.count += 1;
    else list.push({ id: entry.category, title: categoryTitle(entry.category), count: 1 });
    return list;
  }, []);
}

export { VARIABLES, VARIABLE_BY_KEY, KNOWN_KEYS, SECRET_KEYS, isSecretKey, isEnvName, validateValue, categoryTitle };
