import type {
  ActivityEvent,
  ConsoleLog,
  DemoAccount,
  DeployConfiguration,
  DiagnosticCheckItem,
  DiagnosticReportSummary,
  ManagedBedrockPack,
  ManagedPlayer,
  ManagedWorld,
  MonitoringSettings,
  PanelNotification,
  RecoverySettings,
  ScheduledRestartSettings,
  SnapshotSettings,
  TunnelSnapshot,
  WorldSnapshot,
} from '../types/panel.ts';
import type { BedrockMetricSample } from '../utils/metricHistory.ts';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export function createInitialDeployConfig(): DeployConfiguration {
  return {
    version: '1.21.130.4',
    serverName: 'Nebula Craft · Aetheria',
    levelName: 'AetheriaSurvival',
    gamemode: 'survival',
    difficulty: 'normal',
    maxPlayers: 10,
    adminXuids: ['2535412894129841', '2535461108341209'],
    seed: '-482910482716',
    viewDistance: 12,
    allowCheats: false,
    eulaAccepted: true,
    advanced: {
      tickDistance: 4,
      simulationDistance: 6,
      texturePackRequired: false,
      levelType: 'infinite',
      compressionThreshold: 1,
      playerIdleTimeoutMinutes: 30,
      allowListManaged: false,
    },
  };
}

export function createInitialWorlds(): ManagedWorld[] {
  const baseConfig = createInitialDeployConfig();
  return [
    {
      id: 'world-aetheria',
      name: 'Aetheria Survival',
      folder: 'AetheriaSurvival',
      version: '1.21.130.4',
      seed: '-482910482716',
      configuration: baseConfig,
      source: 'created',
      createdAt: '2026-01-16T14:20:00.000Z',
      updatedAt: '2026-02-20T09:15:00.000Z',
      lastUsedAt: '2026-02-22T18:40:00.000Z',
      status: 'ready',
      sizeBytes: 384 * MIB,
      lastModifiedAt: '2026-02-22T18:40:00.000Z',
      dbSizeBytes: 342 * MIB,
      packsSizeBytes: 42 * MIB,
      backupCount: 2,
    },
    {
      id: 'world-nether-hub',
      name: 'Crimson Spire SMP',
      folder: 'CrimsonSpireSMP',
      version: '1.21.130.4',
      seed: '771928374610',
      configuration: {
        ...baseConfig,
        serverName: 'Crimson Spire SMP',
        levelName: 'CrimsonSpireSMP',
        difficulty: 'hard',
        maxPlayers: 16,
        seed: '771928374610',
        viewDistance: 10,
      },
      source: 'imported',
      createdAt: '2025-12-03T11:05:00.000Z',
      updatedAt: '2026-02-14T21:10:00.000Z',
      lastUsedAt: '2026-02-14T21:10:00.000Z',
      status: 'ready',
      sizeBytes: 618 * MIB,
      lastModifiedAt: '2026-02-14T21:10:00.000Z',
      dbSizeBytes: 584 * MIB,
      packsSizeBytes: 34 * MIB,
      backupCount: 1,
    },
    {
      id: 'world-redstone-lab',
      name: 'Obsidian Redstone Lab',
      folder: 'ObsidianLab',
      version: '1.21.131.1',
      seed: '1048576902',
      configuration: {
        ...baseConfig,
        version: '1.21.131.1',
        serverName: 'Obsidian Redstone Lab',
        levelName: 'ObsidianLab',
        gamemode: 'creative',
        difficulty: 'peaceful',
        allowCheats: true,
        seed: '1048576902',
        advanced: {
          ...baseConfig.advanced,
          levelType: 'flat',
        },
      },
      source: 'created',
      createdAt: '2026-02-01T16:45:00.000Z',
      updatedAt: '2026-02-19T12:30:00.000Z',
      lastUsedAt: '2026-02-19T12:30:00.000Z',
      status: 'ready',
      sizeBytes: 92 * MIB,
      lastModifiedAt: '2026-02-19T12:30:00.000Z',
      dbSizeBytes: 86 * MIB,
      packsSizeBytes: 6 * MIB,
      backupCount: 1,
    },
    {
      id: 'world-legacy-archive',
      name: 'Old Valley Archive',
      folder: 'OldValleyLegacy',
      version: null,
      seed: null,
      configuration: null,
      source: 'legacy',
      createdAt: '2024-11-12T08:00:00.000Z',
      updatedAt: '2025-07-04T19:00:00.000Z',
      lastUsedAt: '2025-07-04T19:00:00.000Z',
      status: 'unassigned',
      sizeBytes: 248 * MIB,
      lastModifiedAt: '2025-07-04T19:00:00.000Z',
      dbSizeBytes: 248 * MIB,
      packsSizeBytes: 0,
      backupCount: 0,
    },
  ];
}

