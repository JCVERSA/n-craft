import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BDS_VERSION_CATALOG, CHATBOT_SUPPORTED_BUILDS } from '../data/bdsVersions.ts';
import {
  createInitialActivityEvents,
  createInitialConsoleLogs,
  createInitialDemoAccounts,
  createInitialDeployConfig,
  createInitialDiagnosticReports,
  createInitialDiagnostics,
  createInitialMetricHistory,
  createInitialNotifications,
  createInitialPacks,
  createInitialPlayers,
  createInitialSnapshots,
  createInitialWorlds,
  DEFAULT_MONITORING_SETTINGS,
  DEFAULT_RECOVERY_SETTINGS,
  DEFAULT_RESTART_SETTINGS,
  DEFAULT_SNAPSHOT_SETTINGS,
  DEFAULT_TUNNEL,
} from '../data/mockPanelData.ts';
import type {
  ActivityCategory,
  ActivityEvent,
  ChatbotSnapshot,
  ConsoleLog,
  DemoAccount,
  DeployConfiguration,
  DiagnosticCheckItem,
  DiagnosticReportSummary,
  ManagedBedrockPack,
  ManagedPlayer,
  ManagedWorld,
  MonitoringSettings,
  NetworkProbeResult,
  PanelNotification,
  PanelPreferences,
  PanelRole,
  PanelTabId,
  PanelToast,
  PipelineStep,
  RecoverySettings,
  RecoveryState,
  ScheduledRestartSettings,
  ServerLifecycle,
  SnapshotReason,
  SnapshotSettings,
  TunnelProvider,
  TunnelSnapshot,
  WorldSelection,
  WorldSnapshot,
} from '../types/panel.ts';
import { appendMetricSample, type BedrockMetricSample } from '../utils/metricHistory.ts';
import {
  canToggleBedrockPack,
  computeOverallDiagnosticStatus,
  DEPLOY_PIPELINE_STEPS,
  evaluateMonitoringAlerts,
  isValidDeployConfiguration,
  panelTabFromHash,
  roleCapabilities,
  simulateBedrockCommandResponse,
} from './panelSimulationCore.ts';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

