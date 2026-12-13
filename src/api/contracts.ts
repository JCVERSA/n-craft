import type { MonitoringSnapshot } from '../monitoring.ts';
import type {
  AuditEvent, ChatbotSnapshot, ConsoleLog, DeployConfiguration, ManagedPlayer, ManagedWorld,
  PersistentPanelState, PlayitSetupSnapshot, PortwarpLoginSnapshot, RecoverySnapshot,
  ScheduledRestartSnapshot, SnapshotManagerSnapshot, SystemPreflight, TunnelProvider, VersionEntry,
} from '../types/backend.ts';

export interface StatusResponse {
  state: PersistentPanelState;
  tunnelProvider: TunnelProvider;
  playitSetup: PlayitSetupSnapshot;
  portwarpSetup: PortwarpLoginSnapshot;
  system: SystemPreflight;
  serverDirectory: string;
  deployBusy: boolean;
  lifecycleBusy?: boolean;
  worldSwitchRecoveryRequired?: boolean;
  scheduler: ScheduledRestartSnapshot;
  chatbot: ChatbotSnapshot;
  snapshots: SnapshotManagerSnapshot;
  recovery: RecoverySnapshot;
  monitoring: MonitoringSnapshot;
}
export type PublicVersion = Omit<VersionEntry, 'downloadUrl'>;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Object expected.');
  return value as Record<string, unknown>;
}
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid response.');
}
const text = (value: unknown): value is string => typeof value === 'string';
const nullableText = (value: unknown): boolean => value === null || text(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nullableNumber = (value: unknown): boolean => value === null || finite(value);
const oneOf = (value: unknown, values: readonly string[]): boolean => text(value) && values.includes(value);
const strings = (value: unknown): boolean => Array.isArray(value) && value.every(text);

function validateConfiguration(value: unknown): asserts value is DeployConfiguration {
  const config = object(value);
  check(text(config.version) && text(config.serverName) && text(config.levelName) && text(config.seed));
  check(oneOf(config.gamemode, ['survival', 'creative', 'adventure']));
  check(oneOf(config.difficulty, ['peaceful', 'easy', 'normal', 'hard']));
  check(finite(config.maxPlayers) && finite(config.viewDistance) && strings(config.adminXuids));
  check(typeof config.allowCheats === 'boolean' && typeof config.eulaAccepted === 'boolean');
}

/** Validate the lifecycle and configuration fields used by the live UI and socket. */
export function parsePanelState(value: unknown): PersistentPanelState {
  const state = object(value);
  check(state.schemaVersion === 1);
  const pipeline = object(state.pipeline);
  check(oneOf(pipeline.status, ['idle', 'running', 'failed']));
  check(oneOf(pipeline.step, ['idle', 'preflight', 'downloading', 'extracting', 'stopping', 'updating_files', 'writing_config', 'accepting_eula', 'starting', 'running', 'failed']));
  check(nullableText(pipeline.error) && text(pipeline.updatedAt));
  const server = object(state.server);
  check(oneOf(server.status, ['stopped', 'stopping', 'starting', 'running', 'failed']));
  check(nullableNumber(server.pid) && nullableText(server.startedAt) && typeof server.desiredRunning === 'boolean');
  check(nullableText(server.error) && nullableNumber(server.playersOnline) && nullableNumber(server.cpuPercent)
    && nullableNumber(server.memoryBytes) && nullableText(server.metricsUpdatedAt));
  const tunnelStatuses: Record<string, string[]> = {
    playit: ['starting', 'waiting_for_secret', 'claim_pending', 'running', 'address_not_detected', 'configuration_missing', 'failed', 'exited'],
    portwarp: ['starting', 'client_missing', 'authentication_required', 'awaiting_approval', 'tunnel_missing', 'tunnel_misconfigured', 'connecting', 'running', 'failed'],
    localtonet: ['starting', 'running', 'address_not_detected', 'configuration_missing', 'failed', 'exited'],
  };
  for (const [name, statuses] of Object.entries(tunnelStatuses)) {
    const tunnel = object(state[name]);
    check(oneOf(tunnel.status, statuses) && nullableText(tunnel.address) && nullableText(tunnel.error));
    check(nullableText(tunnel.startedAt) && nullableText(tunnel.addressDetectedAt));
  }
  const portwarp = object(state.portwarp);
  check(text(portwarp.tunnelName) && nullableNumber(portwarp.localPort) && nullableNumber(portwarp.publicPort));
  if (state.activeConfig !== null) validateConfiguration(state.activeConfig);
  const verification = object(state.verification);
  check(oneOf(verification.eula, ['unverified', 'prompt_accepted', 'no_prompt_observed'])
    && verification.operatorPersistence === 'unverified' && (verification.onlineMode === null || typeof verification.onlineMode === 'boolean'));
  return value as PersistentPanelState;
}

/** A restart is successful only when the server returned a confirmed live state. */
export function parseRestartResult(value: unknown): { restarted: true; state: PersistentPanelState } {
  const result = object(value);
  check(result.restarted === true);
  const state = parsePanelState(result.state);
  check(state.server.status === 'running' && typeof state.server.pid === 'number' && Number.isSafeInteger(state.server.pid) && state.server.pid > 0);
  return { restarted: true, state };
}

/** A world preflight is only a read-only validation, never proof of loading. */
export function parseResumePreflight(value: unknown): { world: { id: string; name: string; version: string }; validated: true; loaded: false; mode: 'validation-only' } {
  const result = object(value);
  const world = object(result.world);
  check(result.validated === true && result.loaded === false && result.mode === 'validation-only');
  check(text(world.id) && text(world.name) && text(world.version));
  return { world: { id: world.id as string, name: world.name as string, version: world.version as string }, validated: true, loaded: false, mode: 'validation-only' };
}

/** A selected configuration and startup line do not establish loaded-world identity. */
export function parseWorldSwitchResult(value: unknown): { world: { id: string; name: string; version: string } } {
  const result = object(value);
  const world = object(result.world);
  check(result.configurationApplied === true && result.startupConfirmed === true && result.worldIdentityVerified === false);
  check(text(world.id) && text(world.name) && text(world.version));
  return { world: { id: world.id as string, name: world.name as string, version: world.version as string } };
}

export function parseWorldSwitchRecoveryResult(value: unknown): { recovered: true; serverStarted: false } {
  const result = object(value);
  check(result.recovered === true && result.serverStarted === false);
  return { recovered: true, serverStarted: false };
}

/** Reject malformed status payloads instead of fabricating offline/empty values. */
export function parseStatusResponse(value: unknown): StatusResponse {
  const result = object(value);
  parsePanelState(result.state);
  check(oneOf(result.tunnelProvider, ['portwarp', 'localtonet', 'playit']));
  check(text(result.serverDirectory) && typeof result.deployBusy === 'boolean'
    && (result.lifecycleBusy === undefined || typeof result.lifecycleBusy === 'boolean')
    && (result.worldSwitchRecoveryRequired === undefined || typeof result.worldSwitchRecoveryRequired === 'boolean')
    && (result.lifecycleBusy !== true || result.deployBusy === true)
    && (result.worldSwitchRecoveryRequired !== true || (typeof result.lifecycleBusy === 'boolean' && result.deployBusy === true)));
  const playitSetup = object(result.playitSetup);
  check(oneOf(playitSetup.phase, ['starting', 'waiting_for_secret', 'claim_pending', 'configured', 'failed'])
    && nullableText(playitSetup.error) && nullableText(playitSetup.claimUrl));
  const portwarpSetup = object(result.portwarpSetup);
  check(oneOf(portwarpSetup.phase, ['idle', 'starting', 'waiting_for_approval', 'authenticated', 'failed'])
    && nullableText(portwarpSetup.error) && nullableText(portwarpSetup.verificationUrl) && nullableText(portwarpSetup.userCode));
  const system = object(result.system);
  check(text(system.checkedAt) && text(system.platform) && text(system.arch) && text(system.nodeVersion));
  check(nullableText(system.glibcVersion) && strings(system.warnings) && typeof system.deployReady === 'boolean');
  for (const name of ['glibc', 'libcurl', 'legacyOpenSsl', 'portwarpBinary', 'localtonetBinary', 'playitBinary', 'playitCliBinary', 'bedrockBinary']) {
    const systemCheck = object(system[name]);
    check(typeof systemCheck.ok === 'boolean' && text(systemCheck.detail));
  }
  for (const name of ['memoryLimitBytes', 'diskFreeBytes', 'dataDiskFreeBytes', 'serverDiskFreeBytes']) check(nullableNumber(system[name]));
  for (const name of ['memoryRequirementBytes', 'dataDiskRequiredBytes', 'serverDiskRequiredBytes']) check(finite(system[name]));
  check(typeof system.memoryWarning === 'boolean' && typeof system.diskWarning === 'boolean');
  check(system.sharedDiskVolume === null || typeof system.sharedDiskVolume === 'boolean');
  const snapshots = object(result.snapshots);
  const snapshotSettings = object(snapshots.settings);
  check(typeof snapshotSettings.enabled === 'boolean' && finite(snapshotSettings.intervalHours)
    && finite(snapshotSettings.retentionPerWorld) && finite(snapshotSettings.maxStorageBytes)
    && nullableText(snapshotSettings.nextRunAt) && nullableText(snapshotSettings.lastRunAt) && nullableText(snapshotSettings.lastError));
  check(Array.isArray(snapshots.snapshots) && finite(snapshots.storageUsedBytes) && nullableNumber(snapshots.diskFreeBytes)
    && typeof snapshots.diskWarning === 'boolean');
  for (const entry of snapshots.snapshots) {
    const snapshot = object(entry);
    check(text(snapshot.id) && text(snapshot.worldId) && text(snapshot.worldName) && text(snapshot.createdAt)
      && oneOf(snapshot.reason, ['manual', 'scheduled', 'before-deploy', 'before-restore']) && finite(snapshot.sizeBytes));
  }
  const recovery = object(result.recovery);
  const recoverySettings = object(recovery.settings);
  check(typeof recoverySettings.restartAfterCrash === 'boolean' && typeof recoverySettings.startAfterPanelRestart === 'boolean'
    && finite(recoverySettings.maxAttempts) && finite(recoverySettings.delaySeconds));
  check(oneOf(recovery.phase, ['idle', 'waiting', 'starting', 'exhausted']) && finite(recovery.attempts)
    && nullableText(recovery.nextAttemptAt) && nullableText(recovery.lastError) && typeof recovery.startupPending === 'boolean');
  const monitoring = object(result.monitoring);
  const monitoringSettings = object(monitoring.settings);
  check(finite(monitoringSettings.lowDiskBytes) && finite(monitoringSettings.highCpuPercent) && finite(monitoringSettings.highMemoryBytes));
  check(Array.isArray(monitoring.alerts) && Array.isArray(monitoring.samples));
  for (const item of monitoring.alerts) {
    const alert = object(item);
    check(text(alert.id) && text(alert.title) && text(alert.detail) && text(alert.since) && oneOf(alert.severity, ['warning', 'error']));
  }
  for (const item of monitoring.samples) {
    const sample = object(item);
    check(text(sample.timestamp) && nullableNumber(sample.cpuPercent) && nullableNumber(sample.memoryBytes)
      && nullableNumber(sample.playersOnline) && nullableNumber(sample.dataDiskFreeBytes) && nullableNumber(sample.serverDiskFreeBytes));
  }
  const scheduler = object(result.scheduler);
  check(typeof scheduler.enabled === 'boolean' && text(scheduler.time) && text(scheduler.timeZone) && finite(scheduler.warningMinutes)
    && nullableText(scheduler.nextRestartAt) && nullableNumber(scheduler.countdownSeconds) && nullableText(scheduler.error)
    && oneOf(scheduler.phase, ['idle', 'countdown', 'restarting', 'failed']));
  const chatbot = object(result.chatbot);
  check(oneOf(chatbot.status, ['server_stopped', 'unsupported_build', 'ai_not_configured', 'not_linked', 'linking', 'awaiting_approval', 'connecting', 'online', 'linked', 'reconnecting', 'reauth_required', 'account_operator', 'failed'])
    && text(chatbot.message) && nullableText(chatbot.build) && nullableText(chatbot.clientVersion) && nullableNumber(chatbot.protocolVersion)
    && text(chatbot.protocolNote) && finite(chatbot.dailyLimit) && finite(chatbot.dailyUsed));
  for (const name of ['serverOnline', 'protocolSupported', 'protocolTested', 'accountLinked', 'userActionPending', 'canLink', 'geminiConfigured', 'nvidiaConfigured', 'occupiesPlayerSlot']) {
    check(typeof chatbot[name] === 'boolean');
  }
  if (chatbot.deviceCode !== null) {
    const code = object(chatbot.deviceCode);
    check(text(code.verificationUrl) && text(code.userCode) && text(code.expiresAt));
  }
  return value as StatusResponse;
}

export function parseWorld(value: unknown): ManagedWorld {
  const world = object(value);
  check(text(world.id) && text(world.name) && text(world.folder) && nullableText(world.version) && nullableText(world.seed));
  check(oneOf(world.source, ['created', 'imported', 'legacy']));
  check(oneOf(world.status, ['ready', 'pending', 'missing', 'unassigned', 'unsafe']));
  check(text(world.createdAt) && text(world.updatedAt) && nullableText(world.lastUsedAt) && nullableText(world.lastModifiedAt));
  check(nullableNumber(world.sizeBytes));
  if (world.configuration !== null) validateConfiguration(world.configuration);
  return value as ManagedWorld;
}

export function parseWorldList(value: unknown): { worlds: ManagedWorld[] } {
  const result = object(value);
  check(Array.isArray(result.worlds));
  return { worlds: result.worlds.map(parseWorld) };
}

export function parseVersionList(value: unknown): { versions: PublicVersion[] } {
  const result = object(value);
  check(Array.isArray(result.versions));
  for (const item of result.versions) {
    const version = object(item);
    check(text(version.version) && text(version.clientVersion) && text(version.label) && nullableText(version.releaseDate));
    check(oneOf(version.channel, ['stable', 'preview']));
  }
  return value as { versions: PublicVersion[] };
}

export function parsePlayerList(value: unknown): { players: ManagedPlayer[]; admins: string[] } {
  const result = object(value);
  check(Array.isArray(result.players) && strings(result.admins));
  for (const item of result.players) {
    const player = object(item);
    check(text(player.id) && text(player.name) && nullableText(player.xuid) && typeof player.online === 'boolean');
    check(text(player.firstSeenAt) && text(player.lastSeenAt));
  }
  return value as { players: ManagedPlayer[]; admins: string[] };
}

/** Admin-only audit responses are validated before they enter the dashboard. */
export function parseAuditList(value: unknown): { events: AuditEvent[] } {
  const result = object(value);
  check(Array.isArray(result.events));
  for (const item of result.events) {
    const event = object(item);
    check(text(event.id) && text(event.timestamp) && !Number.isNaN(Date.parse(event.timestamp))
      && text(event.actor) && text(event.action) && text(event.detail)
      && oneOf(event.role, ['owner', 'admin', 'operator', 'viewer']));
  }
  return value as { events: AuditEvent[] };
}

export function parseConsoleLog(value: unknown): ConsoleLog {
  const line = object(value);
  check(text(line.id) && text(line.timestamp) && text(line.tag) && text(line.message));
  check(oneOf(line.level, ['info', 'warn', 'error', 'success', 'exec']));
  return value as ConsoleLog;
}