export function createInitialPacks(): ManagedBedrockPack[] {
  const coreResourceUuid = 'a4f8b920-6e44-4d58-9214-7183c02b1101';
  const coreBehaviorUuid = 'b8d21e44-3f10-4c9d-883a-119402e7a204';
  const shaderResourceUuid = 'c72019ba-914e-41f2-b871-9401df63e307';

  return [
    {
      uuid: coreResourceUuid,
      worldId: 'world-aetheria',
      name: 'Nebula Connected Textures',
      description: 'Clean glass borders, emissive ore outlines, and low-fire HUD tweaks.',
      kind: 'resource',
      version: [1, 4, 2],
      sizeBytes: 24 * MIB,
      dependencies: [],
      active: true,
    },
    {
      uuid: shaderResourceUuid,
      worldId: 'world-aetheria',
      name: 'Nether Twilight Skies',
      description: 'Atmosphere color grading and purple-tinted End/Nether fog skyboxes.',
      kind: 'resource',
      version: [2, 1, 0],
      sizeBytes: 18 * MIB,
      dependencies: [{ type: 'pack', uuid: coreResourceUuid, version: [1, 4, 2] }],
      active: true,
    },
    {
      uuid: coreBehaviorUuid,
      worldId: 'world-aetheria',
      name: 'One-Player Sleep & Gravestones',
      description: 'Skips night when one player sleeps and places timed coordinate tombstones.',
      kind: 'behavior',
      version: [1, 2, 0],
      sizeBytes: 3 * MIB,
      dependencies: [{ type: 'module', moduleName: '@minecraft/server', version: '1.14.0' }],
      active: true,
    },
    {
      uuid: 'd9e41022-82c1-44e0-9f02-662018fa4491',
      worldId: 'world-aetheria',
      name: 'Mob Head Drops',
      description: 'Lightweight loot table extension adding rare decorative mob trophies.',
      kind: 'behavior',
      version: [1, 0, 5],
      sizeBytes: 1 * MIB,
      dependencies: [],
      active: false,
    },
    {
      uuid: 'e12c8841-109b-4b1e-a552-772190cd5510',
      worldId: 'world-nether-hub',
      name: 'Waystone Portals Pack',
      description: 'Adds craftable lodestone warp anchors linked via Script API.',
      kind: 'behavior',
      version: [1, 3, 1],
      sizeBytes: 14 * MIB,
      dependencies: [{ type: 'module', moduleName: '@minecraft/server', version: '1.14.0' }],
      active: true,
    },
    {
      uuid: 'f55013ac-4490-4a81-810e-558901ab7823',
      worldId: 'world-nether-hub',
      name: 'Waystone Textures',
      description: 'Custom block models and purple runes for Waystone Portals.',
      kind: 'resource',
      version: [1, 3, 1],
      sizeBytes: 20 * MIB,
      dependencies: [],
      active: true,
    },
    {
      uuid: 'a0192837-5541-4932-8871-991029384756',
      worldId: 'world-redstone-lab',
      name: 'Redstone Signal Display',
      description: 'Shows signal strength overlays on dust, comparators, and repeaters.',
      kind: 'resource',
      version: [1, 1, 0],
      sizeBytes: 6 * MIB,
      dependencies: [],
      active: true,
    },
  ];
}

