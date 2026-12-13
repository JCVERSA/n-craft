export type GameMode = 'survival' | 'creative' | 'adventure';
export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard';

export type VersionChannel = 'stable' | 'preview';

export interface VersionEntry {
  /** Exact Bedrock Dedicated Server build identifier. */
  version: string;
  /** Matching Bedrock client version shown in the release history. */
  clientVersion: string;
  channel: VersionChannel;
  label: string;
  downloadUrl: string;
  releaseDate: string | null;
}

export type WorldSource = 'created' | 'imported' | 'legacy';
export type WorldAvailability = 'ready' | 'pending' | 'missing' | 'unassigned' | 'unsafe';

export interface ManagedWorld {
  id: string;
  /** Friendly name shown in the manager; never used as a filesystem path. */
  name: string;
  /** Private folder name beneath BEDROCK_SERVER_DIR/worlds. */
  folder: string;
  /** Exact BDS build assigned to this world, null until an operator assigns it. */
  version: string | null;
  /** Configured generation seed; null means unknown (for imported/legacy worlds). */
  seed: string | null;
  configuration: DeployConfiguration | null;
  source: WorldSource;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  status: WorldAvailability;
  sizeBytes: number | null;
  lastModifiedAt: string | null;
}

export type WorldSelection =
  | { mode: 'existing'; id: string }
  | { mode: 'new'; name: string };

/** A complete, validated deployment request. Never contains a download URL. */
export interface DeployConfiguration {
  version: string;
  serverName: string;
  levelName: string;
  gamemode: GameMode;
  difficulty: Difficulty;
  maxPlayers: number;
  adminXuids: string[];
  seed: string;
  viewDistance: number;
  allowCheats: boolean;
  /** Explicit operator confirmation of Mojang's EULA before automatic prompt handling. */
  eulaAccepted: boolean;
}

export type PipelineStep =
  | 'idle'
  | 'preflight'
  | 'downloading'
  | 'extracting'
  | 'stopping'
  | 'updating_files'
  | 'writing_config'
  | 'accepting_eula'
  | 'starting'
  | 'running'
  | 'failed';

export type PipelineStatus = 'idle' | 'running' | 'failed';
export type ScheduledRestartPhase = 'idle' | 'countdown' | 'restarting' | 'failed';
export interface ScheduledRestartSnapshot {
  enabled: boolean;
  time: string;
  timeZone: string;
  warningMinutes: number;
  nextRestartAt: string | null;
  phase: ScheduledRestartPhase;
  countdownSeconds: number | null;
  error: string | null;
}
export type ServerLifecycle = 'stopped' | 'stopping' | 'starting' | 'running' | 'failed';
export type TunnelProvider = 'portwarp' | 'localtonet' | 'playit';

/** Non-secret, restart-required settings editable only by an administrator. Null removes an override. */
export interface RuntimeSettingsPatch {
  provider?: TunnelProvider | null;
  restartEnabled?: boolean | null;
  restartTime?: string | null;
  restartTimeZone?: string | null;
  restartWarningMinutes?: number | null;
}
export interface RuntimeSettingsSnapshot {
  active: { [K in keyof Required<RuntimeSettingsPatch>]: NonNullable<Required<RuntimeSettingsPatch>[K]> };
  stored: { [K in keyof Required<RuntimeSettingsPatch>]: NonNullable<Required<RuntimeSettingsPatch>[K]> | null } | null;
  externallyConfigured: string[];
  /** Keys whose .env value changed since the dashboard override was saved. */
  conflicts: string[];
  editable: boolean;
  error: string | null;
}

export interface AdvancedBedrockPatch {
  tickDistance?: number;
  playerIdleTimeout?: number;
  compressionThreshold?: number;
  texturePackRequired?: boolean;
}
export interface AdvancedBedrockSnapshot {
  available: boolean;
  values: { [K in keyof Required<AdvancedBedrockPatch>]: Required<AdvancedBedrockPatch>[K] | null } | null;
  writable: Array<keyof AdvancedBedrockPatch>;
  issues: string[];
}
export type PortwarpLifecycle =
  | 'starting'
  | 'client_missing'
  | 'authentication_required'
  | 'awaiting_approval'
  | 'tunnel_missing'
  | 'tunnel_misconfigured'
  | 'connecting'
  | 'running'
  | 'failed';
