import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  DeployConfiguration,
  LocaltonetLifecycle,
  PersistentPanelState,
  PipelineStep,
  PipelineStatus,
  PlayitLifecycle,
  PortwarpLifecycle,
  ServerLifecycle,
} from './types/backend.ts';

function initialState(): PersistentPanelState {
  return {
    schemaVersion: 1,
    pipeline: {
      status: 'idle',
      step: 'idle',
      error: null,
      updatedAt: new Date().toISOString(),
    },
    server: {
      status: 'stopped',
      pid: null,
      startedAt: null,
      desiredRunning: false,
      error: null,
      playersOnline: null,
      cpuPercent: null,
      memoryBytes: null,
      metricsUpdatedAt: null,
    },
    playit: {
      status: 'starting',
      address: null,
      error: null,
      startedAt: null,
      addressDetectedAt: null,
    },
    portwarp: {
      status: 'starting',
      address: null,
      error: null,
      tunnelName: process.env.PORTWARP_TUNNEL_NAME?.trim() || 'Minecraft Bedrock',
      localPort: 19132,
      publicPort: null,
      startedAt: null,
      addressDetectedAt: null,
    },
    localtonet: {
      status: 'starting',
      address: null,
      error: null,
      startedAt: null,
      addressDetectedAt: null,
    },
    activeConfig: null,
    verification: {
      eula: 'unverified',
      operatorPersistence: 'unverified',
      onlineMode: null,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeState(value: unknown): PersistentPanelState {
  const base = initialState();
  if (!isRecord(value)) return base;

  const pipeline = isRecord(value.pipeline) ? value.pipeline : {};
  const server = isRecord(value.server) ? value.server : {};
  const playit = isRecord(value.playit) ? value.playit : {};
  const portwarp = isRecord(value.portwarp) ? value.portwarp : {};
  const localtonet = isRecord(value.localtonet) ? value.localtonet : {};
  const verification = isRecord(value.verification) ? value.verification : {};

  const pipelineStatus: PipelineStatus =
    pipeline.status === 'running' || pipeline.status === 'failed' ? pipeline.status : 'idle';
  const validSteps: PipelineStep[] = [
    'idle', 'preflight', 'downloading', 'extracting', 'stopping', 'updating_files',
    'writing_config', 'accepting_eula', 'starting', 'running', 'failed',
  ];
  const serverStatus: ServerLifecycle = [
    'stopped', 'stopping', 'starting', 'running', 'failed',
  ].includes(server.status as ServerLifecycle)
    ? (server.status as ServerLifecycle)
    : 'stopped';
  const playitStatuses: PlayitLifecycle[] = [
    'starting', 'waiting_for_secret', 'claim_pending', 'running', 'address_not_detected', 'configuration_missing', 'failed', 'exited',
  ];
  const localtonetStatuses: LocaltonetLifecycle[] = [
    'starting', 'running', 'address_not_detected', 'configuration_missing', 'failed', 'exited',
  ];
  const portwarpStatuses: PortwarpLifecycle[] = [
    'starting', 'client_missing', 'authentication_required', 'awaiting_approval', 'tunnel_missing',
    'tunnel_misconfigured', 'connecting', 'running', 'failed',
  ];

  const activeConfig = isRecord(value.activeConfig)
    ? (value.activeConfig as unknown as DeployConfiguration)
    : null;

  return {
    schemaVersion: 1,
    pipeline: {
      status: pipelineStatus,
      step: validSteps.includes(pipeline.step as PipelineStep) ? (pipeline.step as PipelineStep) : 'idle',
      error: typeof pipeline.error === 'string' ? pipeline.error : null,
      updatedAt: typeof pipeline.updatedAt === 'string' ? pipeline.updatedAt : base.pipeline.updatedAt,
    },
    server: {
      status: serverStatus,
      pid: typeof server.pid === 'number' ? server.pid : null,
      startedAt: typeof server.startedAt === 'string' ? server.startedAt : null,
      desiredRunning: server.desiredRunning === true,
      error: typeof server.error === 'string' ? server.error : null,
      playersOnline: typeof server.playersOnline === 'number' && Number.isFinite(server.playersOnline)
        ? Math.max(0, Math.floor(server.playersOnline))
        : null,
      cpuPercent: typeof server.cpuPercent === 'number' && Number.isFinite(server.cpuPercent)
        ? Math.max(0, Math.min(100, server.cpuPercent))
        : null,
      memoryBytes: typeof server.memoryBytes === 'number' && Number.isFinite(server.memoryBytes)
        ? Math.max(0, Math.floor(server.memoryBytes))
        : null,
      metricsUpdatedAt: typeof server.metricsUpdatedAt === 'string' ? server.metricsUpdatedAt : null,
    },
    playit: {
      status: playitStatuses.includes(playit.status as PlayitLifecycle)
        ? (playit.status as PlayitLifecycle)
        : 'starting',
      address: typeof playit.address === 'string' ? playit.address : null,
      error: typeof playit.error === 'string' ? playit.error : null,
      startedAt: typeof playit.startedAt === 'string' ? playit.startedAt : null,
      addressDetectedAt: typeof playit.addressDetectedAt === 'string' ? playit.addressDetectedAt : null,
    },
    portwarp: {
      status: portwarpStatuses.includes(portwarp.status as PortwarpLifecycle)
        ? (portwarp.status as PortwarpLifecycle)
        : 'starting',
      address: typeof portwarp.address === 'string' ? portwarp.address : null,
      error: typeof portwarp.error === 'string' ? portwarp.error : null,
      tunnelName: typeof portwarp.tunnelName === 'string' && portwarp.tunnelName.trim()
        ? portwarp.tunnelName
        : base.portwarp.tunnelName,
      localPort: typeof portwarp.localPort === 'number' && Number.isInteger(portwarp.localPort)
        ? Math.max(1, Math.min(65_535, portwarp.localPort))
        : 19_132,
      publicPort: typeof portwarp.publicPort === 'number' && Number.isInteger(portwarp.publicPort)
        ? Math.max(1, Math.min(65_535, portwarp.publicPort))
        : null,
      startedAt: typeof portwarp.startedAt === 'string' ? portwarp.startedAt : null,
      addressDetectedAt: typeof portwarp.addressDetectedAt === 'string' ? portwarp.addressDetectedAt : null,
    },
    localtonet: {
      status: localtonetStatuses.includes(localtonet.status as LocaltonetLifecycle)
        ? (localtonet.status as LocaltonetLifecycle)
        : 'starting',
      address: typeof localtonet.address === 'string' ? localtonet.address : null,
      error: typeof localtonet.error === 'string' ? localtonet.error : null,
      startedAt: typeof localtonet.startedAt === 'string' ? localtonet.startedAt : null,
      addressDetectedAt: typeof localtonet.addressDetectedAt === 'string' ? localtonet.addressDetectedAt : null,
    },
    activeConfig,
    verification: {
      eula: verification.eula === 'prompt_accepted' || verification.eula === 'no_prompt_observed'
        ? verification.eula
        : 'unverified',
      operatorPersistence: 'unverified',
      // Older state files hard-coded false even for preserved online-mode=true
      // configurations. Neither a saved value nor a file proves runtime mode.
      onlineMode: null,
    },
  };
}

/** JSON-file persistence with serialized, atomic replacements. */
export class StateStore extends EventEmitter {
  readonly filePath: string;
  private state: PersistentPanelState = initialState();
  private writeQueue: Promise<void> = Promise.resolve();
  private startupDesiredRunning = false;

  constructor(dataDirectory: string) {
    super();
    this.filePath = path.join(dataDirectory, 'state.json');
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const content = await readFile(this.filePath, 'utf8');
      this.state = normalizeState(JSON.parse(content) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[state] Could not read state.json; starting with safe defaults: ${(error as Error).message}`);
        const corruptPath = `${this.filePath}.corrupt-${Date.now()}`;
        await rename(this.filePath, corruptPath).catch(() => undefined);
        this.state = initialState();
      }
    }

    // A container restart normally kills its children, but a Node-only restart may
    // leave an orphan process. Do not present persisted state as proof of liveness.
    this.startupDesiredRunning = this.state.server.desiredRunning;
    this.state.server = {
      ...this.state.server,
      status: 'stopped',
      pid: null,
      startedAt: null,
      error: null,
      playersOnline: null,
      cpuPercent: null,
      memoryBytes: null,
      metricsUpdatedAt: null,
    };
    this.state.portwarp = {
      ...this.state.portwarp,
      status: 'starting',
      address: null,
      error: null,
      publicPort: null,
      startedAt: null,
      addressDetectedAt: null,
    };
    if (this.state.pipeline.status === 'running') {
      this.state.pipeline = {
        status: 'failed',
        step: this.state.pipeline.step === 'failed' ? 'preflight' : this.state.pipeline.step,
        error: 'Le panneau a redémarré pendant le déploiement ; le serveur enfant a été perdu.',
        updatedAt: new Date().toISOString(),
      };
    }
    await this.persist();
    this.emit('change', this.getSnapshot());
  }

  getSnapshot(): PersistentPanelState {
    return structuredClone(this.state);
  }

  shouldStartAfterPanelRestart(): boolean {
    return this.startupDesiredRunning;
  }

  async updatePipeline(patch: Partial<PersistentPanelState['pipeline']>): Promise<void> {
    await this.update(() => {
      this.state.pipeline = {
        ...this.state.pipeline,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async updateServer(patch: Partial<PersistentPanelState['server']>): Promise<void> {
    await this.update(() => {
      this.state.server = { ...this.state.server, ...patch };
    });
  }

  /**
   * Updates volatile live CPU/RAM metrics in memory and broadcasts them over
   * WebSocket without rewriting state.json on disk every sampling tick.
   */
  updateServerMetrics(
    patch: Pick<PersistentPanelState['server'], 'cpuPercent' | 'memoryBytes' | 'metricsUpdatedAt'>,
  ): void {
    this.state.server = { ...this.state.server, ...patch };
    this.emit('change', this.getSnapshot());
  }

  async updatePlayit(patch: Partial<PersistentPanelState['playit']>): Promise<void> {
    await this.update(() => {
      this.state.playit = { ...this.state.playit, ...patch };
    });
  }

  async updatePortwarp(patch: Partial<PersistentPanelState['portwarp']>): Promise<void> {
    await this.update(() => {
      this.state.portwarp = { ...this.state.portwarp, ...patch };
    });
  }

  async updateLocaltonet(patch: Partial<PersistentPanelState['localtonet']>): Promise<void> {
    await this.update(() => {
      this.state.localtonet = { ...this.state.localtonet, ...patch };
    });
  }

  async setActiveConfig(config: DeployConfiguration | null): Promise<void> {
    await this.update(() => {
      this.state.activeConfig = config ? structuredClone(config) : null;
    });
  }

  async setEulaVerification(value: PersistentPanelState['verification']['eula']): Promise<void> {
    await this.update(() => {
      this.state.verification = { ...this.state.verification, eula: value };
    });
  }

  async resetPipeline(): Promise<void> {
    await this.update(() => {
      this.state.pipeline = {
        status: 'idle',
        step: 'idle',
        error: null,
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private async update(mutator: () => void): Promise<void> {
    mutator();
    this.emit('change', this.getSnapshot());
    await this.persist();
  }

  private persist(): Promise<void> {
    const serialized = `${JSON.stringify(this.state, null, 2)}\n`;
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const write = this.writeQueue.then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      let created = false;
      try {
        const file = await open(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        created = true;
        try { await file.writeFile(serialized, 'utf8'); await file.sync(); } finally { await file.close(); }
        await rename(temporaryPath, this.filePath);
        created = false;
        // A later state update must not replace a durably committed world
        // selection with an unsynced inode after the switch journal is cleared.
        const directory = await open(path.dirname(this.filePath), constants.O_RDONLY | constants.O_DIRECTORY);
        try { await directory.sync(); } finally { await directory.close(); }
      } catch (error) {
        if (created) await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.writeQueue = write.catch((error) => {
      console.error(`[state] Failed to persist state.json: ${(error as Error).message}`);
    });
    return write;
  }
}
