import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertSafeDirectory, readSafeTextFile, replaceSafeTextFile, type SafeTextSnapshot } from '../safeTextFile.ts';
import { validateDeployConfiguration } from './configWriter.ts';
import { selectWorldInProperties } from './currentWorldPreflight.ts';
import type { DeployConfiguration } from '../types/backend.ts';

export interface WorldSwitchJournal {
  schemaVersion: 1;
  serverDirectory: string;
  previousConfig: DeployConfiguration;
  targetWorldId: string;
  targetLevelName: string;
  targetSeed: string | null;
  previousProperties: string;
  targetProperties: string;
}

type JournalStatus = 'pending' | 'complete';
interface JournalEntry {
  journal: WorldSwitchJournal;
  status: JournalStatus;
  snapshot: SafeTextSnapshot;
}

const MAX_JOURNAL_BYTES = 3 * 1024 * 1024;

/** The commit record was renamed, but its directory sync failed. */
export class WorldSwitchCompletionUncertainError extends Error {
  constructor() {
    super('La finalisation du changement de monde ne peut pas être confirmée ; inspection et restauration manuelles requises.');
    this.name = 'WorldSwitchCompletionUncertainError';
  }
}

export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Persist state before recording a completed switch or rollback. */
export async function syncStateFile(filePath: string): Promise<void> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(path.dirname(filePath));
}

/**
 * A private, durable intent slot. A valid completed record is retained instead
 * of unlinking the final marker: unlink followed by a failed directory sync
 * could otherwise leave no journal for recovery after a panel restart.
 */
export class WorldSwitchJournalStore {
  readonly filePath: string;
  constructor(private readonly dataDirectory: string, private readonly serverDirectory: string) {
    this.filePath = path.join(dataDirectory, '.ncraft-world-switch.pending.json');
  }

  /** An absent or validated completed slot is idle; every malformed slot fails closed. */
  async exists(): Promise<boolean> {
    try { await lstat(this.filePath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    try { return (await this.readEntry()).status !== 'complete'; }
    catch { return true; }
  }

  async create(journal: WorldSwitchJournal): Promise<void> {
    const content = this.serialize(journal, 'pending');
    // Check both states now, before any process or configuration is changed.
    this.serialize(journal, 'complete');
    await assertSafeDirectory(this.dataDirectory);
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(this.filePath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await this.readEntry();
      if (existing.status !== 'complete') throw new Error('Un changement de monde doit déjà être restauré.');
      await replaceSafeTextFile(this.filePath, existing.snapshot, content);
      await this.sync();
      return;
    }
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await this.sync();
  }

  /**
   * Before changing anything during recovery, make a pending intent durable
   * again even if the prior completion's directory sync was uncertain.
   */
  async ensurePending(expected?: WorldSwitchJournal): Promise<WorldSwitchJournal> {
    const entry = await this.readEntry();
    if (expected && !isDeepStrictEqual(entry.journal, expected)) throw new Error('Le journal a changé ; restauration refusée.');
    if (entry.status === 'complete') {
      await replaceSafeTextFile(this.filePath, entry.snapshot, this.serialize(entry.journal, 'pending'));
    }
    await this.sync();
    return entry.journal;
  }

  async read(): Promise<WorldSwitchJournal> {
    return (await this.readEntry()).journal;
  }

  /** Call only after the selected/restored files and state have been synced. */
  async clear(): Promise<void> {
    const entry = await this.readEntry();
    if (entry.status !== 'pending') throw new Error('Le journal de changement de monde n’est pas en attente.');
    await replaceSafeTextFile(this.filePath, entry.snapshot, this.serialize(entry.journal, 'complete'));
    try {
      await this.sync();
    } catch {
      // Never roll back after an uncertain commit unless pending intent is
      // durable again. Try to restore it for restart-time blocking; if storage
      // also rejects this, the complete record still contains the journal.
      await this.ensurePending(entry.journal).catch(() => undefined);
      throw new WorldSwitchCompletionUncertainError();
    }
  }

  private serialize(journal: WorldSwitchJournal, status: JournalStatus): string {
    const content = `${JSON.stringify({ ...journal, status })}\n`;
    if (Buffer.byteLength(content, 'utf8') > MAX_JOURNAL_BYTES) throw new Error('Journal trop volumineux ; changement refusé.');
    return content;
  }

  private async readEntry(): Promise<JournalEntry> {
    const snapshot = await readSafeTextFile(this.filePath, MAX_JOURNAL_BYTES);
    const value = JSON.parse(snapshot.text) as Partial<WorldSwitchJournal> & { status?: unknown };
    const previous = value?.previousConfig;
    if (value?.schemaVersion !== 1 || value.serverDirectory !== this.serverDirectory || !previous || typeof previous.version !== 'string'
      || (value.status !== undefined && value.status !== 'pending' && value.status !== 'complete')
      || typeof value.targetWorldId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.targetWorldId)
      || typeof value.targetLevelName !== 'string' || !(value.targetSeed === null || typeof value.targetSeed === 'string')
      || typeof value.previousProperties !== 'string' || typeof value.targetProperties !== 'string') {
      throw new Error('Journal de changement de monde invalide ; inspection manuelle requise.');
    }
    const selected = { ...previous, levelName: value.targetLevelName, seed: value.targetSeed ?? '' };
    const validated = validateDeployConfiguration(selected, new Set([previous.version]));
    if (validated.levelName !== selected.levelName || validated.seed !== selected.seed
      || Buffer.byteLength(value.previousProperties, 'utf8') > 1024 * 1024 || Buffer.byteLength(value.targetProperties, 'utf8') > 1024 * 1024
      || selectWorldInProperties(value.previousProperties, previous.levelName, value.targetLevelName) !== value.targetProperties) {
      throw new Error('Journal de changement de monde incohérent ; inspection manuelle requise.');
    }
    const { status, ...journal } = value;
    return { journal: journal as WorldSwitchJournal, status: status === 'complete' ? 'complete' : 'pending', snapshot };
  }

  private sync(): Promise<void> {
    return syncDirectory(this.dataDirectory);
  }
}
