import path from 'node:path';
import { readSafeTextFile, replaceSafeTextFile } from '../safeTextFile.ts';
import type { AdvancedBedrockPatch, AdvancedBedrockSnapshot } from '../types/backend.ts';

const KEYS = {
  tickDistance: 'tick-distance',
  playerIdleTimeout: 'player-idle-timeout',
  compressionThreshold: 'compression-threshold',
  texturePackRequired: 'texturepack-required',
} as const;
type Field = keyof typeof KEYS;
const FIELDS = Object.keys(KEYS) as Field[];

export class AdvancedBedrockSettingsError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); this.name = 'AdvancedBedrockSettingsError'; }
}

function validate(input: unknown): AdvancedBedrockPatch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new AdvancedBedrockSettingsError('Réglages Bedrock invalides.');
  const raw = input as Record<string, unknown>;
  if (!Object.keys(raw).length || Object.keys(raw).some((key) => !Object.hasOwn(KEYS, key))) throw new AdvancedBedrockSettingsError('Réglage Bedrock inconnu ou demande vide.');
  const result: AdvancedBedrockPatch = {};
  const integer = (key: string, min: number, max: number, label: string): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new AdvancedBedrockSettingsError(`${label} doit être un entier entre ${min} et ${max}.`);
    return value;
  };
  if ('tickDistance' in raw) result.tickDistance = integer('tickDistance', 4, 12, 'La distance de simulation');
  if ('playerIdleTimeout' in raw) result.playerIdleTimeout = integer('playerIdleTimeout', 0, 2_147_483_647, 'Le délai d’inactivité');
  if ('compressionThreshold' in raw) result.compressionThreshold = integer('compressionThreshold', 0, 65_535, 'Le seuil de compression');
  if ('texturePackRequired' in raw) {
    if (typeof raw.texturePackRequired !== 'boolean') throw new AdvancedBedrockSettingsError('L’obligation de texture pack doit être vraie ou fausse.');
    result.texturePackRequired = raw.texturePackRequired;
  }
  return result;
}