function recentIso(daysAgo: number, hourUtc: number, minuteUtc = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return d.toISOString();
}

export function createInitialSnapshots(): WorldSnapshot[] {
  return [
    {
      id: 'snap-scheduled-01',
      worldId: 'world-aetheria',
      worldName: 'Aetheria Survival',
      createdAt: recentIso(0, 16, 0),
      reason: 'scheduled',
      sizeBytes: 312 * MIB,
      checksumShort: '9f4a21c8',
    },
    {
      id: 'snap-manual-02',
      worldId: 'world-aetheria',
      worldName: 'Aetheria Survival',
      createdAt: recentIso(1, 19, 30),
      reason: 'manual',
      sizeBytes: 308 * MIB,
      checksumShort: '7c8e14b0',
    },
    {
      id: 'snap-deploy-03',
      worldId: 'world-nether-hub',
      worldName: 'Crimson Spire SMP',
      createdAt: recentIso(4, 20, 55),
      reason: 'before-deploy',
      sizeBytes: 514 * MIB,
      checksumShort: '3d91a0e2',
    },
    {
      id: 'snap-lab-04',
      worldId: 'world-redstone-lab',
      worldName: 'Obsidian Redstone Lab',
      createdAt: recentIso(7, 12, 0),
      reason: 'manual',
      sizeBytes: 74 * MIB,
      checksumShort: '5b12d84f',
    },
  ];
}

export function createInitialMetricHistory(now = Date.now()): BedrockMetricSample[] {
  const points = 18;
  return Array.from({ length: points }, (_, index) => {
    const timestamp = now - (points - 1 - index) * 15_000;
    const wave = Math.sin(index * 0.55) * 6.4 + Math.cos(index * 0.28) * 3.1;
    const cpuPercent = Number(Math.max(8, Math.min(78, 26 + wave)).toFixed(1));
    const memoryGiB = 1.42 + Math.sin(index * 0.25) * 0.14 + index * 0.006;
    return {
      timestamp,
      cpuPercent,
      memoryBytes: Math.round(memoryGiB * GIB),
    };
  });
}

export function createInitialConsoleLogs(now = Date.now()): ConsoleLog[] {
  const iso = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();
  return [
    { id: 'log-1', timestamp: iso(190), tag: 'PANEL', message: 'Simulated control deck initialized — UI preview mode active (no live BDS host process).', level: 'info' },
    { id: 'log-2', timestamp: iso(175), tag: 'BDS', message: 'Starting Server (Simulated BDS 1.21.130.4 · Protocol 898)', level: 'info' },
    { id: 'log-3', timestamp: iso(172), tag: 'BDS', message: 'Version: 1.21.130.4 · Level Name: AetheriaSurvival', level: 'info' },
    { id: 'log-4', timestamp: iso(168), tag: 'BDS', message: 'Game mode: 0 Survival · Difficulty: 2 NORMAL', level: 'info' },
    { id: 'log-5', timestamp: iso(162), tag: 'BDS', message: 'IPv4 supported, port: 19132 (simulated bind) · IPv6 supported, port: 19133', level: 'info' },
    { id: 'log-6', timestamp: iso(150), tag: 'BDS', message: 'Server started cleanly in 1.84s.', level: 'success' },
    { id: 'log-7', timestamp: iso(115), tag: 'PORTWARP', message: 'Tunnel "Minecraft Bedrock" ready at play.nebula-demo.net:19132 (simulated).', level: 'success' },
    { id: 'log-8', timestamp: iso(84), tag: 'PLAYER', message: 'Player connected: LyraVex (xuid: 2535412894129841)', level: 'info' },
    { id: 'log-9', timestamp: iso(62), tag: 'PLAYER', message: 'Player connected: KaelNether (xuid: 2535461108341209)', level: 'info' },
    { id: 'log-10', timestamp: iso(35), tag: 'CHATBOT', message: 'In-game assistant bound on protocol 898 (!aide, !joueurs, ".. " AI queries ready).', level: 'info' },
    { id: 'log-11', timestamp: iso(18), tag: 'MONITOR', message: 'Snapshot retention check: 4 archives using 1.2 GiB of 10.0 GiB budget.', level: 'warn' },
  ];
}

