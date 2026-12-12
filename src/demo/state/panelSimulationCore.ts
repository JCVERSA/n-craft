import type {
  DeployConfiguration,
  DiagnosticCheckItem,
  DiagnosticStatus,
  ManagedBedrockPack,
  ManagedPlayer,
  MonitoringSettings,
  OperationAlert,
  PanelRole,
  PanelTabId,
} from '../types/panel.ts';

export const PANEL_TABS: Array<{ id: PanelTabId; label: string; shortLabel: string; description: string }> = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview', description: 'Server status, telemetry, and activity' },
  { id: 'deploy', label: 'Deploy', shortLabel: 'Deploy', description: 'BDS version, world setup, and rules' },
  { id: 'worlds', label: 'Worlds', shortLabel: 'Worlds', description: 'World library, properties, and packs' },
  { id: 'diagnostics', label: 'Diagnostics', shortLabel: 'Diag', description: 'Health checks, AI bridge, and reports' },
  { id: 'operations', label: 'Operations', shortLabel: 'Ops', description: 'Snapshots, network, recovery, and audit' },
  { id: 'console', label: 'Console', shortLabel: 'Console', description: 'Simulated Bedrock server terminal' },
];

export const DEPLOY_PIPELINE_STEPS: Array<{ id: string; label: string; detail: string }> = [
  { id: 'preflight', label: 'Preflight verification', detail: 'Validate memory, disk space, and runtime compatibility' },
  { id: 'downloading', label: 'Stage BDS archive', detail: 'Simulate archive checksum & signature check' },
  { id: 'extracting', label: 'Extract to staging', detail: 'Isolate archive contents without touching worlds/' },
  { id: 'stopping', label: 'Graceful shutdown', detail: 'Flush world chunks and pause server process' },
  { id: 'updating_files', label: 'Non-destructive merge', detail: 'Refresh core binaries while keeping custom packs' },
  { id: 'writing_config', label: 'Apply configuration', detail: 'Update server.properties & permissions.json' },
  { id: 'accepting_eula', label: 'EULA confirmation', detail: 'Verify operator acceptance flag' },
  { id: 'starting', label: 'Boot Bedrock instance', detail: 'Initialize simulated RakNet UDP listener' },
  { id: 'running', label: 'Instance online', detail: 'Verify healthy simulated server heartbeat' },
];

export function panelTabFromHash(hash: string): PanelTabId | null {
  const clean = hash.replace(/^#/, '').trim();
  return PANEL_TABS.some((tab) => tab.id === clean) ? (clean as PanelTabId) : null;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'unknown';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds)) return '—';
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const rem = seconds % 60;
  const clock = [hours, minutes, rem].map((v) => String(v).padStart(2, '0')).join(':');
  return days > 0 ? `${days}d ${clock}` : clock;
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function isValidDeployConfiguration(config: DeployConfiguration): boolean {
  return Boolean(
    config.version.trim() &&
    config.serverName.trim() &&
    /^[A-Za-z0-9_-]{2,32}$/.test(config.levelName.trim()) &&
    Number.isSafeInteger(config.maxPlayers) &&
    config.maxPlayers >= 1 &&
    config.maxPlayers <= 100 &&
    Number.isSafeInteger(config.viewDistance) &&
    config.viewDistance >= 4 &&
    config.viewDistance <= 32 &&
    config.adminXuids.length >= 1 &&
    config.adminXuids.length <= 3 &&
    config.adminXuids.every((xuid) => /^\d{1,20}$/.test(xuid.trim())) &&
    new Set(config.adminXuids.map((x) => x.trim())).size === config.adminXuids.length &&
    config.eulaAccepted,
  );
}

export function validateDeployFields(config: DeployConfiguration): Array<{ field: string; ok: boolean; message: string }> {
  const uniqueXuids = new Set(config.adminXuids.map((x) => x.trim()).filter(Boolean));
  return [
    { field: 'version', ok: Boolean(config.version.trim()), message: 'Select a target Bedrock Dedicated Server version.' },
    { field: 'serverName', ok: Boolean(config.serverName.trim()), message: 'Server display name cannot be empty.' },
    { field: 'levelName', ok: /^[A-Za-z0-9_-]{2,32}$/.test(config.levelName.trim()), message: 'World folder uses 2–32 letters, numbers, "_" or "-".' },
    {
      field: 'adminXuids',
      ok: config.adminXuids.length >= 1 &&
        config.adminXuids.length <= 3 &&
        config.adminXuids.every((x) => /^\d{1,20}$/.test(x.trim())) &&
        uniqueXuids.size === config.adminXuids.length,
      message: 'Provide 1–3 unique numeric Xbox XUIDs (up to 20 digits).',
    },
    { field: 'eulaAccepted', ok: config.eulaAccepted, message: 'Accept the simulated Mojang EULA notice to deploy.' },
  ];
}

export function computeOverallDiagnosticStatus(checks: DiagnosticCheckItem[]): DiagnosticStatus {
  if (checks.some((check) => check.status === 'failed')) return 'failed';
  if (checks.some((check) => check.status === 'warning')) return 'warning';
  return 'ok';
}