function nextId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function usePanelSimulation() {
  const [activeTab, setActiveTabState] = useState<PanelTabId>(() =>
    typeof window === 'undefined' ? 'overview' : panelTabFromHash(window.location.hash) ?? 'overview',
  );
  // Always explain the simulation before showing a role or fabricated data.
  const [demoLocked, setDemoLocked] = useState(true);
  const [role, setRole] = useState<PanelRole>('owner');
  const [demoUser, setDemoUser] = useState('Owner Preview');

  // Server & Pipeline state
  const [serverStatus, setServerStatus] = useState<ServerLifecycle>('running');
  const [uptimeSeconds, setUptimeBase] = useState<number>(4_812);
  const uptimeRef = useRef<number>(4_812);
  const uptimeListenersRef = useRef(new Set<() => void>());
  const [networkMbps, setNetworkMbps] = useState<{ inMbps: number; outMbps: number }>({ inMbps: 2.4, outMbps: 6.8 });
  const [diskFreeGiB, setDiskFreeGiB] = useState<number>(24.6);
  const [pipelineStep, setPipelineStep] = useState<PipelineStep>('running');
  const [pipelineBusy, setPipelineBusy] = useState(false);

  // Config & Worlds
  const [activeConfig, setActiveConfig] = useState<DeployConfiguration>(() => createInitialDeployConfig());
  const [draftConfig, setDraftConfig] = useState<DeployConfiguration>(() => createInitialDeployConfig());
  const [worlds, setWorlds] = useState<ManagedWorld[]>(() => createInitialWorlds());
  const [worldSelection, setWorldSelection] = useState<WorldSelection>({ mode: 'existing', id: 'world-aetheria' });
  const [packs, setPacks] = useState<ManagedBedrockPack[]>(() => createInitialPacks());

  // Metrics & Console
  const [metricHistory, setMetricHistory] = useState<BedrockMetricSample[]>(() => createInitialMetricHistory());
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLog[]>(() => createInitialConsoleLogs());
  const [consoleConnected, setConsoleConnected] = useState<'connected' | 'reconnecting' | 'disconnected'>('connected');
  const [consolePaused, setConsolePaused] = useState(false);
  const [pausedBufferedLogs, setPausedBufferedLogs] = useState<ConsoleLog[]>([]);

  // Diagnostics & AI Chatbot
  const [diagnostics, setDiagnostics] = useState<DiagnosticCheckItem[]>(() => createInitialDiagnostics());
  const [diagnosticReports, setDiagnosticReports] = useState<DiagnosticReportSummary[]>(() => createInitialDiagnosticReports());
  const [diagnosticsRunning, setDiagnosticsRunning] = useState(false);
  const [diagnosticsProgress, setDiagnosticsProgress] = useState(0);
  const [activeDiagnosticCheckId, setActiveDiagnosticCheckId] = useState<string | null>(null);
  const [chatbotLinked, setChatbotLinked] = useState(true);
  const [chatbotPendingCode, setChatbotPendingCode] = useState<string | null>(null);
  const [chatbotDailyUsed, setChatbotDailyUsed] = useState(14);

  // Operations
  const [tunnel, setTunnel] = useState<TunnelSnapshot>(DEFAULT_TUNNEL);
  const [lastProbe, setLastProbe] = useState<NetworkProbeResult | null>({
    status: 'reachable',
    source: 'tunnel',
    target: 'play.nebula-demo.net:19132',
    latencyMs: 18,
    serverName: 'Nebula Craft · Aetheria',
    checkedAt: '2026-02-22T18:10:00.000Z',
    message: 'Simulated RakNet Unconnected Pong received (18 ms).',
  });
  const [networkProbeRunning, setNetworkProbeRunning] = useState(false);
  const [snapshots, setSnapshots] = useState<WorldSnapshot[]>(() => createInitialSnapshots());
  const [snapshotCreating, setSnapshotCreating] = useState(false);
  const [snapshotSettings, setSnapshotSettings] = useState<SnapshotSettings>(DEFAULT_SNAPSHOT_SETTINGS);
  const [restartSettings, setRestartSettings] = useState<ScheduledRestartSettings>(DEFAULT_RESTART_SETTINGS);
  const [recoverySettings, setRecoverySettings] = useState<RecoverySettings>(DEFAULT_RECOVERY_SETTINGS);
  const [recoveryState, setRecoveryState] = useState<RecoveryState>({ phase: 'idle', attempts: 0, lastError: null });
  const [monitoringSettings, setMonitoringSettings] = useState<MonitoringSettings>(DEFAULT_MONITORING_SETTINGS);
  const [players, setPlayers] = useState<ManagedPlayer[]>(() => createInitialPlayers());
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>(() => createInitialDemoAccounts());
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>(() => createInitialActivityEvents());

  // Chrome UI
  const [notifications, setNotifications] = useState<PanelNotification[]>(() => createInitialNotifications());
  const [toasts, setToasts] = useState<PanelToast[]>([]);
  const [preferences, setPreferences] = useState<PanelPreferences>({
    autoScrollConsole: true,
    compactDensity: false,
    showMetricSeconds: true,
    ambientGlow: true,
    sidebarCollapsed: false,
  });

  const toastCounter = useRef(0);
  const timersRef = useRef<number[]>([]);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((item) => item !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  useEffect(() => () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
  }, []);

  const setActiveTab = useCallback((tab: PanelTabId) => {
    setActiveTabState(tab);
    if (typeof window !== 'undefined' && window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, '', `#${tab}`);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = panelTabFromHash(window.location.hash);
      if (parsed) setActiveTabState(parsed);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const notify = useCallback((tone: PanelToast['tone'], title: string, description = '') => {
    const id = ++toastCounter.current;
    setToasts((prev) => [...prev.slice(-3), { id, tone, title, description }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushLog = useCallback((tag: string, message: string, level: ConsoleLog['level'] = 'info') => {
    const entry: ConsoleLog = {
      id: nextId('log'),
      timestamp: new Date().toISOString(),
      tag,
      message,
      level,
    };
    if (consolePaused) {
      setPausedBufferedLogs((prev) => [...prev.slice(-199), entry]);
    } else {
      setConsoleLogs((prev) => [...prev.slice(-299), entry]);
    }
  }, [consolePaused]);

  const recordActivity = useCallback((category: ActivityCategory, action: string, summary: string, details: Record<string, string | number | boolean> = {}) => {
    setActivityEvents((prev) => [
      {
        id: nextId('evt'),
        timestamp: new Date().toISOString(),
        actor: demoUser,
        role,
        category,
        action,
        summary,
        details,
      },
      ...prev.slice(0, 99),
    ]);
  }, [demoUser, role]);

  const updateUptimeBase = useCallback((nextSeconds: number) => {
    uptimeRef.current = nextSeconds;
    setUptimeBase(nextSeconds);
    uptimeListenersRef.current.forEach((listener) => listener());
  }, []);

  const getUptimeSeconds = useCallback(() => uptimeRef.current, []);

  const subscribeUptime = useCallback((listener: () => void) => {
    uptimeListenersRef.current.add(listener);
    return () => {
      uptimeListenersRef.current.delete(listener);
    };
  }, []);

  // Live uptime (isolated subscriber tick — zero parent/view re-renders) & metric ticker
  useEffect(() => {
    if (serverStatus !== 'running') return;
    const interval = window.setInterval(() => {
      uptimeRef.current += 1;
      uptimeListenersRef.current.forEach((listener) => listener());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [serverStatus]);

  useEffect(() => {
    if (serverStatus !== 'running') return;
    const interval = window.setInterval(() => {
      const now = Date.now();
      const onlineCount = players.filter((p) => p.online).length;
      const baseCpu = 14 + onlineCount * 3.8;
      const cpuPercent = Number(Math.max(6, Math.min(92, baseCpu + (Math.random() * 11 - 4.5))).toFixed(1));
      const baseMemGiB = 1.15 + onlineCount * 0.11 + (Math.random() * 0.08 - 0.03);
      setMetricHistory((prev) =>
        appendMetricSample(prev, { timestamp: now, cpuPercent, memoryBytes: Math.round(baseMemGiB * GIB) }, now),
      );
      setNetworkMbps({
        inMbps: Number((0.6 + onlineCount * 0.45 + Math.random() * 0.5).toFixed(1)),
        outMbps: Number((1.4 + onlineCount * 1.25 + Math.random() * 0.9).toFixed(1)),
      });
    }, 5000);
    return () => window.clearInterval(interval);
  }, [players, serverStatus]);

  const activeWorld = useMemo(
    () => worlds.find((w) => w.folder === activeConfig.levelName) ?? worlds[0],
    [activeConfig.levelName, worlds],
  );

  const latestMetric = metricHistory.at(-1);
  const currentCpuPercent = serverStatus === 'running' ? (latestMetric?.cpuPercent ?? 24.2) : null;
  const currentMemoryBytes = serverStatus === 'running' ? (latestMetric?.memoryBytes ?? Math.round(1.52 * GIB)) : null;

  const monitoringAlerts = useMemo(
    () =>
      evaluateMonitoringAlerts({
        cpuPercent: currentCpuPercent,
        memoryBytes: currentMemoryBytes,
        diskFreeGiB,
        settings: monitoringSettings,
        nowIso: new Date().toISOString(),
      }),
    [currentCpuPercent, currentMemoryBytes, diskFreeGiB, monitoringSettings],
  );

  const capabilities = useMemo(() => roleCapabilities(role), [role]);

  const chatbotSnapshot: ChatbotSnapshot = useMemo(() => {
    const selectedVersion = BDS_VERSION_CATALOG.find((v) => v.version === activeConfig.version);
    const protocolSupported = CHATBOT_SUPPORTED_BUILDS.has(activeConfig.version);
    const serverOnline = serverStatus === 'running';
    let status: ChatbotSnapshot['status'] = 'online';
    let message = 'Simulated Bedrock assistant is active for !aide, !joueurs, and ".. " AI prompts.';

    if (!serverOnline) {
      status = 'server_stopped';
      message = 'Start the simulated Bedrock server to activate the in-game assistant.';
    } else if (!protocolSupported) {
      status = 'unsupported_build';
      message = `Build ${activeConfig.version} is outside the validated 1.21.130.x (Protocol 898) test target.`;
    } else if (chatbotPendingCode) {
      status = 'awaiting_approval';
      message = 'Simulated Microsoft device-code flow waiting for operator approval.';
    } else if (!chatbotLinked) {
      status = 'not_linked';
      message = 'Dedicated non-operator Bedrock account is not linked yet.';
    }

    return {
      status,
      message,
      serverOnline,
      build: activeConfig.version,
      clientVersion: selectedVersion?.clientVersion ?? null,
      protocolVersion: 898,
      protocolSupported,
      protocolNote: 'Protocol 898 / RakNet 11 compatibility is simulated for 1.21.130.3 and 1.21.130.4.',
      accountLinked: chatbotLinked,
      geminiConfigured: true,
      nvidiaConfigured: true,
      dailyLimit: 100,
      dailyUsed: chatbotDailyUsed,
      deviceCode: chatbotPendingCode
        ? {
            verificationUrl: 'https://www.microsoft.com/link',
            userCode: chatbotPendingCode,
            expiresAt: new Date(Date.now() + 12 * 60_000).toISOString(),
          }
        : null,
      occupiesPlayerSlot: chatbotLinked && protocolSupported && serverOnline,
    };
  }, [activeConfig.version, chatbotDailyUsed, chatbotLinked, chatbotPendingCode, serverStatus]);

  // Actions
  const switchDemoRole = useCallback((nextRole: PanelRole, label?: string) => {
    setRole(nextRole);
    const defaultNames: Record<PanelRole, string> = {
      owner: 'Owner Preview',
      admin: 'aria.admin',
      operator: 'devon.ops',
      viewer: 'guest.view',
    };
    setDemoUser(label?.trim() || defaultNames[nextRole]);
    notify('info', `Demo role: ${nextRole}`, 'UI capabilities and redactions updated immediately.');
  }, [notify]);

  const unlockDemo = useCallback((selectedRole: PanelRole, username?: string) => {
    switchDemoRole(selectedRole, username);
    setDemoLocked(false);
  }, [switchDemoRole]);

  const startServer = useCallback((worldOverride?: ManagedWorld) => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Switch to Operator, Admin, or Owner role to start the server.');
      return;
    }
    if (serverStatus === 'running' || serverStatus === 'starting') return;

    if (worldOverride) {
      if (!worldOverride.version) {
        notify('warning', 'Build required', 'Assign a BDS version to this world before starting.');
        return;
      }
      setActiveConfig((prev) => ({
        ...prev,
        version: worldOverride.version ?? prev.version,
        levelName: worldOverride.folder,
        serverName: worldOverride.name,
      }));
      setDraftConfig((prev) => ({
        ...prev,
        version: worldOverride.version ?? prev.version,
        levelName: worldOverride.folder,
        serverName: worldOverride.name,
      }));
    }

    setServerStatus('starting');
    setPipelineStep('starting');
    pushLog('BDS', `Starting simulated Bedrock Dedicated Server (${worldOverride?.version ?? activeConfig.version})...`, 'info');
    scheduleTimeout(() => {
      setServerStatus('running');
      setPipelineStep('running');
      updateUptimeBase(1);
      setRecoveryState({ phase: 'idle', attempts: 0, lastError: null });
      pushLog('BDS', `Simulated world "${worldOverride?.name ?? activeConfig.serverName}" is now online on port 19132.`, 'success');
      recordActivity('lifecycle', 'Simulated server started', `Started "${worldOverride?.name ?? activeConfig.serverName}" on BDS ${worldOverride?.version ?? activeConfig.version}.`);
      notify('success', 'Server started (Simulated)', `${worldOverride?.name ?? activeConfig.serverName} is online.`);
    }, 900);
  }, [activeConfig.serverName, activeConfig.version, capabilities.canOperate, notify, pushLog, recordActivity, scheduleTimeout, serverStatus, updateUptimeBase]);

  const stopServer = useCallback(() => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher is required to stop the server.');
      return;
    }
    if (serverStatus === 'stopped' || serverStatus === 'stopping') return;
    setServerStatus('stopping');
    pushLog('BDS', 'Sending graceful stop signal to simulated Bedrock server...', 'warn');
    scheduleTimeout(() => {
      setServerStatus('stopped');
      setPipelineStep('idle');
      updateUptimeBase(0);
      setNetworkMbps({ inMbps: 0, outMbps: 0 });
      pushLog('BDS', 'Simulated Bedrock process exited cleanly (code 0).', 'info');
      recordActivity('lifecycle', 'Simulated server stopped', `Gracefully stopped ${activeConfig.serverName}.`);
      notify('info', 'Server stopped', 'World files remain preserved in simulated storage.');
    }, 750);
  }, [activeConfig.serverName, capabilities.canOperate, notify, pushLog, recordActivity, scheduleTimeout, serverStatus, updateUptimeBase]);

  const restartServer = useCallback(() => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher is required to restart.');
      return;
    }
    setServerStatus('stopping');
    pushLog('BDS', 'Restarting simulated server — saving chunks...', 'warn');
    scheduleTimeout(() => {
      setServerStatus('starting');
      setPipelineStep('starting');
      pushLog('BDS', `Booting BDS ${activeConfig.version}...`, 'info');
      scheduleTimeout(() => {
        setServerStatus('running');
        setPipelineStep('running');
        updateUptimeBase(1);
        pushLog('BDS', 'Simulated server restarted and listening on UDP 19132.', 'success');
        recordActivity('lifecycle', 'Simulated server restarted', `Restarted ${activeConfig.serverName}.`);
        notify('success', 'Server restarted', 'All simulated services resumed.');
      }, 850);
    }, 650);
  }, [activeConfig.serverName, activeConfig.version, capabilities.canOperate, notify, pushLog, recordActivity, scheduleTimeout, updateUptimeBase]);

  const saveDraftSettingsOnly = useCallback(() => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher is required to save settings.');
      return;
    }
    if (!isValidDeployConfiguration(draftConfig)) {
      notify('error', 'Validation failed', 'Check server name, folder, XUIDs, and EULA before saving.');
      return;
    }
    setActiveConfig({ ...draftConfig });
    setWorlds((prev) =>
      prev.map((world) =>
        world.folder === draftConfig.levelName
          ? {
              ...world,
              configuration: { ...draftConfig },
              seed: draftConfig.seed || world.seed,
              updatedAt: new Date().toISOString(),
            }
          : world,
      ),
    );
    recordActivity('deploy', 'Saved server configuration', `Updated gameplay & advanced settings for ${draftConfig.levelName}.`);
    notify('success', 'Settings saved (Simulated)', 'server.properties & permissions preview updated.');
  }, [capabilities.canOperate, draftConfig, notify, recordActivity]);

  const simulateDeploy = useCallback(() => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher is required to simulate deployment.');
      return;
    }
    if (!isValidDeployConfiguration(draftConfig)) {
      notify('error', 'Invalid configuration', 'Complete all required deployment rules before starting.');
      return;
    }
    if (pipelineBusy) return;

    setPipelineBusy(true);
    if (serverStatus === 'running') {
      setServerStatus('stopping');
    }

    const steps = DEPLOY_PIPELINE_STEPS.map((s) => s.id as PipelineStep);
    steps.forEach((step, idx) => {
      scheduleTimeout(() => {
        setPipelineStep(step);
        const stepInfo = DEPLOY_PIPELINE_STEPS[idx];
        pushLog('DEPLOY', `[${idx + 1}/${steps.length}] ${stepInfo.label} — ${stepInfo.detail}`, step === 'running' ? 'success' : 'info');

        if (step === 'running') {
          const nowIso = new Date().toISOString();
          const finalConfig = { ...draftConfig };
          setActiveConfig(finalConfig);

          if (worldSelection.mode === 'new') {
            const newName = worldSelection.name.trim() || finalConfig.serverName;
            const createdWorld: ManagedWorld = {
              id: nextId('world'),
              name: newName,
              folder: finalConfig.levelName,
              version: finalConfig.version,
              seed: finalConfig.seed || null,
              configuration: finalConfig,
              source: 'created',
              createdAt: nowIso,
              updatedAt: nowIso,
              lastUsedAt: nowIso,
              status: 'ready',
              sizeBytes: 28 * MIB,
              lastModifiedAt: nowIso,
              dbSizeBytes: 28 * MIB,
              packsSizeBytes: 0,
              backupCount: 0,
            };
            setWorlds((prev) => [createdWorld, ...prev]);
            setWorldSelection({ mode: 'existing', id: createdWorld.id });
          } else {
            setWorlds((prev) =>
              prev.map((w) =>
                w.id === worldSelection.id
                  ? {
                      ...w,
                      version: finalConfig.version,
                      configuration: finalConfig,
                      status: 'ready',
                      updatedAt: nowIso,
                      lastUsedAt: nowIso,
                    }
                  : w,
              ),
            );
          }

          setServerStatus('running');
          updateUptimeBase(1);
          setPipelineBusy(false);
          recordActivity('deploy', 'Simulated deploy completed', `Deployed BDS ${finalConfig.version} on world "${finalConfig.levelName}".`, {
            version: finalConfig.version,
            world: finalConfig.levelName,
          });
          notify('success', 'Simulated deploy complete', `BDS ${finalConfig.version} is now running.`);
        }
      }, idx * 420);
    });
  }, [capabilities.canOperate, draftConfig, notify, pipelineBusy, pushLog, recordActivity, scheduleTimeout, serverStatus, updateUptimeBase, worldSelection]);

  // Worlds actions
  const renameWorld = useCallback((worldId: string, newName: string) => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher required to rename worlds.');
      return;
    }
    const clean = newName.trim();
    if (!clean) return;
    const nowIso = new Date().toISOString();
    setWorlds((prev) => prev.map((w) => (w.id === worldId ? { ...w, name: clean, updatedAt: nowIso } : w)));
    recordActivity('worlds', 'Renamed world', `Renamed world ${worldId} to "${clean}".`);
    notify('success', 'World renamed', `"${clean}" updated in simulated library.`);
  }, [capabilities.canOperate, notify, recordActivity]);

  const assignWorldVersion = useCallback((worldId: string, version: string) => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher required.');
      return;
    }
    const nowIso = new Date().toISOString();
    setWorlds((prev) =>
      prev.map((w) => (w.id === worldId ? { ...w, version, status: 'ready', updatedAt: nowIso } : w)),
    );
    setDiagnostics((prev) =>
      prev.map((chk) =>
        chk.id === 'chk-legacy-world'
          ? { ...chk, status: 'ok', detail: 'All managed worlds have assigned BDS builds.', metric: '0 unassigned', checkedAt: nowIso }
          : chk,
      ),
    );
    recordActivity('worlds', 'Assigned BDS version', `Assigned BDS ${version} to world ${worldId}.`);
    notify('success', 'Version assigned', `World is now marked Ready for BDS ${version}.`);
  }, [capabilities.canOperate, notify, recordActivity]);

  const deleteWorld = useCallback((worldId: string) => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner accounts can delete worlds.');
      return;
    }
    const target = worlds.find((w) => w.id === worldId);
    if (!target) return;
    setWorlds((prev) => prev.filter((w) => w.id !== worldId));
    setPacks((prev) => prev.filter((p) => p.worldId !== worldId));
    recordActivity('worlds', 'Deleted world (Simulated)', `Removed "${target.name}" (${target.folder}) from library.`);
    notify('warning', 'World removed', `"${target.name}" deleted from simulated preview.`);
  }, [capabilities.canAdmin, notify, recordActivity, worlds]);

  const importSimulatedWorld = useCallback((name: string, version: string, sizeMiB = 148) => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher required.');
      return;
    }
    const cleanName = name.trim() || 'Imported Realm';
    const folder = cleanName.replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 24) || 'ImportedRealm';
    const nowIso = new Date().toISOString();
    const created: ManagedWorld = {
      id: nextId('world'),
      name: cleanName,
      folder,
      version: version || null,
      seed: null,
      configuration: null,
      source: 'imported',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastUsedAt: null,
      status: version ? 'ready' : 'unassigned',
      sizeBytes: sizeMiB * MIB,
      lastModifiedAt: nowIso,
      dbSizeBytes: Math.round(sizeMiB * 0.92 * MIB),
      packsSizeBytes: Math.round(sizeMiB * 0.08 * MIB),
      backupCount: 0,
    };
    setWorlds((prev) => [created, ...prev]);
    recordActivity('worlds', 'Imported .mcworld (Simulated)', `Added "${cleanName}" (${sizeMiB} MiB) to world library.`);
    notify('success', 'World imported (Simulated)', `"${cleanName}" added to your library.`);
    return created;
  }, [capabilities.canOperate, notify, recordActivity]);

  const togglePack = useCallback((worldId: string, uuid: string) => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner can enable/disable packs.');
      return;
    }
    const worldPacks = packs.filter((p) => p.worldId === worldId);
    const target = worldPacks.find((p) => p.uuid === uuid);
    if (!target) return;
    const verdict = canToggleBedrockPack(target, worldPacks);
    if (!verdict.allowed) {
      notify('warning', 'Dependency conflict', verdict.reason ?? 'Pack toggle blocked.');
      return;
    }
    setPacks((prev) =>
      prev.map((pack) =>
        pack.worldId === worldId && pack.uuid === uuid ? { ...pack, active: !pack.active } : pack,
      ),
    );
    recordActivity('worlds', `${target.active ? 'Disabled' : 'Enabled'} ${target.kind} pack`, `${target.name} v${target.version.join('.')}`);
    notify('success', target.active ? 'Pack disabled' : 'Pack enabled', target.name);
  }, [capabilities.canAdmin, notify, packs, recordActivity]);

  const importSimulatedPack = useCallback((worldId: string, name: string, kind: 'resource' | 'behavior') => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner can import packs.');
      return;
    }
    const cleanName = name.trim() || `Custom ${kind === 'resource' ? 'Resource' : 'Behavior'} Pack`;
    const newPack: ManagedBedrockPack = {
      uuid: crypto?.randomUUID ? crypto.randomUUID() : nextId('uuid'),
      worldId,
      name: cleanName,
      description: `Simulated ${kind} pack validated from uploaded .mcpack archive preview.`,
      kind,
      version: [1, 0, 0],
      sizeBytes: 4 * MIB,
      dependencies: [],
      active: false,
    };
    setPacks((prev) => [...prev, newPack]);
    recordActivity('worlds', 'Imported Bedrock pack (Simulated)', `Validated "${cleanName}" (${kind}) for world ${worldId}.`);
    notify('success', 'Pack imported (Simulated)', `"${cleanName}" added in inactive state.`);
  }, [capabilities.canAdmin, notify, recordActivity]);

  // Diagnostics & AI actions
  const computeUpdatedDiagnosticCheck = useCallback((chk: DiagnosticCheckItem, nowIso: string): DiagnosticCheckItem => {
    const unassignedCount = worlds.filter((w) => !w.version).length;
    if (chk.id === 'chk-legacy-world') {
      return {
        ...chk,
        status: unassignedCount > 0 ? 'warning' : 'ok',
        detail: unassignedCount > 0 ? `${unassignedCount} world(s) awaiting BDS version assignment.` : 'All worlds assigned.',
        metric: `${unassignedCount} unassigned`,
        checkedAt: nowIso,
      };
    }
    if (chk.id === 'chk-udp') {
      return {
        ...chk,
        status: serverStatus === 'running' && tunnel.status === 'running' ? 'ok' : 'warning',
        detail: serverStatus === 'running' ? 'Simulated RakNet UDP probe answered cleanly.' : 'Server stopped; UDP listener idle.',
        metric: serverStatus === 'running' ? '18 ms' : 'Idle',
        checkedAt: nowIso,
      };
    }
    if (chk.id === 'chk-chatbot') {
      const supported = CHATBOT_SUPPORTED_BUILDS.has(activeConfig.version);
      return {
        ...chk,
        status: supported && serverStatus === 'running' ? 'ok' : 'warning',
        detail: supported ? 'Protocol 898 compatible build active.' : `Build ${activeConfig.version} outside 1.21.130.x target.`,
        metric: `${chatbotDailyUsed} / 100 req`,
        checkedAt: nowIso,
      };
    }
    return { ...chk, checkedAt: nowIso };
  }, [activeConfig.version, chatbotDailyUsed, serverStatus, tunnel.status, worlds]);

  const rerunDiagnostics = useCallback(() => {
    if (diagnosticsRunning) return;
    const snapshot = diagnostics;
    if (snapshot.length === 0) return;

    setDiagnosticsRunning(true);
    setDiagnosticsProgress(8);
    setActiveDiagnosticCheckId(snapshot[0]?.id ?? null);

    const updatedChecks = snapshot.map((chk) => computeUpdatedDiagnosticCheck(chk, new Date().toISOString()));
    const stepMs = 95;

    updatedChecks.forEach((nextCheck, index) => {
      scheduleTimeout(() => {
        setActiveDiagnosticCheckId(nextCheck.id);
        setDiagnosticsProgress(Math.round(((index + 1) / updatedChecks.length) * 92));
        setDiagnostics((prev) =>
          prev.map((item) => (item.id === nextCheck.id ? nextCheck : item)),
        );

        if (index === updatedChecks.length - 1) {
          scheduleTimeout(() => {
            const completedAt = new Date().toISOString();
            const overallStatus = computeOverallDiagnosticStatus(updatedChecks);
            const report: DiagnosticReportSummary = {
              id: `rep-${Math.floor(242 + Math.random() * 700)}`,
              createdAt: completedAt,
              trigger: 'manual',
              overallStatus,
              passedCount: updatedChecks.filter((c) => c.status === 'ok').length,
              warningCount: updatedChecks.filter((c) => c.status === 'warning').length,
              failedCount: updatedChecks.filter((c) => c.status === 'failed').length,
              bdsVersion: activeConfig.version,
              durationMs: Math.round(320 + Math.random() * 260),
              summary: `Manual diagnostic sweep completed (${overallStatus.toUpperCase()}).`,
              highlights: updatedChecks.slice(0, 3).map((c) => `${c.label}: ${c.detail}`),
            };
            setDiagnosticReports((prev) => [report, ...prev.slice(0, 9)]);
            setDiagnosticsRunning(false);
            setDiagnosticsProgress(100);
            setActiveDiagnosticCheckId(null);
            notify(
              overallStatus === 'ok' ? 'success' : 'warning',
              'Diagnostics refreshed',
              `${report.passedCount} passed, ${report.warningCount} warnings, ${report.failedCount} failed.`,
            );
          }, 140);
        }
      }, index * stepMs);
    });
  }, [activeConfig.version, computeUpdatedDiagnosticCheck, diagnostics, diagnosticsRunning, notify, scheduleTimeout]);

  const runSingleDiagnosticCheck = useCallback((checkId: string) => {
    const target = diagnostics.find((c) => c.id === checkId);
    if (!target || diagnosticsRunning) return;
    setActiveDiagnosticCheckId(checkId);
    scheduleTimeout(() => {
      const nowIso = new Date().toISOString();
      const refreshed = computeUpdatedDiagnosticCheck(target, nowIso);
      setDiagnostics((prev) =>
        prev.map((item) => (item.id === checkId ? refreshed : item)),
      );
      setActiveDiagnosticCheckId((current) => (current === checkId ? null : current));
      notify(refreshed.status === 'ok' ? 'success' : 'warning', `Checked ${refreshed.label}`, refreshed.detail);
    }, 260);
  }, [computeUpdatedDiagnosticCheck, diagnostics, diagnosticsRunning, notify, scheduleTimeout]);

  const toggleSimulatedFault = useCallback((checkId: string) => {
    const nowIso = new Date().toISOString();
    setDiagnostics((prev) =>
      prev.map((item) => {
        if (item.id !== checkId) return item;
        const nextStatus = item.status === 'ok' ? 'failed' : 'ok';
        return {
          ...item,
          status: nextStatus,
          detail: nextStatus === 'failed'
            ? 'Simulated fault injected for previewing degraded health states.'
            : 'Simulated check restored to passing baseline.',
          checkedAt: nowIso,
        };
      }),
    );
  }, []);

  const startChatbotLink = useCallback(() => {
    if (!capabilities.canOperate) return;
    setChatbotPendingCode('NEBU-4821');
    notify('info', 'Device code generated (Simulated)', 'Approve demo code NEBU-4821 to link assistant.');
  }, [capabilities.canOperate, notify]);

  const approveChatbotLink = useCallback(() => {
    setChatbotPendingCode(null);
    setChatbotLinked(true);
    pushLog('CHATBOT', 'Simulated Microsoft account linked cleanly for protocol 898.', 'success');
    notify('success', 'Assistant linked (Simulated)', 'In-game !aide and ".. " commands active.');
  }, [notify, pushLog]);

  const unlinkChatbot = useCallback(() => {
    setChatbotPendingCode(null);
    setChatbotLinked(false);
    pushLog('CHATBOT', 'Simulated assistant account unlinked.', 'warn');
    notify('info', 'Assistant unlinked', 'Device token cleared from simulated state.');
  }, [notify, pushLog]);

  const testChatbotPrompt = useCallback(() => {
    setChatbotDailyUsed((prev) => Math.min(100, prev + 1));
    pushLog('CHAT', '<LyraVex> .. how do nether portals scale?', 'info');
    scheduleTimeout(() => {
      pushLog('CHATBOT', '1 block in the Nether equals 8 blocks in the Overworld (X/Z axes).', 'success');
    }, 350);
    notify('success', 'Simulated chat query sent', 'Check Console for simulated reply.');
  }, [notify, pushLog, scheduleTimeout]);

  // Operations actions
  const runNetworkProbe = useCallback(() => {
    if (networkProbeRunning) return;
    setNetworkProbeRunning(true);
    scheduleTimeout(() => {
      const nowIso = new Date().toISOString();
      if (serverStatus !== 'running') {
        setLastProbe({
          status: 'server-stopped',
          source: 'local',
          target: '127.0.0.1:19132',
          latencyMs: null,
          serverName: null,
          checkedAt: nowIso,
          message: 'Simulated Bedrock server is stopped — UDP port 19132 not listening.',
        });
        setNetworkProbeRunning(false);
        notify('warning', 'Probe skipped', 'Start the simulated server first to ping UDP 19132.');
        return;
      }
      const latency = Math.round(14 + Math.random() * 14);
      setLastProbe({
        status: 'reachable',
        source: 'tunnel',
        target: tunnel.address ?? '127.0.0.1:19132',
        latencyMs: latency,
        serverName: activeConfig.serverName,
        checkedAt: nowIso,
        message: `Simulated Unconnected Pong OK in ${latency} ms.`,
      });
      setNetworkProbeRunning(false);
      recordActivity('network', 'Ran UDP network probe', `Verified ${tunnel.address ?? '127.0.0.1:19132'} in ${latency} ms.`);
      notify('success', 'UDP probe succeeded', `Simulated pong latency: ${latency} ms.`);
    }, 340);
  }, [activeConfig.serverName, networkProbeRunning, notify, recordActivity, scheduleTimeout, serverStatus, tunnel.address]);

  const switchTunnelProvider = useCallback((provider: TunnelProvider) => {
    if (!capabilities.canOperate) return;
    const addressMap: Record<TunnelProvider, string> = {
      portwarp: 'play.nebula-demo.net:19132',
      localtonet: 'eu-1.localtonet-demo.net:41932',
      playit: 'nebula-realm.at.joinmc-demo.link:19132',
    };
    setTunnel({
      ...DEFAULT_TUNNEL,
      provider,
      status: 'running',
      address: addressMap[provider],
      lastCheckedAt: new Date().toISOString(),
      note: `Simulated ${provider.toUpperCase()} UDP relay configuration.`,
    });
    recordActivity('network', `Switched tunnel provider`, `Selected ${provider} (${addressMap[provider]}).`);
    notify('success', 'Tunnel provider updated', `Now previewing ${provider}.`);
  }, [capabilities.canOperate, notify, recordActivity]);

  const createSnapshot = useCallback((worldId: string, reason: SnapshotReason = 'manual') => {
    if (!capabilities.canOperate) {
      notify('error', 'Action restricted', 'Operator role or higher required.');
      return;
    }
    const world = worlds.find((w) => w.id === worldId) ?? activeWorld;
    if (!world) return;

    const finalizeSnapshot = () => {
      const nowIso = new Date().toISOString();
      const snap: WorldSnapshot = {
        id: `snap-${nowIso.slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 8999)}`,
        worldId: world.id,
        worldName: world.name,
        createdAt: nowIso,
        reason,
        sizeBytes: Math.round(world.sizeBytes * 0.82),
        checksumShort: Math.random().toString(16).slice(2, 10),
      };
      setSnapshots((prev) => [snap, ...prev]);
      setWorlds((prev) => prev.map((w) => (w.id === world.id ? { ...w, backupCount: w.backupCount + 1 } : w)));
      pushLog('SNAPSHOT', `Simulated ${serverStatus === 'running' ? 'online save hold/query/resume' : 'offline'} snapshot "${snap.id}" created.`, 'success');
      recordActivity('snapshots', 'Created world snapshot', `Archived "${world.name}" (${snap.id}).`);
      notify('success', 'Snapshot created (Simulated)', `${world.name} archived.`);
    };

    if (reason === 'manual') {
      if (snapshotCreating) return;
      setSnapshotCreating(true);
      scheduleTimeout(() => {
        finalizeSnapshot();
        setSnapshotCreating(false);
      }, 460);
      return;
    }

    finalizeSnapshot();
  }, [activeWorld, capabilities.canOperate, notify, pushLog, recordActivity, scheduleTimeout, serverStatus, snapshotCreating, worlds]);

  const restoreSnapshot = useCallback((snapshotId: string) => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner can restore snapshots.');
      return;
    }
    if (serverStatus === 'running') {
      notify('warning', 'Stop server first', 'Restoring a snapshot requires Bedrock to be stopped.');
      return;
    }
    const target = snapshots.find((s) => s.id === snapshotId);
    if (!target) return;
    createSnapshot(target.worldId, 'before-restore');
    recordActivity('snapshots', 'Restored snapshot (Simulated)', `Restored "${target.worldName}" from ${target.id} after safety snapshot.`);
    notify('success', 'Snapshot restored (Simulated)', `"${target.worldName}" rolled back with safety backup.`);
  }, [capabilities.canAdmin, createSnapshot, notify, recordActivity, serverStatus, snapshots]);

  const deleteSnapshot = useCallback((snapshotId: string) => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner can delete snapshots.');
      return;
    }
    setSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
    recordActivity('snapshots', 'Deleted snapshot', `Removed archive ${snapshotId} from simulated storage.`);
    notify('info', 'Snapshot deleted', snapshotId);
  }, [capabilities.canAdmin, notify, recordActivity]);

  const simulateCrashRecovery = useCallback(() => {
    if (!capabilities.canOperate) return;
    setServerStatus('failed');
    setRecoveryState({ phase: 'waiting', attempts: 1, lastError: 'Simulated SIGABRT exit code 134' });
    pushLog('RECOVERY', 'Simulated unexpected Bedrock exit detected (code 134).', 'error');
    if (recoverySettings.restartAfterCrash) {
      notify('warning', 'Crash simulated', 'Recovery backoff initiated — auto-restarting in 1.5s.');
      scheduleTimeout(() => {
        setRecoveryState({ phase: 'starting', attempts: 1, lastError: null });
        setServerStatus('running');
        updateUptimeBase(1);
        pushLog('RECOVERY', 'Simulated crash recovery succeeded on attempt 1.', 'success');
        recordActivity('lifecycle', 'Crash recovery succeeded', 'Simulated auto-restart recovered Bedrock after unexpected exit.');
        scheduleTimeout(() => setRecoveryState({ phase: 'idle', attempts: 0, lastError: null }), 800);
      }, 1500);
    } else {
      notify('error', 'Crash simulated', 'Auto-restart is disabled in Restart Policy.');
    }
  }, [capabilities.canOperate, notify, pushLog, recordActivity, recoverySettings.restartAfterCrash, scheduleTimeout, updateUptimeBase]);

  const togglePlayerOp = useCallback((playerId: string) => {
    if (!capabilities.canAdmin) {
      notify('error', 'Admin required', 'Only Admin or Owner can toggle operator status.');
      return;
    }
    setPlayers((prev) =>
      prev.map((p) => {
        if (p.id !== playerId) return p;
        const nextOp = !p.isOperator;
        pushLog('BDS', `${nextOp ? 'Opped' : 'De-opped'}: ${p.name} (simulated)`, 'info');
        recordActivity('security', nextOp ? 'Granted operator' : 'Revoked operator', `${p.name} (${p.xuid})`);
        return { ...p, isOperator: nextOp };
      }),
    );
  }, [capabilities.canAdmin, notify, pushLog, recordActivity]);

  const togglePlayerPresence = useCallback((playerId: string) => {
    if (!capabilities.canOperate) return;
    setPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId
          ? {
              ...p,
              online: !p.online,
              pingMs: p.online ? null : Math.round(22 + Math.random() * 35),
              lastSeenAt: new Date().toISOString(),
            }
          : p,
      ),
    );
  }, [capabilities.canOperate]);

  const addDemoAccount = useCallback((username: string, accountRole: Exclude<PanelRole, 'owner'>) => {
    if (!capabilities.isOwner) {
      notify('error', 'Owner required', 'Only Owner can create or revoke panel accounts.');
      return;
    }
    const clean = username.trim().toLowerCase();
    if (!clean) return;
    const created: DemoAccount = {
      id: nextId('acc'),
      username: clean,
      role: accountRole,
      createdAt: new Date().toISOString(),
      note: 'Demo UI preview account (no real credentials)',
    };
    setDemoAccounts((prev) => [...prev, created]);
    recordActivity('security', 'Created demo account', `Added ${clean} with role ${accountRole}.`);
    notify('success', 'Demo account added', `${clean} (${accountRole})`);
  }, [capabilities.isOwner, notify, recordActivity]);

  const revokeDemoAccount = useCallback((id: string) => {
    if (!capabilities.isOwner) return;
    setDemoAccounts((prev) => prev.filter((a) => a.id !== id));
    recordActivity('security', 'Revoked demo account', `Removed account ${id}.`);
    notify('info', 'Demo account removed', 'Session preview updated.');
  }, [capabilities.isOwner, notify, recordActivity]);

  // Console controls
  const sendConsoleCommand = useCallback((command: string) => {
    if (!capabilities.canOperate) {
      notify('error', 'Read-only role', 'Viewer role cannot send Bedrock commands.');
      return;
    }
    const trimmed = command.trim();
    if (!trimmed) return;
    pushLog('EXEC', `> ${trimmed}`, 'exec');
    const result = simulateBedrockCommandResponse(trimmed, {
      serverStatus,
      serverName: activeConfig.serverName,
      version: activeConfig.version,
      worldName: activeWorld?.name ?? activeConfig.levelName,
      players,
    });
    result.lines.forEach((line) => pushLog(result.tag, line, result.level));
    recordActivity('lifecycle', 'Sent console command', `/${trimmed.replace(/^\//, '')}`);
  }, [activeConfig.levelName, activeConfig.serverName, activeConfig.version, activeWorld?.name, capabilities.canOperate, notify, players, pushLog, recordActivity, serverStatus]);

  const togglePauseConsole = useCallback(() => {
    if (consolePaused) {
      setConsoleLogs((prev) => [...prev, ...pausedBufferedLogs].slice(-300));
      setPausedBufferedLogs([]);
      setConsolePaused(false);
    } else {
      setConsolePaused(true);
    }
  }, [consolePaused, pausedBufferedLogs]);

  const clearConsoleView = useCallback(() => {
    setConsoleLogs([]);
    setPausedBufferedLogs([]);
    notify('info', 'Local view cleared', 'Only browser console output was cleared; simulated server logs remain intact.');
  }, [notify]);

  const reconnectConsole = useCallback(() => {
    setConsoleConnected('reconnecting');
    scheduleTimeout(() => {
      setConsoleConnected('connected');
      pushLog('PANEL', 'Reconnected to simulated Bedrock console stream.', 'success');
    }, 550);
  }, [pushLog, scheduleTimeout]);

  const markAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }, []);

  const dismissNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const copyText = useCallback(async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify('success', `${label} copied`, value);
    } catch {
      notify('info', `${label}`, value);
    }
  }, [notify]);

  return {
    // Navigation & Auth preview
    activeTab,
    setActiveTab,
    demoLocked,
    setDemoLocked,
    unlockDemo,
    role,
    demoUser,
    switchDemoRole,
    capabilities,

    // Server & Config
    versions: BDS_VERSION_CATALOG,
    serverStatus,
    uptimeSeconds,
    getUptimeSeconds,
    subscribeUptime,
    networkMbps,
    diskFreeGiB,
    setDiskFreeGiB,
    pipelineStep,
    pipelineBusy,
    activeConfig,
    draftConfig,
    setDraftConfig,
    worldSelection,
    setWorldSelection,
    worlds,
    activeWorld,
    packs,
    startServer,
    stopServer,
    restartServer,
    saveDraftSettingsOnly,
    simulateDeploy,

    // Worlds
    renameWorld,
    assignWorldVersion,
    deleteWorld,
    importSimulatedWorld,
    togglePack,
    importSimulatedPack,

    // Telemetry & Console
    metricHistory,
    currentCpuPercent,
    currentMemoryBytes,
    consoleLogs,
    consoleConnected,
    consolePaused,
    pausedBufferCount: pausedBufferedLogs.length,
    sendConsoleCommand,
    togglePauseConsole,
    clearConsoleView,
    reconnectConsole,

    // Diagnostics & AI
    diagnostics,
    diagnosticReports,
    diagnosticsRunning,
    diagnosticsProgress,
    activeDiagnosticCheckId,
    chatbotSnapshot,
    rerunDiagnostics,
    runSingleDiagnosticCheck,
    toggleSimulatedFault,
    startChatbotLink,
    approveChatbotLink,
    unlinkChatbot,
    testChatbotPrompt,

    // Operations
    tunnel,
    lastProbe,
    networkProbeRunning,
    runNetworkProbe,
    switchTunnelProvider,
    snapshots,
    snapshotCreating,
    snapshotSettings,
    setSnapshotSettings,
    createSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    restartSettings,
    setRestartSettings,
    recoverySettings,
    setRecoverySettings,
    recoveryState,
    simulateCrashRecovery,
    monitoringSettings,
    setMonitoringSettings,
    monitoringAlerts,
    players,
    togglePlayerOp,
    togglePlayerPresence,
    demoAccounts,
    addDemoAccount,
    revokeDemoAccount,
    activityEvents,

    // Notifications, Preferences, Toasts
    notifications,
    unreadNotificationCount: notifications.filter((n) => !n.read).length,
    markAllNotificationsRead,
    dismissNotification,
    preferences,
    setPreferences,
    toasts,
    notify,
    dismissToast,
    copyText,
  };
}

export type PanelSimulation = ReturnType<typeof usePanelSimulation>;