interface PropertyEntry { start: number; end: number; prefix: string; raw: string; suffix: string }
function entries(source: string): { found: Map<string, PropertyEntry[]>; malformed: Set<string> } {
  const found = new Map<string, PropertyEntry[]>();
  const malformed = new Set<string>();
  let offset = 0;
  for (const line of source.split(/(?<=\n)/)) {
    const body = line.replace(/[\r\n]+$/, '');
    const match = body.match(/^([ \t]*([a-z][a-z0-9-]*)[ \t]*=[ \t]*)([^#\r\n]*?)([ \t]*(?:#.*)?)$/);
    const candidate = body.match(/^[ \t\uFEFF]*([a-z][a-z0-9-]*)(?=[ \t:=]|$)/)?.[1];
    if (candidate && Object.values(KEYS).includes(candidate as (typeof KEYS)[Field]) && (!match || match[2] !== candidate)) malformed.add(candidate);
    if (match && Object.values(KEYS).includes(match[2] as (typeof KEYS)[Field])) {
      const list = found.get(match[2]) ?? [];
      list.push({ start: offset, end: offset + body.length, prefix: match[1], raw: match[3].trim(), suffix: match[4] });
      found.set(match[2], list);
    }
    offset += line.length;
  }
  if (/\r(?!\n)/.test(source)) for (const key of Object.values(KEYS)) malformed.add(key);
  return { found, malformed };
}
function safeValue(field: Field, raw: string): number | boolean | null {
  if (field === 'texturePackRequired') return raw === 'true' ? true : raw === 'false' ? false : null;
  if (!/^\d+$/.test(raw)) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  if (field === 'tickDistance') return number >= 4 && number <= 12 ? number : null;
  if (field === 'compressionThreshold') return number <= 65_535 ? number : null;
  return number <= 2_147_483_647 ? number : null;
}

/**
 * Do not extrapolate compatibility across hundreds of catalog versions.
 * A published copy of the 1.20.0.20 properties lists all four fields; a
 * 1.21.130.4 example lists the other three. Microsoft's current reference
 * defines their ranges. Presence in an existing file permits editing, but
 * does not by itself certify support: operators must check their BDS build.
 */
function canAddForVersion(field: Field, version: string): boolean {
  return version === '1.20.0.20' || (version === '1.21.130.4' && field !== 'compressionThreshold');
}
function inspect(source: string, version: string): AdvancedBedrockSnapshot {
  const { found, malformed } = entries(source);
  const values: NonNullable<AdvancedBedrockSnapshot['values']> = {
    tickDistance: null, playerIdleTimeout: null, compressionThreshold: null, texturePackRequired: null,
  };
  const writable: Field[] = [];
  const issues: string[] = [];
  for (const field of FIELDS) {
    const key = KEYS[field];
    const items = found.get(key) ?? [];
    if (malformed.has(key)) { issues.push(`${key} a une syntaxe ambiguë ; vérification manuelle requise.`); continue; }
    if (items.length > 1) { issues.push(`${key} apparaît plusieurs fois ; vérification manuelle requise.`); continue; }
    if (items.length === 0 && !canAddForVersion(field, version)) {
      issues.push(`${key} est absent et sa compatibilité avec cette version n’est pas vérifiée.`);
      continue;
    }
    writable.push(field);
    if (items.length === 1) {
      const value = safeValue(field, items[0].raw);
      if (value === null) issues.push(`${key} a une valeur non reconnue ; elle reste inchangée tant que tu ne la modifies pas.`);
      if (field === 'texturePackRequired') values.texturePackRequired = typeof value === 'boolean' ? value : null;
      else if (field === 'tickDistance') values.tickDistance = typeof value === 'number' ? value : null;
      else if (field === 'playerIdleTimeout') values.playerIdleTimeout = typeof value === 'number' ? value : null;
      else values.compressionThreshold = typeof value === 'number' ? value : null;
    }
  }
  return { available: true, values, writable, issues };
}

export async function readAdvancedBedrockSettings(serverDirectory: string, version: string | null): Promise<AdvancedBedrockSnapshot> {
  if (!version) return { available: false, values: null, writable: [], issues: ['Installe d’abord un serveur Bedrock.'] };
  try {
    const file = await readSafeTextFile(path.join(serverDirectory, 'server.properties'), 1024 * 1024);
    return inspect(file.text, version);
  } catch {
    return { available: false, values: null, writable: [], issues: ['server.properties est absent ou non sûr ; aucune valeur supposée.'] };
  }
}

export async function writeAdvancedBedrockSettings(serverDirectory: string, version: string, input: unknown): Promise<{ changed: boolean; backupName: string | null }> {
  const patch = validate(input);
  const filePath = path.join(serverDirectory, 'server.properties');
  const file = await readSafeTextFile(filePath, 1024 * 1024);
  const inspected = inspect(file.text, version);
  const { found } = entries(file.text);
  let next = file.text;
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const additions: string[] = [];
  for (const [name, value] of Object.entries(patch) as Array<[Field, number | boolean]>) {
    if (!inspected.writable.includes(name)) throw new AdvancedBedrockSettingsError(`${KEYS[name]} n’est pas modifiable sans vérification manuelle de cette version.`, 409);
    const item = found.get(KEYS[name])?.[0];
    if (item) replacements.push({ start: item.start, end: item.end, text: `${item.prefix}${String(value)}${item.suffix}` });
    else additions.push(`${KEYS[name]}=${String(value)}`);
  }
  replacements.sort((a, b) => b.start - a.start);
  for (const item of replacements) next = next.slice(0, item.start) + item.text + next.slice(item.end);
  if (additions.length) {
    const eol = file.text.includes('\r\n') ? '\r\n' : '\n';
    if (next && !/[\r\n]$/.test(next)) next += eol;
    next += additions.join(eol) + eol;
  }
  return replaceSafeTextFile(filePath, file, next, { keepBackup: true });
}