export function createInitialPlayers(): ManagedPlayer[] {
  return [
    {
      id: 'pl-1',
      xuid: '2535412894129841',
      name: 'LyraVex',
      online: true,
      isOperator: true,
      pingMs: 24,
      firstSeenAt: '2026-01-16T15:00:00.000Z',
      lastSeenAt: '2026-02-22T18:42:00.000Z',
    },
    {
      id: 'pl-2',
      xuid: '2535461108341209',
      name: 'KaelNether',
      online: true,
      isOperator: true,
      pingMs: 39,
      firstSeenAt: '2026-01-18T19:20:00.000Z',
      lastSeenAt: '2026-02-22T18:41:00.000Z',
    },
    {
      id: 'pl-3',
      xuid: '2535490123884712',
      name: 'SoraBlocks',
      online: true,
      isOperator: false,
      pingMs: 52,
      firstSeenAt: '2026-01-24T12:10:00.000Z',
      lastSeenAt: '2026-02-22T18:36:00.000Z',
    },
    {
      id: 'pl-4',
      xuid: '2535430019283746',
      name: 'OriCraft99',
      online: true,
      isOperator: false,
      pingMs: 41,
      firstSeenAt: '2026-02-02T20:00:00.000Z',
      lastSeenAt: '2026-02-22T18:39:00.000Z',
    },
    {
      id: 'pl-5',
      xuid: '2535477711223344',
      name: 'MinaRedstone',
      online: false,
      isOperator: false,
      pingMs: null,
      firstSeenAt: '2026-01-20T09:15:00.000Z',
      lastSeenAt: '2026-02-21T22:18:00.000Z',
    },
  ];
}

export function createInitialDemoAccounts(): DemoAccount[] {
  return [
    { id: 'acc-1', username: 'aria.admin', role: 'admin', createdAt: '2026-01-17T10:00:00.000Z', note: 'World packs, snapshots & XUID admins' },
    { id: 'acc-2', username: 'devon.ops', role: 'operator', createdAt: '2026-01-22T14:30:00.000Z', note: 'Lifecycle control, console & deployments' },
    { id: 'acc-3', username: 'guest.view', role: 'viewer', createdAt: '2026-02-05T09:15:00.000Z', note: 'Read-only telemetry (sensitive fields redacted)' },
  ];
}

export function createInitialDiagnostics(): DiagnosticCheckItem[] {
  const checkedAt = new Date().toISOString();
  return [
    { id: 'chk-glibc', label: 'glibc Runtime Baseline', category: 'runtime', status: 'ok', detail: 'Simulated Linux x86_64 glibc 2.39 detected (>= 2.29 required).', metric: '2.39', checkedAt },
    { id: 'chk-libcurl', label: 'libcurl.so.4 Shared Library', category: 'runtime', status: 'ok', detail: 'HTTP archive & telemetry dependencies resolved in simulated container.', metric: '8.5.0', checkedAt },
    { id: 'chk-openssl', label: 'Legacy OpenSSL 1.1 Isolation', category: 'runtime', status: 'ok', detail: 'Active BDS 1.21.130.4 uses system OpenSSL 3; isolated legacy runtime idle.', metric: 'Not needed', checkedAt },
    { id: 'chk-memory', label: 'Container Memory Headroom', category: 'storage', status: 'ok', detail: '8.0 GiB allocated; 4.0 GiB recommended threshold satisfied.', metric: '1.52 / 8.0 GiB', checkedAt },
    { id: 'chk-disk', label: 'Persistent Volume Capacity', category: 'storage', status: 'ok', detail: '24.6 GiB free on DATA_DIR and BEDROCK_SERVER_DIR simulated mounts.', metric: '24.6 GiB free', checkedAt },
    { id: 'chk-udp', label: 'RakNet UDP Relay Binding', category: 'network', status: 'ok', detail: 'Portwarp tunnel bound to 127.0.0.1:19132 with simulated pong in 18 ms.', metric: '18 ms', checkedAt },
    { id: 'chk-chatbot', label: 'Bedrock Protocol 898 Chatbot', category: 'ai', status: 'ok', detail: 'BDS 1.21.130.4 matches protocol 898; Gemini primary & NIM fallback ready.', metric: '14 / 100 req', checkedAt },
    { id: 'chk-legacy-world', label: 'Unassigned Legacy World Check', category: 'storage', status: 'warning', detail: 'World "Old Valley Archive" has no assigned BDS build yet.', metric: '1 unassigned', checkedAt },
  ];
}

