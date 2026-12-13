import { chmod, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BedrockConsole } from './console.ts';
import { downloadBedrockArchive } from './download.ts';
import { extractZipSafely } from './extractArchive.ts';
import { ConfigurationError, updateBedrockConfiguration, validateDeployConfiguration, writeBedrockConfiguration } from './configWriter.ts';
import { writeAdvancedBedrockSettings } from './advancedSettings.ts';
import { getMaxArchiveBytes } from './limits.ts';
import { mergeBedrockRelease } from './installRelease.ts';
import { BedrockRuntimeDependencies, type BedrockRuntimeSupport } from './runtimeDependencies.ts';
import { assertConfiguredWorldTree, assertCurrentWorldConfiguration, selectWorldInProperties } from './currentWorldPreflight.ts';
import { readSafeTextFile, replaceSafeTextFile } from '../safeTextFile.ts';
import { WorldSwitchCompletionUncertainError, WorldSwitchJournalStore, syncDirectory, syncStateFile, type WorldSwitchJournal } from './worldSwitchJournal.ts';
import { SystemInspector } from '../preflight.ts';
import { StateStore } from '../state.ts';
import type { DeployConfiguration, PipelineStep, VersionEntry } from '../types/backend.ts';
import type { WorldManager } from './worldManager.ts';

export class DeployInProgressError extends Error {
  constructor() {
    super('Une opération Bedrock est déjà en cours. Attends sa fin avant d’en lancer une autre.');
    this.name = 'DeployInProgressError';
  }
}

export class ServerNotInstalledError extends Error {
  constructor() {
    super('Aucun serveur Bedrock prêt à démarrer. Effectue d’abord un Deploy depuis le dashboard.');
    this.name = 'ServerNotInstalledError';
  }
}

export class ServerRunningError extends Error {
  constructor() {
    super('Arrête Bedrock avant de modifier sa configuration. Le tunnel restera actif.');
    this.name = 'ServerRunningError';
  }
}

export class ServerNotReadyError extends Error {
  constructor() {
    super('Bedrock doit être en ligne et prêt avant de pouvoir être redémarré.');
    this.name = 'ServerNotReadyError';
  }
}

