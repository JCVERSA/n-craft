import { randomBytes, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { scanEnvironment } from './envFile.mjs';
import { assertSafeDirectory, readSafeTextFile, replaceSafeTextFile, SafeTextFileError, type SafeTextSnapshot } from './safeTextFile.ts';
import type { RuntimeSettingsPatch, RuntimeSettingsSnapshot, ScheduledRestartSnapshot, TunnelProvider } from './types/backend.ts';

export const RUNTIME_SETTING_KEYS = [
  'TUNNEL_PROVIDER', 'BDS_RESTART_ENABLED', 'BDS_RESTART_TIME',
  'BDS_RESTART_TIMEZONE', 'BDS_RESTART_WARNING_MINUTES',
] as const;
const FIELD_TO_KEY = {
  provider: 'TUNNEL_PROVIDER', restartEnabled: 'BDS_RESTART_ENABLED', restartTime: 'BDS_RESTART_TIME',
  restartTimeZone: 'BDS_RESTART_TIMEZONE', restartWarningMinutes: 'BDS_RESTART_WARNING_MINUTES',
} as const;
type Field = keyof typeof FIELD_TO_KEY;
type Override = { value: string | number | boolean; baseline: string };
type OverrideMap = Partial<Record<Field, Override>>;
const FIELDS = Object.keys(FIELD_TO_KEY) as Field[];
const FORMAT = 'ncraft-runtime-settings-v1';

export class RuntimeSettingsError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); this.name = 'RuntimeSettingsError'; }
}

/** The sidecar was published, but its temporary hard link could not be removed. */
export class RuntimeSettingsCommittedError extends Error {
  constructor() {
    super('Réglages enregistrés, mais nettoyage du fichier temporaire impossible. Vérifie le dossier DATA_DIR avant toute nouvelle modification.');
    this.name = 'RuntimeSettingsCommittedError';
  }
}

function validatePatch(input: unknown): RuntimeSettingsPatch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new RuntimeSettingsError('Réglages invalides.');
  const raw = input as Record<string, unknown>;
  if (!Object.keys(raw).length || Object.keys(raw).some((key) => !Object.hasOwn(FIELD_TO_KEY, key))) throw new RuntimeSettingsError('Réglage inconnu ou demande vide.');
  const result: RuntimeSettingsPatch = {};
  if ('provider' in raw) {
    if (raw.provider !== null && raw.provider !== 'portwarp' && raw.provider !== 'localtonet' && raw.provider !== 'playit') throw new RuntimeSettingsError('Fournisseur de tunnel invalide.');
    result.provider = raw.provider;
  }
  if ('restartEnabled' in raw) {
    if (raw.restartEnabled !== null && typeof raw.restartEnabled !== 'boolean') throw new RuntimeSettingsError('L’activation du redémarrage doit être vraie ou fausse.');
    result.restartEnabled = raw.restartEnabled;
  }
  if ('restartTime' in raw) {
    if (raw.restartTime !== null && (typeof raw.restartTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.restartTime))) throw new RuntimeSettingsError('L’heure doit respecter HH:MM sur 24 heures.');
    result.restartTime = raw.restartTime as string | null;
  }
  if ('restartTimeZone' in raw) {
    if (raw.restartTimeZone !== null) {
      if (typeof raw.restartTimeZone !== 'string' || raw.restartTimeZone.length > 128 || !/^[A-Za-z0-9_+\-/]+$/.test(raw.restartTimeZone)) throw new RuntimeSettingsError('Fuseau horaire IANA invalide.');
      try { new Intl.DateTimeFormat('en-US', { timeZone: raw.restartTimeZone }); } catch { throw new RuntimeSettingsError('Fuseau horaire IANA invalide.'); }
    }
    result.restartTimeZone = raw.restartTimeZone as string | null;
  }
  if ('restartWarningMinutes' in raw) {
    if (raw.restartWarningMinutes !== null && (typeof raw.restartWarningMinutes !== 'number' || !Number.isInteger(raw.restartWarningMinutes) || raw.restartWarningMinutes < 1 || raw.restartWarningMinutes > 30)) {
      throw new RuntimeSettingsError('Le préavis doit être compris entre 1 et 30 minutes.');
    }
    result.restartWarningMinutes = raw.restartWarningMinutes as number | null;
  }
  return result;
}