export function createInitialDiagnosticReports(): DiagnosticReportSummary[] {
  return [
    {
      id: 'rep-241',
      createdAt: recentIso(0, 14, 10),
      trigger: 'scheduled',
      overallStatus: 'warning',
      passedCount: 7,
      warningCount: 1,
      failedCount: 0,
      bdsVersion: '1.21.130.4',
      durationMs: 420,
      summary: 'All runtime, RakNet UDP, and chatbot checks passed. 1 unassigned legacy world flagged.',
      highlights: [
        'BDS 1.21.130.4 running on simulated port 19132/19133',
        'Portwarp relay responded to simulated RakNet Unconnected Ping in 18 ms',
        'Legacy world OldValleyLegacy awaiting build assignment in Worlds',
      ],
    },
    {
      id: 'rep-240',
      createdAt: recentIso(2, 9, 18),
      trigger: 'post-deploy',
      overallStatus: 'ok',
      passedCount: 8,
      warningCount: 0,
      failedCount: 0,
      bdsVersion: '1.21.130.4',
      durationMs: 610,
      summary: 'Non-destructive update verification completed with zero world or pack losses.',
      highlights: [
        '3 active packs verified against AetheriaSurvival manifest bindings',
        'EULA acceptance persisted cleanly without altering permissions.json',
        'Pre-deploy snapshot snap-deploy-03 archived (514 MiB)',
      ],
    },
    {
      id: 'rep-239',
      createdAt: recentIso(5, 21, 2),
      trigger: 'manual',
      overallStatus: 'ok',
      passedCount: 8,
      warningCount: 0,
      failedCount: 0,
      bdsVersion: '1.21.130.4',
      durationMs: 540,
      summary: 'Manual network & memory stress probe passed under 16-slot Crimson Spire SMP profile.',
      highlights: [
        'Peak simulated RAM stabilized at 1.94 GiB',
        'No pack UUID collisions detected across global directories',
      ],
    },
  ];
}