export function evaluateMonitoringAlerts(params: {
  cpuPercent: number | null;
  memoryBytes: number | null;
  diskFreeGiB: number;
  settings: MonitoringSettings;
  nowIso: string;
}): OperationAlert[] {
  const alerts: OperationAlert[] = [];
  if (params.diskFreeGiB < params.settings.lowDiskGiB) {
    alerts.push({
      id: 'alert-low-disk',
      severity: 'error',
      title: 'Low simulated disk space',
      detail: `${params.diskFreeGiB.toFixed(1)} GiB free is below the ${params.settings.lowDiskGiB} GiB threshold.`,
      since: params.nowIso,
    });
  }
  if (params.cpuPercent !== null && params.cpuPercent >= params.settings.highCpuPercent) {
    alerts.push({
      id: 'alert-high-cpu',
      severity: 'warning',
      title: 'Elevated simulated CPU load',
      detail: `Bedrock simulation reached ${params.cpuPercent.toFixed(1)}% (threshold ${params.settings.highCpuPercent}%).`,
      since: params.nowIso,
    });
  }
  if (params.memoryBytes !== null && params.memoryBytes / 1024 ** 3 >= params.settings.highMemoryGiB) {
    alerts.push({
      id: 'alert-high-ram',
      severity: 'warning',
      title: 'High simulated RAM usage',
      detail: `Memory at ${(params.memoryBytes / 1024 ** 3).toFixed(2)} GiB (threshold ${params.settings.highMemoryGiB} GiB).`,
      since: params.nowIso,
    });
  }
  return alerts;
}

export function canToggleBedrockPack(
  targetPack: ManagedBedrockPack,
  worldPacks: ManagedBedrockPack[],
): { allowed: boolean; reason?: string } {
  if (targetPack.active) {
    const dependent = worldPacks.find(
      (pack) =>
        pack.uuid !== targetPack.uuid &&
        pack.active &&
        pack.dependencies.some((dep) => dep.type === 'pack' && dep.uuid === targetPack.uuid),
    );
    if (dependent) {
      return {
        allowed: false,
        reason: `Cannot disable "${targetPack.name}" while active pack "${dependent.name}" depends on it.`,
      };
    }
    return { allowed: true };
  }

  for (const dep of targetPack.dependencies) {
    if (dep.type === 'pack') {
      const requiredPack = worldPacks.find((p) => p.uuid === dep.uuid);
      if (!requiredPack || !requiredPack.active) {
        return {
          allowed: false,
          reason: `Enable required dependency "${requiredPack?.name ?? dep.uuid}" before activating "${targetPack.name}".`,
        };
      }
    }
  }

  return { allowed: true };
}

export function roleCapabilities(role: PanelRole) {
  return {
    canOperate: role === 'owner' || role === 'admin' || role === 'operator',
    canAdmin: role === 'owner' || role === 'admin',
    isOwner: role === 'owner',
    isViewer: role === 'viewer',
  };
}

export function simulateBedrockCommandResponse(
  rawCommand: string,
  context: {
    serverStatus: string;
    serverName: string;
    version: string;
    worldName: string;
    players: ManagedPlayer[];
  },
): { tag: string; level: 'info' | 'warn' | 'error' | 'success'; lines: string[] } {
  const trimmed = rawCommand.trim().replace(/^\//, '');
  if (!trimmed) {
    return { tag: 'BDS', level: 'warn', lines: ['Enter a Bedrock command (for example: help, list, time query, say Hello).'] };
  }

  if (context.serverStatus !== 'running') {
    return {
      tag: 'BDS',
      level: 'error',
      lines: [`Cannot execute "/${trimmed}" while simulated server is ${context.serverStatus}. Start the server first.`],
    };
  }

  const [cmd, ...args] = trimmed.split(/\s+/);
  const lower = cmd.toLowerCase();
  const onlinePlayers = context.players.filter((p) => p.online);

  switch (lower) {
    case 'help':
      return {
        tag: 'BDS',
        level: 'info',
        lines: [
          '[Simulated BDS Console] Available demo commands:',
          '  list                  Show currently connected simulated players',
          '  say <message>         Broadcast an announcement to server chat',
          '  time query|set <val>  Inspect or set simulated world time',
          '  weather clear|rain    Update simulated world weather',
          '  save hold|query|resume  Inspect simulated hot-backup chunk state',
          '  version               Display active BDS build & world metadata',
        ],
      };
    case 'list':
      return {
        tag: 'BDS',
        level: 'info',
        lines: [
          `There are ${onlinePlayers.length}/10 players online (simulated):`,
          onlinePlayers.map((p) => p.name).join(', ') || '(none)',
        ],
      };
    case 'say':
      return {
        tag: 'CHAT',
        level: 'success',
        lines: [`[Server] ${args.join(' ') || 'Attention all players!'}`],
      };
    case 'weather':
      return {
        tag: 'BDS',
        level: 'success',
        lines: [`Changing to ${args[0] || 'clear'} weather in simulated world "${context.worldName}".`],
      };
    case 'time':
      if (args[0] === 'set') {
        return { tag: 'BDS', level: 'success', lines: [`Set the simulated time to ${args[1] || 'day'}.`] };
      }
      return { tag: 'BDS', level: 'info', lines: ['Daytime is 6420 ticks (midday · simulated).'] };
    case 'save':
      if (args[0] === 'hold') return { tag: 'BDS', level: 'info', lines: ['Saving... Holding level chunk writes for snapshot copy (simulated).'] };
      if (args[0] === 'query') return { tag: 'BDS', level: 'info', lines: ['Data saved. Files are now ready to be copied (db/000142.ldb:5242880, CURRENT:16).'] };
      if (args[0] === 'resume') return { tag: 'BDS', level: 'success', lines: ['Changes to the level are resumed (simulated).'] };
      return { tag: 'BDS', level: 'info', lines: ['Usage: save <hold|query|resume>'] };
    case 'version':
      return {
        tag: 'BDS',
        level: 'info',
        lines: [`${context.serverName} · Simulated BDS ${context.version} · World "${context.worldName}"`],
      };
    default:
      return {
        tag: 'BDS',
        level: 'info',
        lines: [`[Simulated BDS] Executed "${trimmed}" on "${context.worldName}". Type "help" for built-in demo replies.`],
      };
  }
}