export type PortwarpLoginPhase = 'idle' | 'starting' | 'waiting_for_approval' | 'authenticated' | 'failed';

/** Device code is exposed only to the authenticated dashboard and kept in memory. */
export interface PortwarpLoginSnapshot {
  phase: PortwarpLoginPhase;
  verificationUrl: string | null;
  userCode: string | null;
  error: string | null;
}

export interface PortwarpState {
  status: PortwarpLifecycle;
  address: string | null;
  error: string | null;
  tunnelName: string;
  localPort: number | null;
  publicPort: number | null;
  startedAt: string | null;
  addressDetectedAt: string | null;
}

export type LocaltonetLifecycle =
  | 'starting'
  | 'running'
  | 'address_not_detected'
  | 'configuration_missing'
  | 'failed'
  | 'exited';
export interface LocaltonetState {
  status: LocaltonetLifecycle;
  address: string | null;
  error: string | null;
  startedAt: string | null;
  addressDetectedAt: string | null;
}
export type PlayitLifecycle =
  | 'starting'
  | 'waiting_for_secret'
  | 'claim_pending'
  | 'running'
  | 'address_not_detected'
  | 'configuration_missing'
  | 'failed'
  | 'exited';

export type PlayitSetupPhase = 'starting' | 'waiting_for_secret' | 'claim_pending' | 'configured' | 'failed';

/** Ephemeral, authenticated dashboard data. The one-time claim URL is never persisted. */
export interface PlayitSetupSnapshot {
  phase: PlayitSetupPhase;
  claimUrl: string | null;
  error: string | null;
}

export interface PersistentPanelState {
  schemaVersion: 1;
  pipeline: {
    status: PipelineStatus;
    step: PipelineStep;
    error: string | null;
    updatedAt: string;
  };
  server: {
    status: ServerLifecycle;
    pid: number | null;
    startedAt: string | null;
    /** True when the operator expects Bedrock to return after a crash or panel restart. */
    desiredRunning: boolean;
    error: string | null;
    playersOnline: number | null;
    cpuPercent: number | null;
    memoryBytes: number | null;
    metricsUpdatedAt: string | null;
  };
  playit: {
    status: PlayitLifecycle;
    address: string | null;
    error: string | null;
    startedAt: string | null;
    addressDetectedAt: string | null;
  };
  portwarp: PortwarpState;
  localtonet: LocaltonetState;
  activeConfig: DeployConfiguration | null;
  verification: {
    eula: 'unverified' | 'prompt_accepted' | 'no_prompt_observed';
    operatorPersistence: 'unverified';
    /** Runtime authentication mode is not independently verified. */
    onlineMode: boolean | null;
  };
}

export type LogLevel = 'info' | 'warn' | 'error' | 'success' | 'exec';

export interface ConsoleLog {
  id: string;
  timestamp: string;
  tag: string;
  message: string;
  level: LogLevel;
}

export interface SystemCheck {
  ok: boolean;
  detail: string;
}

export interface SystemPreflight {
  checkedAt: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  glibcVersion: string | null;
  glibc: SystemCheck;
  libcurl: SystemCheck;
  legacyOpenSsl: SystemCheck;
  memoryLimitBytes: number | null;
  memoryRequirementBytes: number;
  memoryWarning: boolean;
  diskFreeBytes: number | null;
  dataDiskFreeBytes: number | null;
  serverDiskFreeBytes: number | null;
  dataDiskRequiredBytes: number;
  serverDiskRequiredBytes: number;
  sharedDiskVolume: boolean | null;
  diskWarning: boolean;
  portwarpBinary: SystemCheck;
  localtonetBinary: SystemCheck;
  playitBinary: SystemCheck;
  playitCliBinary: SystemCheck;
  bedrockBinary: SystemCheck;
  deployReady: boolean;
  warnings: string[];
}