export class WorldSwitchRecoveryError extends Error {
  constructor() {
    super('Changement de monde non résolu : inspecte les processus et restaure la configuration avant toute autre opération.');
    this.name = 'WorldSwitchRecoveryError';
  }
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertSafeServerDirectory(serverDirectory: string, dataDirectory: string): void {
  const target = path.resolve(serverDirectory);
  const filesystemRoot = path.parse(target).root;
  const projectRoot = path.resolve(process.cwd());
  const relativeToProject = path.relative(projectRoot, target);
  const insideProject = relativeToProject !== '' && !relativeToProject.startsWith(`..${path.sep}`) && relativeToProject !== '..' && !path.isAbsolute(relativeToProject);
  const overlapsData = isWithin(target, dataDirectory) || isWithin(dataDirectory, target);
  if (
    target === filesystemRoot ||
    isWithin(target, projectRoot) ||
    overlapsData ||
    path.basename(target) !== 'server' ||
    (insideProject && relativeToProject !== path.join('bedrock', 'server'))
  ) {
    throw new Error(`BEDROCK_SERVER_DIR refuse un emplacement dangereux : ${target}`);
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const reason = signal.reason;
  throw reason instanceof Error ? reason : new Error('Déploiement annulé.');
}

async function assertNoSymlinkInPath(directory: string): Promise<void> {
  let current = path.resolve(directory);
  while (true) {
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info?.isSymbolicLink()) throw new Error(`Le chemin ${current} contient un lien symbolique ; mise à jour refusée.`);
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

/** One exclusive, non-destructive deployment pipeline; Playit is intentionally not a dependency. */
export class DeployPipeline {
  private active = false;
  private shuttingDown = false;
  private activeRun: Promise<void> | null = null;
  private activeController: AbortController | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private readonly serverDirectory: string;
  private readonly stopTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly worldSwitchJournal: WorldSwitchJournalStore;
  private worldSwitchRecoveryRequired = false;

  constructor(
    private readonly state: StateStore,
    private readonly bedrockConsole: BedrockConsole,
    private readonly inspector: SystemInspector,
    private readonly dataDirectory: string,
    serverDirectory: string,
    private readonly findVersion: (version: string) => VersionEntry | undefined,
    private readonly artifacts: {
      download: typeof downloadBedrockArchive;
      extract: typeof extractZipSafely;
    } = { download: downloadBedrockArchive, extract: extractZipSafely },
    private readonly worldManager?: WorldManager,
    private readonly runtimeDependencies: BedrockRuntimeSupport = new BedrockRuntimeDependencies(dataDirectory),
  ) {
    this.serverDirectory = path.resolve(serverDirectory);
    this.stopTimeoutMs = this.readTimeout('BDS_STOP_TIMEOUT_MS', 10_000);
    this.startTimeoutMs = this.readTimeout('BDS_START_TIMEOUT_MS', 60_000);
    assertSafeServerDirectory(this.serverDirectory, dataDirectory);
    this.worldSwitchJournal = new WorldSwitchJournalStore(dataDirectory, this.serverDirectory);
  }

  get isRunning(): boolean {
    return this.active || this.worldSwitchRecoveryRequired;
  }

  get isWorldSwitchRecoveryRequired(): boolean {
    return this.worldSwitchRecoveryRequired;
  }

  get isOperationActive(): boolean {
    return this.active;
  }

  /** Call before accepting traffic or starting automatic recovery. */
  async initializeWorldSwitchRecovery(): Promise<void> {
    this.worldSwitchRecoveryRequired = await this.worldSwitchJournal.exists();
    if (this.worldSwitchRecoveryRequired) {
      await this.state.updatePipeline({ status: 'failed', step: 'failed', error: new WorldSwitchRecoveryError().message });
    }
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  get serverDirectoryPath(): string {
    return this.serverDirectory;
  }

  /** Start without holding the HTTP request open for the full download/extract. */
  start(configuration: DeployConfiguration): void {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    this.active = true;
    const controller = new AbortController();
    this.activeController = controller;
    const runPromise = this.run(configuration, controller.signal);
    this.activeRun = runPromise;
    void runPromise.then(
      () => this.finishRun(runPromise),
      (error) => {
        this.finishRun(runPromise);
        console.error(`[deploy] Unhandled pipeline failure: ${(error as Error).message}`);
      },
    );
  }

  /** Start an already installed BDS build, optionally selecting a different world of that exact build. */
  startExisting(configuration?: DeployConfiguration): void {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();

    this.active = true;
    const controller = new AbortController();
    this.activeController = controller;
    const runPromise = this.runExistingStart(controller.signal, configuration);
    this.activeRun = runPromise;
    void runPromise.then(
      () => this.finishRun(runPromise),
      (error) => {
        this.finishRun(runPromise);
        console.error(`[start] Unhandled Bedrock start failure: ${(error as Error).message}`);
      },
    );
  }

  /** One reserved stop/start operation, shared by manual and scheduled restarts. */
  restartExisting(): Promise<void> {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    const snapshot = this.state.getSnapshot();
    if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null
      || snapshot.server.status !== 'running' || snapshot.server.pid !== this.bedrockConsole.pid) throw new ServerNotReadyError();
    if (!snapshot.activeConfig) throw new ServerNotInstalledError();

    this.active = true;
    const controller = new AbortController();
    this.activeController = controller;
    const runPromise = this.runExistingRestart(controller.signal);
    this.activeRun = runPromise;
    return runPromise.finally(() => this.finishRun(runPromise));
  }

  /** Reserve the lifecycle until a selected existing world has started or rollback finishes. */
  switchWorld(worldId: string): Promise<{ id: string; name: string; version: string }> {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    const snapshot = this.state.getSnapshot();
    if (!snapshot.activeConfig || !this.worldManager) throw new ServerNotInstalledError();
    const running = this.bedrockConsole.isReady && this.bedrockConsole.pid !== null
      && snapshot.server.status === 'running' && snapshot.server.pid === this.bedrockConsole.pid;
    const stopped = !this.bedrockConsole.isRunning && this.bedrockConsole.pid === null && snapshot.server.pid === null
      && (snapshot.server.status === 'stopped' || snapshot.server.status === 'failed');
    if (!running && !stopped) throw new ServerNotReadyError();
    this.active = true;
    const controller = new AbortController();
    this.activeController = controller;
    let result: { id: string; name: string; version: string } | undefined;
    const runPromise = (async () => { result = await this.runWorldSwitch(worldId, running, controller.signal); })();
    this.activeRun = runPromise;
    return runPromise.then(() => result!).finally(() => this.finishRun(runPromise));
  }

  /** Explicit operator-assisted rollback after confirming all external processes are stopped. */
  async recoverWorldSwitch(): Promise<void> {
    if (!this.worldSwitchRecoveryRequired) throw new Error('Aucun changement de monde à restaurer.');
    if (this.active || this.shuttingDown || this.worldManager?.isBusy || this.bedrockConsole.isRunning || this.bedrockConsole.pid !== null) {
      throw new DeployInProgressError();
    }
    this.active = true;
    const runPromise = this.restoreWorldSwitch('Configuration précédente restaurée après inspection ; Bedrock reste arrêté.');
    this.activeRun = runPromise;
    try { await runPromise; } finally { this.finishRun(runPromise); }
  }

  async stop(prepare?: () => Promise<void>): Promise<void> {
    if (this.active || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    this.active = true;
    // Reserve the lifecycle before changing recovery intent. A conflicting stop
    // must not disable crash recovery for a restart already in progress.
    const runPromise = (async () => {
      await prepare?.();
      await this.performStop();
    })();
    this.activeRun = runPromise;
    try {
      await runPromise;
    } finally {
      this.finishRun(runPromise);
    }
  }

  /** Save changed settings only while Bedrock is stopped; never downloads or starts it. */
  async saveConfiguration(configuration: DeployConfiguration): Promise<void> {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    const snapshot = this.state.getSnapshot();
    const currentConfig = snapshot.activeConfig;
    if (!currentConfig) throw new ServerNotInstalledError();
    if (this.bedrockConsole.isRunning || snapshot.server.status === 'running') throw new ServerRunningError();
    if (configuration.version !== currentConfig.version) {
      throw new ConfigurationError('Un changement de version nécessite l’action « Mettre à jour & démarrer ».');
    }
    if (configuration.levelName !== currentConfig.levelName || configuration.seed !== currentConfig.seed) {
      throw new ConfigurationError('Le monde et sa seed ne peuvent pas être changés par les réglages ; utilise le changement de monde confirmé.');
    }

    this.active = true;
    const runPromise = this.writeStoppedConfiguration(currentConfig, configuration);
    this.activeRun = runPromise;
    try {
      await runPromise;
    } finally {
      this.finishRun(runPromise);
    }
  }

  /** Exclusively update explicitly requested advanced properties while stopped. */
  async saveAdvancedSettings(input: unknown): Promise<{ changed: boolean; backupName: string | null }> {
    if (this.isRunning || this.shuttingDown || this.worldManager?.isBusy) throw new DeployInProgressError();
    const snapshot = this.state.getSnapshot();
    if (!snapshot.activeConfig) throw new ServerNotInstalledError();
    if (this.bedrockConsole.isRunning || (snapshot.server.status !== 'stopped' && !(snapshot.server.status === 'failed' && snapshot.server.pid === null))) {
      throw new ServerRunningError();
    }
    this.active = true;
    let result: { changed: boolean; backupName: string | null } | undefined;
    const runPromise = (async () => {
      await assertNoSymlinkInPath(this.serverDirectory);
      const directory = await lstat(this.serverDirectory);
      const binary = await lstat(path.join(this.serverDirectory, 'bedrock_server'));
      if (!directory.isDirectory() || directory.isSymbolicLink() || !binary.isFile() || binary.isSymbolicLink()) throw new ServerNotInstalledError();
      if (this.bedrockConsole.isRunning || (this.state.getSnapshot().server.status !== 'stopped' &&
          !(this.state.getSnapshot().server.status === 'failed' && this.state.getSnapshot().server.pid === null))) throw new ServerRunningError();
      result = await writeAdvancedBedrockSettings(this.serverDirectory, snapshot.activeConfig!.version, input);
    })();
    this.activeRun = runPromise;
    try { await runPromise; return result!; } finally { this.finishRun(runPromise); }
  }

  private async writeStoppedConfiguration(
    currentConfig: DeployConfiguration,
    configuration: DeployConfiguration,
  ): Promise<void> {
    await assertNoSymlinkInPath(path.dirname(this.serverDirectory));
    const directoryInfo = await lstat(this.serverDirectory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!directoryInfo?.isDirectory() || directoryInfo.isSymbolicLink()) throw new ServerNotInstalledError();

    const binaryInfo = await lstat(path.join(this.serverDirectory, 'bedrock_server')).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!binaryInfo?.isFile() || binaryInfo.isSymbolicLink()) throw new ServerNotInstalledError();
    if (this.bedrockConsole.isRunning || this.state.getSnapshot().server.status === 'running') throw new ServerRunningError();

    await writeBedrockConfiguration(this.serverDirectory, currentConfig, { preserveExisting: true });
    await updateBedrockConfiguration(this.serverDirectory, currentConfig, configuration);
    await this.state.setActiveConfig(configuration);
  }

  private async performStop(): Promise<void> {
    await this.state.updateServer({ status: 'stopping', error: null });
    try {
      await this.bedrockConsole.stop(this.stopTimeoutMs);
      await this.state.updateServer({
        status: 'stopped',
        pid: null,
        startedAt: null,
        error: null,
        playersOnline: 0,
        cpuPercent: null,
        memoryBytes: null,
        metricsUpdatedAt: null,
      });
    } catch (error) {
      const stillRunning = this.bedrockConsole.isRunning;
      const previous = this.state.getSnapshot().server;
      await this.state.updateServer({
        status: stillRunning ? 'failed' : 'stopped',
        pid: stillRunning ? this.bedrockConsole.pid : null,
        startedAt: stillRunning ? previous.startedAt : null,
        playersOnline: stillRunning ? previous.playersOnline : 0,
        cpuPercent: stillRunning ? previous.cpuPercent : null,
        memoryBytes: stillRunning ? previous.memoryBytes : null,
        metricsUpdatedAt: stillRunning ? previous.metricsUpdatedAt : null,
        error: (error as Error).message || 'Échec de l’arrêt du serveur.',
      }).catch(() => undefined);
      throw error;
    }
  }

  /** Block new lifecycle work and signal cancellation without stopping an in-flight snapshot. */
  beginShutdown(): void {
    this.shuttingDown = true;
    this.activeController?.abort(new Error('Arrêt du panneau : opération Bedrock annulée.'));
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.beginShutdown();
    const activeRun = this.activeRun;

    this.shutdownPromise = (async () => {
      // Stop an already-spawned child immediately so a pending start() can settle.
      // Abort is also passed to start/download/extraction; wait for that run before
      // performing a final stop to close the race where a child was being spawned.
      const firstStop = this.bedrockConsole.stop(Math.min(this.stopTimeoutMs, 5000));
      await Promise.allSettled([firstStop, activeRun ?? Promise.resolve()]);
      await this.bedrockConsole.stop(Math.min(this.stopTimeoutMs, 5000));
    })();
    return this.shutdownPromise;
  }

  private finishRun(runPromise: Promise<void>): void {
    if (this.activeRun !== runPromise) return;
    this.active = false;
    this.activeRun = null;
    this.activeController = null;
  }

  private async run(configuration: DeployConfiguration, signal: AbortSignal): Promise<void> {
    let reachedStopStage = false;
    let didModifyServer = false;
    let attemptedStart = false;
    let preserveExisting = false;
    let deploymentConfig = configuration;
    const wasRunningAtStart = this.bedrockConsole.isRunning;
    let unexpectedReadyExit: string | null = null;
    let temporaryArchive: string | null = null;
    let stagingDirectory: string | null = null;
    const trackUnexpectedExit = (event: { code: number | null; signal: NodeJS.Signals | null; wasReady: boolean; intentional?: boolean }) => {
      if (!event.intentional && event.wasReady) {
        const reason = event.signal ? `signal ${event.signal}` : `code ${event.code ?? 'inconnu'}`;
        unexpectedReadyExit = `bedrock_server s’est arrêté de façon inattendue (${reason}).`;
      }
    };
    this.bedrockConsole.on('exit', trackUnexpectedExit);

    try {
      throwIfAborted(signal);
      await this.setStep('preflight');
      const preflight = await this.inspector.inspect(true);
      throwIfAborted(signal);
      if (unexpectedReadyExit) throw new Error(`${unexpectedReadyExit} Déploiement interrompu avant la mise à jour.`);
      if (!preflight.deployReady) {
        const failures = [preflight.glibc, preflight.libcurl]
          .filter((check) => !check.ok)
          .map((check) => check.detail);
        if (preflight.platform !== 'linux' || preflight.arch !== 'x64') {
          failures.push(`Plateforme ${preflight.platform}/${preflight.arch} non prise en charge ; BDS Linux x64 est requis.`);
        }
        throw new Error(`Vérification système bloquante : ${failures.join(' ')}`);
      }

      assertSafeServerDirectory(this.serverDirectory, this.dataDirectory);
      await assertNoSymlinkInPath(path.dirname(this.serverDirectory));
      const currentDirectory = await lstat(this.serverDirectory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (currentDirectory?.isSymbolicLink() || (currentDirectory && !currentDirectory.isDirectory())) {
        throw new Error('BEDROCK_SERVER_DIR doit être un dossier réel ; aucune donnée n’a été touchée.');
      }
      preserveExisting = Boolean(currentDirectory?.isDirectory());
      const currentConfig = this.state.getSnapshot().activeConfig;
      if (preserveExisting && currentConfig) {
        // A running server can only be updated through the existing non-destructive
        // version path. When it was stopped, apply the operator's saved settings too.
        deploymentConfig = wasRunningAtStart
          ? { ...currentConfig, version: configuration.version }
          : configuration;
      }

      const version = this.findVersion(configuration.version);
      if (!version) throw new Error(`La version ${configuration.version} n’existe plus dans le catalogue.`);

      await this.setStep('downloading');
      throwIfAborted(signal);
      temporaryArchive = path.join(this.dataDirectory, `bedrock-${randomUUID()}.zip`);
      const download = await this.artifacts.download(
        version.downloadUrl,
        temporaryArchive,
        getMaxArchiveBytes(),
        signal,
      );
      throwIfAborted(signal);
      console.info(`[deploy] ZIP ${version.version} téléchargé (${download.bytes} octets).`);
      if (unexpectedReadyExit) throw new Error(`${unexpectedReadyExit} Le serveur s’est arrêté pendant le téléchargement.`);

      await this.setStep('extracting');
      throwIfAborted(signal);
      const serverParent = path.dirname(this.serverDirectory);
      await mkdir(serverParent, { recursive: true });
      await assertNoSymlinkInPath(serverParent);
      stagingDirectory = await mkdtemp(path.join(serverParent, '.ncraft-bedrock-stage-'));
      await this.artifacts.extract(temporaryArchive, stagingDirectory, signal);
      throwIfAborted(signal);
      const stagedBinaryPath = path.join(stagingDirectory, 'bedrock_server');
      const binaryStats = await lstat(stagedBinaryPath).catch(() => null);
      if (!binaryStats?.isFile() || binaryStats.isSymbolicLink()) {
        throw new Error('L’archive n’a pas fourni un fichier bedrock_server sûr à la racine.');
      }
      await this.runtimeDependencies.ensureForBinary(stagedBinaryPath, stagingDirectory, signal);
      if (unexpectedReadyExit) throw new Error(`${unexpectedReadyExit} Le serveur s’est arrêté avant la mise à jour.`);

      // Keep the current version live during download/extraction. Stop gracefully
      // only when the staged release is valid and ready to be merged.
      await this.setStep('stopping');
      throwIfAborted(signal);
      reachedStopStage = true;
      if (this.bedrockConsole.isRunning) {
        await this.state.updateServer({ status: 'stopping', error: null });
        throwIfAborted(signal);
        await this.bedrockConsole.stop(this.stopTimeoutMs);
      }
      throwIfAborted(signal);
      await this.state.updateServer({
        status: 'stopped',
        pid: null,
        startedAt: null,
        error: null,
        playersOnline: 0,
        cpuPercent: null,
        memoryBytes: null,
        metricsUpdatedAt: null,
      });

      await this.setStep('updating_files');
      throwIfAborted(signal);
      didModifyServer = true;
      await mergeBedrockRelease(stagingDirectory, this.serverDirectory, { preserveExisting, signal });
      const binaryPath = path.join(this.serverDirectory, 'bedrock_server');
      await chmod(binaryPath, 0o755);

      await this.setStep('writing_config');
      throwIfAborted(signal);
      await writeBedrockConfiguration(this.serverDirectory, deploymentConfig, { preserveExisting });
      if (preserveExisting && currentConfig && !wasRunningAtStart) {
        await updateBedrockConfiguration(this.serverDirectory, currentConfig, deploymentConfig);
      }

      // The EULA response is performed only if the real binary emits a matching
      // interactive prompt. No undocumented eula.txt format is guessed here.
      await this.setStep('accepting_eula');
      await this.state.setEulaVerification('unverified');
      throwIfAborted(signal);
      await this.setStep('starting');
      throwIfAborted(signal);
      attemptedStart = true;
      await this.state.updateServer({
        status: 'starting',
        pid: null,
        startedAt: null,
        error: null,
        playersOnline: 0,
        cpuPercent: null,
        memoryBytes: null,
        metricsUpdatedAt: null,
      });
      throwIfAborted(signal);
      await this.bedrockConsole.start({
        binaryPath,
        workingDirectory: this.serverDirectory,
        libraryDirectories: this.runtimeDependencies.libraryDirectories(),
        timeoutMs: this.startTimeoutMs,
        signal,
        onEulaPrompt: () => {
          void this.state.setEulaVerification('prompt_accepted').catch((error) => {
            console.error(`[deploy] Could not persist EULA prompt result: ${(error as Error).message}`);
          });
        },
      });

      throwIfAborted(signal);
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server a quitté après le signal de disponibilité.');
      if (this.state.getSnapshot().verification.eula === 'unverified') {
        await this.state.setEulaVerification('no_prompt_observed');
      }
      await this.state.setActiveConfig(deploymentConfig);
      throwIfAborted(signal);
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server s’est arrêté avant la validation finale du déploiement.');
      await this.state.updateServer({
        status: 'running',
        pid: this.bedrockConsole.pid,
        startedAt: new Date().toISOString(),
        playersOnline: this.bedrockConsole.onlinePlayersCount,
        error: null,
      });
      if (this.worldManager) {
        await this.worldManager.markUsedByConfiguration(deploymentConfig).catch((error) => {
          console.warn(`[worlds] Could not update last-used metadata: ${(error as Error).message}`);
        });
      }
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server s’est arrêté pendant la finalisation du déploiement.');
      await this.state.updatePipeline({ status: 'idle', step: 'running', error: null });
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server s’est arrêté juste après la finalisation du déploiement.');
    } catch (error) {
      let message = signal.aborted
        ? 'Déploiement annulé pendant l’arrêt du panel.'
        : (error as Error).message || 'Erreur inconnue pendant le déploiement.';
      console.error(`[deploy] ${message}`);

      if (attemptedStart && this.bedrockConsole.isRunning) {
        try {
          await this.bedrockConsole.stop(this.stopTimeoutMs);
        } catch (stopError) {
          message = `${message} Échec de l’arrêt de bedrock_server : ${(stopError as Error).message}`;
        }
      }

      const failedStep = this.state.getSnapshot().pipeline.step;
      await this.state.updatePipeline({ status: 'failed', step: failedStep === 'failed' ? 'preflight' : failedStep, error: message }).catch(() => undefined);
      if (!reachedStopStage && wasRunningAtStart && this.bedrockConsole.isRunning) {
        // A failed preflight/download must not stop or misreport the old server.
        await this.state.updateServer({ status: 'running', pid: this.bedrockConsole.pid }).catch(() => undefined);
      } else if (this.bedrockConsole.isRunning) {
        await this.state.updateServer({ status: 'failed', pid: this.bedrockConsole.pid, error: message }).catch(() => undefined);
      } else {
        await this.state.updateServer({
          status: attemptedStart || didModifyServer || Boolean(unexpectedReadyExit) ? 'failed' : 'stopped',
          pid: null,
          startedAt: null,
          playersOnline: 0,
          cpuPercent: null,
          memoryBytes: null,
          metricsUpdatedAt: null,
          error: message,
        }).catch(() => undefined);
      }
    } finally {
      this.bedrockConsole.removeListener('exit', trackUnexpectedExit);
      if (temporaryArchive) await rm(temporaryArchive, { force: true }).catch(() => undefined);
      if (stagingDirectory) await rm(stagingDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch((error) => {
        console.error(`[deploy] Could not remove temporary staging folder: ${(error as Error).message}`);
      });
    }
  }

  private async runWorldSwitch(worldId: string, wasRunning: boolean, signal: AbortSignal): Promise<{ id: string; name: string; version: string }> {
    const manager = this.worldManager!;
    const previous = this.state.getSnapshot().activeConfig!;
    let journalCreated = false;
    let replacementAttempted = false;
    let committed = false;
    try {
      validateDeployConfiguration(previous, new Set([previous.version]));
      await this.setStep('preflight');
      const target = await manager.validateSwitchTarget(worldId, previous);
      const selected = { ...previous, levelName: target.folder, seed: target.seed ?? '' };
      // Refuse metadata that would be normalized into a different folder/seed.
      const validated = validateDeployConfiguration(selected, new Set([previous.version]));
      if (validated.levelName !== selected.levelName || validated.seed !== selected.seed) {
        throw new Error('Les métadonnées du monde cible sont ambiguës.');
      }
      await assertCurrentWorldConfiguration(this.serverDirectory, previous.levelName);
      await assertConfiguredWorldTree(this.serverDirectory, previous.levelName);
      const binaryPath = await this.prepareExistingBinary(signal);
      const propertiesPath = path.join(this.serverDirectory, 'server.properties');
      const original = await readSafeTextFile(propertiesPath, 1024 * 1024);
      const targetProperties = selectWorldInProperties(original.text, previous.levelName, target.folder);
      if (Buffer.byteLength(targetProperties, 'utf8') > 1024 * 1024) {
        throw new Error('server.properties deviendrait trop volumineux pour une restauration sûre.');
      }
      const journal: WorldSwitchJournal = {
        schemaVersion: 1, serverDirectory: this.serverDirectory, previousConfig: previous,
        targetWorldId: target.id, targetLevelName: target.folder, targetSeed: target.seed,
        previousProperties: original.text, targetProperties,
      };
      throwIfAborted(signal);
      // Journal before stopping: a panel crash during graceful shutdown can
      // leave an orphan, so startup recovery must not reopen either world.
      try {
        await this.worldSwitchJournal.create(journal);
        journalCreated = true;
        this.worldSwitchRecoveryRequired = true;
      } catch (error) {
        this.worldSwitchRecoveryRequired = await this.worldSwitchJournal.exists().catch(() => true);
        throw error;
      }
      throwIfAborted(signal);
      if (wasRunning) {
        const state = this.state.getSnapshot().server;
        if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null || state.status !== 'running' || state.pid !== this.bedrockConsole.pid) throw new ServerNotReadyError();
        await this.setStep('stopping');
        await this.state.updateServer({ status: 'stopping', error: null });
        await this.bedrockConsole.stopForRestart(this.stopTimeoutMs, signal);
        if (this.bedrockConsole.pid !== null) throw new Error('La fermeture du processus Bedrock n’est pas confirmée.');
        await this.state.updateServer({ status: 'stopped', pid: null, startedAt: null, playersOnline: 0, cpuPercent: null, memoryBytes: null, metricsUpdatedAt: null });
      }
      throwIfAborted(signal);
      const rechecked = await manager.validateSwitchTarget(worldId, previous);
      if (rechecked.folder !== target.folder || rechecked.version !== target.version || rechecked.seed !== target.seed) {
        throw new Error('Le monde cible a changé pendant la vérification.');
      }
      await assertConfiguredWorldTree(this.serverDirectory, previous.levelName);
      await this.setStep('writing_config');
      await replaceSafeTextFile(propertiesPath, original, targetProperties, { keepBackup: true, independentBackup: true });
      await syncDirectory(this.serverDirectory);
      // Recheck the complete target tree just before spawning; no world file is
      // created, copied, removed or replaced by the panel during this workflow.
      await manager.validateSwitchTarget(worldId, previous);
      await assertCurrentWorldConfiguration(this.serverDirectory, target.folder);
      throwIfAborted(signal);
      await this.setStep('starting');
      await this.state.updateServer({ status: 'starting', pid: null, startedAt: null, error: null, playersOnline: 0, cpuPercent: null, memoryBytes: null, metricsUpdatedAt: null });
      replacementAttempted = true;
      await this.bedrockConsole.start({
        binaryPath, workingDirectory: this.serverDirectory, libraryDirectories: this.runtimeDependencies.libraryDirectories(),
        timeoutMs: this.startTimeoutMs, signal,
        onEulaPrompt: () => { void this.state.setEulaVerification('prompt_accepted').catch(() => undefined); },
      });
      throwIfAborted(signal);
      if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null) throw new Error('Le démarrage Bedrock n’est pas confirmé.');
      await this.state.setActiveConfig(selected);
      await this.state.updateServer({ status: 'running', pid: this.bedrockConsole.pid, startedAt: new Date().toISOString(), desiredRunning: true, playersOnline: this.bedrockConsole.onlinePlayersCount, error: null });
      await assertCurrentWorldConfiguration(this.serverDirectory, target.folder);
      await this.state.updatePipeline({ status: 'idle', step: 'running', error: null });
      const current = this.state.getSnapshot().server;
      if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null || current.status !== 'running' || current.pid !== this.bedrockConsole.pid) {
        throw new Error('Le nouveau processus Bedrock a quitté pendant la finalisation.');
      }
      await this.state.flush();
      await syncStateFile(this.state.filePath);
      await syncDirectory(this.serverDirectory);
      const finalState = this.state.getSnapshot().server;
      if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null
        || finalState.status !== 'running' || finalState.pid !== this.bedrockConsole.pid) {
        throw new Error('Le processus Bedrock a quitté avant la fin de l’enregistrement.');
      }
      await this.worldSwitchJournal.clear();
      this.worldSwitchRecoveryRequired = false;
      committed = true;
      return { id: target.id, name: target.name, version: target.version! };
    } catch (error) {
      if (journalCreated && !committed && !(error instanceof WorldSwitchCompletionUncertainError)) {
        // A ready replacement can be stopped gracefully. An unready or stuck
        // child is never killed here just to restore/reopen a world. If the
        // completion record's sync is uncertain, do not begin rollback: the
        // next panel may still see a committed record rather than an intent.
        if (replacementAttempted && this.bedrockConsole.isReady) {
          await this.bedrockConsole.stopForRestart(this.stopTimeoutMs).catch(() => undefined);
        }
        if (this.bedrockConsole.pid === null) {
          await this.restoreWorldSwitch('Changement échoué : configuration précédente restaurée ; Bedrock reste arrêté.').catch(() => undefined);
        }
      }
      const pending = this.worldSwitchRecoveryRequired;
      const message = pending ? new WorldSwitchRecoveryError().message : (error as Error).message || 'Changement de monde non confirmé.';
      await this.state.updatePipeline({ status: 'failed', step: 'failed', error: message }).catch(() => undefined);
      const pid = this.bedrockConsole.pid;
      await this.state.updateServer({
        status: this.bedrockConsole.isReady ? 'running' : pid === null ? 'stopped' : 'failed', pid,
        desiredRunning: pid === null ? false : this.state.getSnapshot().server.desiredRunning,
        startedAt: pid === null ? null : this.state.getSnapshot().server.startedAt,
        playersOnline: pid === null ? 0 : this.bedrockConsole.onlinePlayersCount,
        cpuPercent: pid === null ? null : this.state.getSnapshot().server.cpuPercent,
        memoryBytes: pid === null ? null : this.state.getSnapshot().server.memoryBytes,
        metricsUpdatedAt: pid === null ? null : this.state.getSnapshot().server.metricsUpdatedAt,
        error: message,
      }).catch(() => undefined);
      if (pending) throw new WorldSwitchRecoveryError();
      throw error;
    }
  }

  private async restoreWorldSwitch(message: string): Promise<void> {
    if (this.bedrockConsole.isRunning || this.bedrockConsole.pid !== null) throw new WorldSwitchRecoveryError();
    // Re-establish a durable pending record before touching files, including
    // when the preceding attempt could not confirm its completion sync.
    const journal = await this.worldSwitchJournal.ensurePending();
    const selected = { ...journal.previousConfig, levelName: journal.targetLevelName, seed: journal.targetSeed ?? '' };
    const matchesJournal = (config: unknown) => isDeepStrictEqual(config, journal.previousConfig) || isDeepStrictEqual(config, selected);
    if (!matchesJournal(this.state.getSnapshot().activeConfig)) {
      throw new Error('La configuration active a changé ; restauration automatique refusée.');
    }
    // StateStore normally owns this file, but a direct external edit must not
    // be silently overwritten just because the in-memory snapshot is stale.
    await this.state.flush();
    const storedState: unknown = JSON.parse((await readSafeTextFile(this.state.filePath)).text);
    const storedConfig = typeof storedState === 'object' && storedState !== null && !Array.isArray(storedState)
      ? (storedState as { activeConfig?: unknown }).activeConfig : undefined;
    if (!matchesJournal(storedConfig)) {
      throw new Error('La configuration enregistrée a changé ; restauration automatique refusée.');
    }
    const propertiesPath = path.join(this.serverDirectory, 'server.properties');
    const current = await readSafeTextFile(propertiesPath, 1024 * 1024);
    if (current.text === journal.targetProperties) {
      await replaceSafeTextFile(propertiesPath, current, journal.previousProperties);
    } else if (current.text !== journal.previousProperties) {
      throw new Error('server.properties a changé ; restauration automatique refusée.');
    }
    await syncDirectory(this.serverDirectory);
    await this.state.setActiveConfig(journal.previousConfig);
    await this.state.updateServer({ status: 'stopped', pid: null, startedAt: null, desiredRunning: false, playersOnline: 0, cpuPercent: null, memoryBytes: null, metricsUpdatedAt: null, error: message });
    await this.state.updatePipeline({ status: 'failed', step: 'failed', error: message });
    await this.state.flush();
    await syncStateFile(this.state.filePath);
    await this.worldSwitchJournal.clear();
    this.worldSwitchRecoveryRequired = false;
  }

  private async prepareExistingBinary(signal: AbortSignal): Promise<string> {
    throwIfAborted(signal);
    const preflight = await this.inspector.inspect(true);
    throwIfAborted(signal);
    if (!preflight.deployReady) {
      const failures = [preflight.glibc, preflight.libcurl]
        .filter((check) => !check.ok)
        .map((check) => check.detail);
      if (preflight.platform !== 'linux' || preflight.arch !== 'x64') {
        failures.push(`Plateforme ${preflight.platform}/${preflight.arch} non prise en charge ; BDS Linux x64 est requis.`);
      }
      throw new Error(`Vérification système bloquante : ${failures.join(' ')}`);
    }
    if (!preflight.bedrockBinary.ok) throw new ServerNotInstalledError();

    await assertNoSymlinkInPath(path.dirname(this.serverDirectory));
    const directoryInfo = await lstat(this.serverDirectory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const binaryPath = path.join(this.serverDirectory, 'bedrock_server');
    const binaryInfo = await lstat(binaryPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!directoryInfo?.isDirectory() || directoryInfo.isSymbolicLink()) {
      throw new Error('Le dossier du serveur est absent ou est un lien symbolique ; démarrage refusé.');
    }
    if (!binaryInfo?.isFile() || binaryInfo.isSymbolicLink() || (binaryInfo.mode & 0o111) === 0) {
      throw new ServerNotInstalledError();
    }

    await this.runtimeDependencies.ensureForBinary(binaryPath, this.serverDirectory, signal);
    return binaryPath;
  }

  private async runExistingRestart(signal: AbortSignal): Promise<void> {
    try {
      throwIfAborted(signal);
      await this.setStep('preflight');
      const binaryPath = await this.prepareExistingBinary(signal);
      const preflightConfig = this.state.getSnapshot().activeConfig;
      if (!preflightConfig) throw new ServerNotInstalledError();
      await assertCurrentWorldConfiguration(this.serverDirectory, preflightConfig.levelName);
      await assertConfiguredWorldTree(this.serverDirectory, preflightConfig.levelName);
      throwIfAborted(signal);
      // The process may have exited during preflight. Never turn a restart into
      // an unrequested start after that race.
      const originalSnapshot = this.state.getSnapshot();
      const originalServer = originalSnapshot.server;
      if (!originalSnapshot.activeConfig || originalSnapshot.activeConfig.levelName !== preflightConfig.levelName) {
        throw new Error('La configuration du monde a changé pendant la vérification ; redémarrage annulé.');
      }
      if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null
        || originalServer.status !== 'running' || originalServer.pid !== this.bedrockConsole.pid) throw new ServerNotReadyError();
      await this.setStep('stopping');
      await this.state.updateServer({ status: 'stopping', error: null });
      await this.bedrockConsole.stopForRestart(this.stopTimeoutMs, signal);
      if (this.bedrockConsole.isRunning) throw new Error('L’arrêt de Bedrock n’a pas été confirmé ; redémarrage annulé.');
      await this.state.updateServer({
        status: 'stopped',
        pid: null,
        startedAt: null,
        error: null,
        playersOnline: 0,
        cpuPercent: null,
        memoryBytes: null,
        metricsUpdatedAt: null,
      });
      throwIfAborted(signal);
      await this.runExistingStart(signal, undefined, binaryPath);
      const server = this.state.getSnapshot().server;
      if (!this.bedrockConsole.isReady || this.bedrockConsole.pid === null || server.status !== 'running' || server.pid !== this.bedrockConsole.pid) {
        throw new Error('Bedrock n’a pas confirmé son redémarrage ou a quitté pendant la finalisation.');
      }
    } catch (error) {
      const message = (error as Error).message || 'Échec du redémarrage Bedrock.';
      const snapshot = this.state.getSnapshot();
      const failedStep = snapshot.pipeline.step;
      await this.state.updatePipeline({ status: 'failed', step: failedStep === 'failed' ? 'stopping' : failedStep, error: message }).catch(() => undefined);
      const running = this.bedrockConsole.isRunning;
      const ready = this.bedrockConsole.isReady;
      await this.state.updateServer({
        // A preflight failure can leave the original server online; report that
        // honestly instead of claiming it stopped or restarted.
        status: ready ? 'running' : 'failed',
        pid: running ? this.bedrockConsole.pid : null,
        startedAt: running ? snapshot.server.startedAt : null,
        playersOnline: running ? this.bedrockConsole.onlinePlayersCount : 0,
        cpuPercent: running ? snapshot.server.cpuPercent : null,
        memoryBytes: running ? snapshot.server.memoryBytes : null,
        metricsUpdatedAt: running ? snapshot.server.metricsUpdatedAt : null,
        error: message,
      }).catch(() => undefined);
      throw error;
    }
  }

  private async runExistingStart(
    signal: AbortSignal,
    requestedConfiguration?: DeployConfiguration,
    preparedBinaryPath?: string,
  ): Promise<void> {
    let attemptedStart = false;
    const currentConfig = this.state.getSnapshot().activeConfig;
    try {
      if (!currentConfig) throw new ServerNotInstalledError();
      if (this.bedrockConsole.isRunning) throw new Error('bedrock_server est déjà en cours d’exécution.');
      if (requestedConfiguration && requestedConfiguration.version !== currentConfig.version) {
        throw new ConfigurationError('Le démarrage direct exige la version BDS déjà installée ; un changement de version nécessite un déploiement.');
      }
      const configuration = requestedConfiguration ?? currentConfig;

      throwIfAborted(signal);
      let binaryPath: string;
      if (preparedBinaryPath) {
        binaryPath = preparedBinaryPath;
        await assertNoSymlinkInPath(path.dirname(this.serverDirectory));
        const directoryInfo = await lstat(this.serverDirectory).catch(() => null);
        const binaryInfo = await lstat(binaryPath).catch(() => null);
        if (!directoryInfo?.isDirectory() || directoryInfo.isSymbolicLink()) {
          throw new Error('Le dossier du serveur est absent ou est un lien symbolique ; démarrage refusé.');
        }
        if (!binaryInfo?.isFile() || binaryInfo.isSymbolicLink() || (binaryInfo.mode & 0o111) === 0) {
          throw new ServerNotInstalledError();
        }
      } else {
        await this.setStep('preflight');
        binaryPath = await this.prepareExistingBinary(signal);
      }

      // Recheck after stopping for restart as well: an external writer may have
      // changed the selection during graceful shutdown. This still cannot lock
      // against uncooperative writers racing the eventual spawn.
      if (preparedBinaryPath && !requestedConfiguration) {
        await assertCurrentWorldConfiguration(this.serverDirectory, configuration.levelName);
        await assertConfiguredWorldTree(this.serverDirectory, configuration.levelName);
      }
      if (requestedConfiguration) {
        await this.setStep('writing_config');
        throwIfAborted(signal);
        await writeBedrockConfiguration(this.serverDirectory, currentConfig, { preserveExisting: true });
        await updateBedrockConfiguration(this.serverDirectory, currentConfig, configuration);
        await this.state.setActiveConfig(configuration);
      }

      throwIfAborted(signal);
      await this.setStep('starting');
      attemptedStart = true;
      await this.state.updateServer({
        status: 'starting', pid: null, startedAt: null, error: null,
        playersOnline: 0, cpuPercent: null, memoryBytes: null, metricsUpdatedAt: null,
      });
      await this.bedrockConsole.start({
        binaryPath,
        workingDirectory: this.serverDirectory,
        libraryDirectories: this.runtimeDependencies.libraryDirectories(),
        timeoutMs: this.startTimeoutMs,
        signal,
        onEulaPrompt: () => {
          void this.state.setEulaVerification('prompt_accepted').catch((error) => {
            console.error(`[start] Could not persist EULA prompt result: ${(error as Error).message}`);
          });
        },
      });

      throwIfAborted(signal);
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server a quitté avant de confirmer son démarrage.');
      if (this.state.getSnapshot().verification.eula === 'unverified') {
        await this.state.setEulaVerification('no_prompt_observed');
      }
      await this.state.updateServer({
        status: 'running',
        pid: this.bedrockConsole.pid,
        startedAt: new Date().toISOString(),
        playersOnline: this.bedrockConsole.onlinePlayersCount,
        error: null,
      });
      if (this.worldManager) {
        await this.worldManager.markUsedByConfiguration(configuration).catch((error) => {
          console.warn(`[worlds] Could not update last-used metadata: ${(error as Error).message}`);
        });
      }
      await this.state.updatePipeline({ status: 'idle', step: 'running', error: null });
      if (!this.bedrockConsole.isReady) throw new Error('bedrock_server a quitté pendant la finalisation du démarrage.');
    } catch (error) {
      const message = (error as Error).message || 'Erreur inconnue pendant le démarrage de Bedrock.';
      if (this.bedrockConsole.isRunning && (signal.aborted || (attemptedStart && !this.bedrockConsole.isReady))) {
        await this.bedrockConsole.stop(this.stopTimeoutMs).catch((stopError) => {
          console.error(`[start] Bedrock shutdown after failed startup failed: ${(stopError as Error).message}`);
        });
      }
      await this.state.updatePipeline({
        status: 'failed',
        step: signal.aborted ? 'failed' : (attemptedStart ? 'starting' : 'preflight'),
        error: message,
      }).catch(() => undefined);
      const stillRunning = this.bedrockConsole.isRunning;
      await this.state.updateServer({
        status: stillRunning ? 'failed' : (attemptedStart ? 'failed' : 'stopped'),
        pid: stillRunning ? this.bedrockConsole.pid : null,
        startedAt: stillRunning ? this.state.getSnapshot().server.startedAt : null,
        playersOnline: stillRunning ? this.bedrockConsole.onlinePlayersCount : 0,
        cpuPercent: stillRunning ? this.state.getSnapshot().server.cpuPercent : null,
        memoryBytes: stillRunning ? this.state.getSnapshot().server.memoryBytes : null,
        metricsUpdatedAt: stillRunning ? this.state.getSnapshot().server.metricsUpdatedAt : null,
        error: message,
      }).catch(() => undefined);
      // Manual and scheduled restarts must receive the actual startup failure.
      // The detached startExisting caller already handles rejected promises.
      throw error;
    }
  }

  private async setStep(step: PipelineStep): Promise<void> {
    await this.state.updatePipeline({ status: 'running', step, error: null });
  }

  private readTimeout(variable: string, fallback: number): number {
    const candidate = Number(process.env[variable]);
    return Number.isSafeInteger(candidate) && candidate >= 1000 ? candidate : fallback;
  }
}