type Entry = { key: string; start: number; end: number };
/** Only fingerprints of the five non-secret keys are persisted; .env is never written. */
function environmentFingerprints(source: string): Record<Field, string> {
  const scan = scanEnvironment(source) as { entries: Entry[]; values: Record<string, string>; issues: unknown[] };
  if (scan.issues.length) throw new RuntimeSettingsError('.env contient une syntaxe ambiguë ; utilise la configuration manuelle.', 409);
  for (const key of RUNTIME_SETTING_KEYS) {
    if (scan.entries.filter((entry) => entry.key === key).length > 1) throw new RuntimeSettingsError(`Définition multiple de ${key} ; configuration automatique refusée.`, 409);
  }
  let offset = 0;
  for (const line of source.split(/(?<=\n)/)) {
    const match = line.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)(?=[ \t:=]|$)/);
    if (match && RUNTIME_SETTING_KEYS.some((key) => key === match[1]) && !scan.entries.some((entry) => entry.start <= offset && offset <= entry.end)) {
      throw new RuntimeSettingsError(`Définition ambiguë de ${match[1]} ; configuration automatique refusée.`, 409);
    }
    offset += line.length;
  }
  return Object.fromEntries(FIELDS.map((field) => {
    const key = FIELD_TO_KEY[field];
    const value = Object.hasOwn(scan.values, key) ? scan.values[key] : null;
    return [field, createHash('sha256').update(JSON.stringify(value)).digest('hex')];
  })) as Record<Field, string>;
}
function parseStore(text: string): OverrideMap {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new RuntimeSettingsError('Fichier de réglages du panneau invalide ; configuration manuelle requise.', 409); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RuntimeSettingsError('Fichier de réglages inconnu ; aucune modification.', 409);
  const store = parsed as Record<string, unknown>;
  if (store.format !== FORMAT || Object.keys(store).some((key) => !['format', 'overrides'].includes(key)) || !store.overrides || typeof store.overrides !== 'object' || Array.isArray(store.overrides)) {
    throw new RuntimeSettingsError('Fichier de réglages inconnu ; aucune modification.', 409);
  }
  const values = store.overrides as Record<string, unknown>;
  const result: OverrideMap = {};
  for (const [name, raw] of Object.entries(values)) {
    if (!Object.hasOwn(FIELD_TO_KEY, name) || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw new RuntimeSettingsError('Réglage du panneau inconnu ; aucune modification.', 409);
    const entry = raw as Record<string, unknown>;
    if (Object.keys(entry).some((key) => !['value', 'baseline'].includes(key)) || typeof entry.baseline !== 'string' || !/^[a-f0-9]{64}$/.test(entry.baseline) || entry.value === null) {
      throw new RuntimeSettingsError('Réglage du panneau invalide ; aucune modification.', 409);
    }
    const validated = validatePatch({ [name]: entry.value });
    result[name as Field] = { value: validated[name as Field] as string | number | boolean, baseline: entry.baseline };
  }
  return result;
}
async function exists(file: string): Promise<boolean> {
  try { await lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

/**
 * A dedicated non-secret sidecar avoids editing .env (including its ownership,
 * ACLs, secrets, comments, or concurrent external writes). A saved override is
 * applied only while its corresponding .env value is unchanged and the host
 * has not supplied that key. No generic PORT or other setting is touched.
 */
export class RuntimeSettingsManager {
  private readonly envPath: string;
  private readonly storePath: string;
  private readonly lockPath: string;
  private readonly uninstallPath: string;
  private busy = false;
  constructor(private readonly appDirectory: string, private readonly externallyConfigured: ReadonlySet<string>, dataDirectory = path.join(appDirectory, 'data')) {
    this.envPath = path.join(appDirectory, '.env');
    this.storePath = path.join(dataDirectory, '.ncraft-runtime-settings.json');
    this.lockPath = path.join(appDirectory, '.ncraft-manager.lock');
    this.uninstallPath = path.join(appDirectory, '.ncraft-uninstall.lock');
  }
  private async fingerprints(): Promise<Record<Field, string>> {
    if (process.env.DOTENV_KEY?.trim() || await exists(path.join(this.appDirectory, '.env.vault'))) {
      throw new RuntimeSettingsError('Configuration chiffrée ou .env.vault détecté ; utilise la configuration de l’hébergeur.', 409);
    }
    try { return environmentFingerprints((await readSafeTextFile(this.envPath)).text); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return environmentFingerprints('');
      throw error;
    }
  }
  private async store(): Promise<{ entries: OverrideMap; file: SafeTextSnapshot | null }> {
    try {
      const file = await readSafeTextFile(this.storePath, 32 * 1024);
      return { entries: parseStore(file.text), file };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: {}, file: null };
      throw error;
    }
  }
  private async createStore(text: string): Promise<void> {
    const dir = path.dirname(this.storePath);
    await assertSafeDirectory(dir);
    const temp = path.join(dir, `.ncraft-runtime-${randomBytes(12).toString('hex')}.tmp`);
    let file: Awaited<ReturnType<typeof open>> | null = null;
    let created = false;
    let published = false;
    try {
      file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      created = true;
      await file.writeFile(text, 'utf8'); await file.sync(); await file.close(); file = null;
      // Atomic create-if-absent: never replace an unrecognised user file.
      await link(temp, this.storePath);
      published = true;
    } finally {
      if (file) await file.close().catch(() => undefined);
      if (created) await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return;
        if (published) throw new RuntimeSettingsCommittedError();
        throw error;
      });
    }
  }
  async getSnapshot(provider: TunnelProvider, scheduler: ScheduledRestartSnapshot): Promise<RuntimeSettingsSnapshot> {
    const externallyConfigured = RUNTIME_SETTING_KEYS.filter((key) => this.externallyConfigured.has(key));
    const active = { provider, restartEnabled: scheduler.enabled, restartTime: scheduler.time, restartTimeZone: scheduler.timeZone, restartWarningMinutes: scheduler.warningMinutes };
    try {
      const [fingerprints, { entries }] = await Promise.all([this.fingerprints(), this.store()]);
      const stored: RuntimeSettingsSnapshot['stored'] = {
        provider: (entries.provider?.value as TunnelProvider | undefined) ?? null,
        restartEnabled: (entries.restartEnabled?.value as boolean | undefined) ?? null,
        restartTime: (entries.restartTime?.value as string | undefined) ?? null,
        restartTimeZone: (entries.restartTimeZone?.value as string | undefined) ?? null,
        restartWarningMinutes: (entries.restartWarningMinutes?.value as number | undefined) ?? null,
      };
      const conflicts = FIELDS.filter((field) => entries[field] && entries[field]!.baseline !== fingerprints[field]).map((field) => FIELD_TO_KEY[field]);
      return { active, stored, externallyConfigured, conflicts, editable: true, error: null };
    } catch (error) {
      return { active, stored: null, externallyConfigured, conflicts: [], editable: false,
        error: error instanceof RuntimeSettingsError || error instanceof SafeTextFileError ? error.message : 'Réglages indisponibles ou non sûrs ; configure-les manuellement.' };
    }
  }
  /** Apply only validated non-conflicting overrides before constructing services. */
  async applyAtStartup(environment: NodeJS.ProcessEnv): Promise<Field[]> {
    try {
      const [fingerprints, { entries }] = await Promise.all([this.fingerprints(), this.store()]);
      const applied: Field[] = [];
      for (const field of FIELDS) {
        const entry = entries[field];
        const key = FIELD_TO_KEY[field];
        if (!entry || this.externallyConfigured.has(key) || entry.baseline !== fingerprints[field]) continue;
        environment[key] = String(entry.value); applied.push(field);
      }
      return applied;
    } catch { return []; } // Keep existing host/.env behavior on unreadable or unknown data.
  }
  async update(input: unknown): Promise<boolean> {
    const patch = validatePatch(input);
    for (const field of Object.keys(patch) as Field[]) {
      if (patch[field] !== null && this.externallyConfigured.has(FIELD_TO_KEY[field])) {
        throw new RuntimeSettingsError(`${FIELD_TO_KEY[field]} est imposé par l’environnement du processus ; modifie-le chez l’hébergeur.`, 409);
      }
    }
    if (this.busy) throw new RuntimeSettingsError('Une modification de configuration est déjà en cours.', 409);
    this.busy = true;
    let locked = false;
    try {
      if (await exists(this.uninstallPath)) throw new RuntimeSettingsError('Désinstallation en cours ; configuration inchangée.', 409);
      try { await mkdir(this.lockPath, { mode: 0o700 }); locked = true; }
      catch { throw new RuntimeSettingsError('Une opération du gestionnaire est en cours ou son verrou doit être inspecté.', 409); }
      if (await exists(this.uninstallPath)) throw new RuntimeSettingsError('Désinstallation en cours ; configuration inchangée.', 409);
      const [fingerprints, { entries, file }] = await Promise.all([this.fingerprints(), this.store()]);
      for (const [name, value] of Object.entries(patch) as Array<[Field, string | number | boolean | null]>) {
        if (value === null) delete entries[name];
        else entries[name] = { value, baseline: fingerprints[name] };
      }
      const next = `${JSON.stringify({ format: FORMAT, overrides: entries }, null, 2)}\n`;
      if (!file && Object.keys(entries).length === 0) return false;
      if (file) return (await replaceSafeTextFile(this.storePath, file, next)).changed;
      await this.createStore(next);
      return true;
    } catch (error) {
      if (error instanceof RuntimeSettingsCommittedError || error instanceof RuntimeSettingsError) throw error;
      if (error instanceof SafeTextFileError) throw new RuntimeSettingsError(error.message, 409);
      throw new RuntimeSettingsError('Impossible d’enregistrer les réglages sans risque ; aucun secret n’a été affiché.', 409);
    } finally {
      if (locked) await rmdir(this.lockPath).catch(() => undefined);
      this.busy = false;
    }
  }
}