export type ChatbotLifecycle =
  | 'server_stopped'
  | 'unsupported_build'
  | 'ai_not_configured'
  | 'not_linked'
  | 'linking'
  | 'awaiting_approval'
  | 'connecting'
  | 'online'
  | 'linked'
  | 'reconnecting'
  | 'reauth_required'
  | 'account_operator'
  | 'failed';

export interface ChatbotSnapshot {
  status: ChatbotLifecycle;
  /** Safe, fixed explanatory text. Never contains account names or provider errors. */
  message: string;
  serverOnline: boolean;
  build: string | null;
  clientVersion: string | null;
  protocolVersion: number | null;
  protocolSupported: boolean;
  protocolTested: boolean;
  protocolNote: string;
  accountLinked: boolean;
  userActionPending: boolean;
  canLink: boolean;
  geminiConfigured: boolean;
  nvidiaConfigured: boolean;
  dailyLimit: number;
  dailyUsed: number;
  deviceCode: {
    verificationUrl: string;
    userCode: string;
    expiresAt: string;
  } | null;
  occupiesPlayerSlot: boolean;
}

export type PanelRole = 'owner' | 'admin' | 'operator' | 'viewer';

export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
  role: PanelRole | null;
  username: string | null;
}

export interface PanelUserSummary {
  id: string;
  username: string;
  role: Exclude<PanelRole, 'owner'>;
  createdAt: string;
}

export interface ManagedPlayer {
  id: string;
  xuid: string | null;
  name: string;
  online: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type BedrockPackKind = 'resource' | 'behavior';
export type BedrockPackVersion = [number, number, number];
export type BedrockPackDependency =
  | { type: 'pack'; uuid: string; version: BedrockPackVersion }
  | { type: 'module'; moduleName: string; version: string };

export interface ManagedBedrockPack {
  uuid: string;
  name: string;
  description: string;
  kind: BedrockPackKind;
  version: BedrockPackVersion;
  dependencies: BedrockPackDependency[];
  active: boolean;
}

export interface WorldBedrockPacksSnapshot {
  worldId: string;
  worldName: string;
  packs: ManagedBedrockPack[];
}

export type SnapshotReason = 'manual' | 'scheduled' | 'before-deploy' | 'before-restore';

export interface WorldSnapshot {
  id: string;
  worldId: string;
  worldName: string;
  createdAt: string;
  reason: SnapshotReason;
  sizeBytes: number;
}

export interface SnapshotSettings {
  enabled: boolean;
  intervalHours: number;
  retentionPerWorld: number;
  maxStorageBytes: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
}

export interface SnapshotManagerSnapshot {
  settings: SnapshotSettings;
  snapshots: WorldSnapshot[];
  storageUsedBytes: number;
  diskFreeBytes: number | null;
  diskWarning: boolean;
}

export interface NetworkProbeResult {
  status: 'reachable' | 'unreachable' | 'server-stopped' | 'unconfigured';
  source: 'tunnel' | 'local' | null;
  target: string | null;
  latencyMs: number | null;
  serverName: string | null;
  checkedAt: string;
  message: string;
}

export interface RecoverySettings {
  restartAfterCrash: boolean;
  startAfterPanelRestart: boolean;
  maxAttempts: number;
  delaySeconds: number;
}

export interface RecoverySnapshot {
  settings: RecoverySettings;
  phase: 'idle' | 'waiting' | 'starting' | 'exhausted';
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  startupPending: boolean;
}

export interface MonitoringSettings {
  lowDiskBytes: number;
  highCpuPercent: number;
  highMemoryBytes: number;
}

export interface MonitoringSample {
  timestamp: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  playersOnline: number | null;
  dataDiskFreeBytes: number | null;
  serverDiskFreeBytes: number | null;
}

export interface OperationAlert {
  id: string;
  severity: 'warning' | 'error';
  title: string;
  detail: string;
  since: string;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  actor: string;
  role: PanelRole;
  action: string;
  detail: string;
}