export function createInitialActivityEvents(): ActivityEvent[] {
  return [
    {
      id: 'evt-1',
      timestamp: recentIso(0, 18, 30),
      actor: 'System Scheduler',
      role: 'owner',
      category: 'snapshots',
      action: 'Scheduled snapshot captured',
      summary: 'Archived Aetheria Survival (312 MiB) via simulated save hold/query/resume.',
      details: { world: 'AetheriaSurvival', snapshotId: 'snap-scheduled-01', checksum: '9f4a21c8', retentionSlots: '2 / 3' },
    },
    {
      id: 'evt-2',
      timestamp: recentIso(0, 18, 10),
      actor: 'aria.admin',
      role: 'admin',
      category: 'network',
      action: 'Verified RakNet UDP probe',
      summary: 'Simulated Unconnected Ping succeeded via play.nebula-demo.net:19132 (18 ms).',
      details: { provider: 'portwarp', target: 'play.nebula-demo.net:19132', latencyMs: 18 },
    },
    {
      id: 'evt-3',
      timestamp: recentIso(1, 20, 45),
      actor: 'aria.admin',
      role: 'admin',
      category: 'worlds',
      action: 'Activated Nether Twilight Skies',
      summary: 'Enabled resource pack v2.1.0 for Aetheria Survival after dependency verification.',
      details: { world: 'Aetheria Survival', pack: 'Nether Twilight Skies', kind: 'resource', dependencyMet: true },
    },
    {
      id: 'evt-4',
      timestamp: recentIso(2, 9, 15),
      actor: 'devon.ops',
      role: 'operator',
      category: 'deploy',
      action: 'Completed non-destructive deploy',
      summary: 'Updated server runtime to BDS 1.21.130.4 while preserving 4 worlds and 7 packs.',
      details: { bdsVersion: '1.21.130.4', worldsPreserved: 4, eulaPromptAccepted: true },
    },
    {
      id: 'evt-5',
      timestamp: recentIso(3, 14, 0),
      actor: 'Owner Session',
      role: 'owner',
      category: 'security',
      action: 'Added operator XUID',
      summary: 'Registered admin XUID 2535461108341209 in simulated server permissions.',
      details: { totalAdmins: 2, maxAdmins: 3 },
    },
    {
      id: 'evt-6',
      timestamp: recentIso(4, 4, 0),
      actor: 'Restart Policy',
      role: 'owner',
      category: 'lifecycle',
      action: 'Daily graceful restart',
      summary: 'Completed scheduled 04:00 Africa/Douala restart with 5-minute countdown.',
      details: { timeZone: 'Africa/Douala', downtimeSeconds: 6 },
    },
  ];
}

export function createInitialNotifications(): PanelNotification[] {
  return [
    {
      id: 'notif-1',
      tone: 'warning',
      title: 'Unassigned legacy world',
      detail: 'Old Valley Archive needs a BDS build assignment before it can be started.',
      timestamp: '2026-02-22T18:10:00.000Z',
      read: false,
      targetTab: 'worlds',
    },
    {
      id: 'notif-2',
      tone: 'success',
      title: 'Scheduled snapshot ready',
      detail: 'Aetheria Survival snapshot (312 MiB) finished with zero interruptions.',
      timestamp: '2026-02-22T16:00:00.000Z',
      read: false,
      targetTab: 'operations',
    },
    {
      id: 'notif-3',
      tone: 'info',
      title: 'BDS 1.21.131.1 available in catalog',
      detail: 'Note: In-game chatbot protocol 898 currently targets 1.21.130.x builds.',
      timestamp: '2026-02-20T09:00:00.000Z',
      read: true,
      targetTab: 'deploy',
    },
  ];
}

export const DEFAULT_TUNNEL: TunnelSnapshot = {
  provider: 'portwarp',
  status: 'running',
  address: 'play.nebula-demo.net:19132',
  tunnelName: 'Minecraft Bedrock',
  localPort: 19132,
  publicPort: 19132,
  lastCheckedAt: '2026-02-22T18:40:00.000Z',
  deviceCode: null,
  verificationUrl: null,
  claimUrl: null,
  note: 'Simulated Portwarp UDP relay profile. No real external tunnel daemon is running.',
};

export const DEFAULT_RESTART_SETTINGS: ScheduledRestartSettings = {
  enabled: true,
  time: '04:00',
  timeZone: 'Africa/Douala',
  warningMinutes: 5,
  nextRestartAt: '2026-02-23T03:00:00.000Z',
};

export const DEFAULT_RECOVERY_SETTINGS: RecoverySettings = {
  restartAfterCrash: true,
  startAfterPanelRestart: false,
  maxAttempts: 3,
  delaySeconds: 15,
};

export const DEFAULT_MONITORING_SETTINGS: MonitoringSettings = {
  lowDiskGiB: 4,
  highCpuPercent: 85,
  highMemoryGiB: 6,
};

export const DEFAULT_SNAPSHOT_SETTINGS: SnapshotSettings = {
  enabled: true,
  intervalHours: 24,
  retentionPerWorld: 3,
  maxStorageBytes: 10 * GIB,
  lastRunAt: '2026-02-22T16:00:00.000Z',
  nextRunAt: '2026-02-23T16:00:00.000Z',
};
