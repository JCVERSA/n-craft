import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { AboutModal } from '../components/AboutModal.tsx';
import { useDialogs } from '../components/DialogProvider.tsx';
import type { GlideSelectOption } from '../components/GlideSelect.tsx';
import { NebulaBrandMark } from '../components/NebulaBrandMark.tsx';
import { NetherAmbientBackground } from '../components/NetherAmbientBackground.tsx';
import { LiveDashboardShell, type LivePreferences } from '../components/LiveDashboardShell.tsx';
import SwipeToast from '../components/SwipeToast.jsx';
import { login as loginToPanel, logout as logoutFromPanel, restoreSession } from '../api/auth.ts';
import { advanceSessionEpoch, captureSessionGuard, isInterruptedRequest, onSessionUnauthorized } from '../api/client.ts';
import { consoleWebSocketUrl, parseConsoleMessage } from '../api/console.ts';
import { parseRestartResult, parseResumePreflight, parseStatusResponse, parseVersionList, parseWorld, parseWorldList, parseWorldSwitchRecoveryResult, parseWorldSwitchResult } from '../api/contracts.ts';
import { permissionsForSession } from '../api/permissions.ts';
import type {
  AuthStatus,
  ChatbotSnapshot,
  ConsoleLog,
  DeployConfiguration,
  ManagedBedrockPack,
  ManagedWorld,
  PanelRole,
  PersistentPanelState,
  WorldBedrockPacksSnapshot,
} from '../types/backend.ts';
import {
  appendMetricSample,
  loadMetricHistory,
  saveMetricHistory,
  type BedrockMetricSample,
} from '../utils/metricHistory.ts';
import { OverviewPanel } from './panel/OverviewPanel.tsx';
import { PanelLoginView } from './panel/PanelLoginView.tsx';
import { AdvancedBedrockControls, RuntimeSettingsControls } from './panel/ServerSettingsControls.tsx';
import { PanelLoadingFallback, StatusPill } from './panel/PanelPrimitives.tsx';
import {
  ApiError,
  apiRequest,
  areJsonValuesEqual,
  defaultConfiguration,
  formatBytes,
  getMetricStorage,
  getWorldSettingsConfirmation,
  hasConfigurationSettingsChanged,
  hasDeployConfigurationChanged,
  haveSameConsoleLogIds,
  initialPanelTab,
  isValidForm,
  PANEL_TABS,
  panelTabFromHash,
  pipelineSteps,
  statusLabel,
  type PanelTabId,
  type PanelToast,
  type PanelToastTone,
  type PublicVersion,
  type StatusResponse,
} from './panel/panelHelpers.ts';

const DeployPanel = lazy(() => import('./panel/DeployPanel.tsx'));
const WorldsPanel = lazy(() => import('./panel/WorldsPanel.tsx'));
const DiagnosticsPanel = lazy(() => import('./panel/DiagnosticsPanel.tsx'));
const OperationsView = lazy(() => import('./OperationsView.tsx'));
const ConsolePanel = lazy(() => import('./panel/ConsolePanel.tsx'));
const PixelStudioView = lazy(() => import('./PixelStudioView.tsx'));

const PANEL_TOAST_LOOKS: Record<PanelToastTone, { background: string; fuse: string; icon: ReactNode }> = {
  success: { background: 'rgba(18, 34, 28, 0.98)', fuse: '#9be6b0', icon: <CheckCircle2 size={17} /> },
  warning: { background: 'rgba(43, 31, 18, 0.98)', fuse: '#ffb875', icon: <AlertTriangle size={17} /> },
  error: { background: 'rgba(47, 22, 27, 0.98)', fuse: '#ff7f79', icon: <AlertTriangle size={17} /> },
  info: { background: 'rgba(28, 22, 39, 0.98)', fuse: '#c5a0ff', icon: <Info size={17} /> },
};

export function LivePanelView() {
  const dialogs = useDialogs();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [preferences, setPreferences] = useState<LivePreferences>(() => {
    const defaults = { autoScrollConsole: true, showMetricSeconds: true, sidebarCollapsed: false, ambientGlow: true, compactDensity: false };
    try {
      const saved = JSON.parse(window.localStorage.getItem('ncraft-live-preferences') ?? '{}') as Record<string, unknown>;
      for (const key of Object.keys(defaults) as Array<keyof LivePreferences>) if (typeof saved[key] === 'boolean') defaults[key] = saved[key] as boolean;
    } catch { /* Keep browser-only defaults if storage is unavailable. */ }
    return defaults;
  });
  useEffect(() => {
    try { window.localStorage.setItem('ncraft-live-preferences', JSON.stringify(preferences)); } catch { /* Optional browser preference. */ }
  }, [preferences]);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const authStatusRef = useRef<AuthStatus | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [authRetry, setAuthRetry] = useState(0);
  const panelRole: PanelRole | null = authStatus?.authenticated ? authStatus.role : null;
  const { canOperate, canAdmin } = permissionsForSession(authStatus);
  const [activeSection, setActiveSection] = useState<PanelTabId>(initialPanelTab);
  const previousActiveSectionRef = useRef(activeSection);
  const animatePanelEntry = previousActiveSectionRef.current !== activeSection;
  const [token, setToken] = useState('');
  const [loginUsername, setLoginUsername] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const statusRequestRef = useRef(0);
  const [metricHistory, setMetricHistory] = useState<BedrockMetricSample[]>(() => loadMetricHistory(getMetricStorage()));
  const reduceMotion = Boolean(useReducedMotion());
  const [panelToasts, setPanelToasts] = useState<PanelToast[]>([]);
  const toastSequenceRef = useRef(0);

  const pushPanelToast = useCallback((toast: Omit<PanelToast, 'id'>) => {
    const next = { ...toast, id: ++toastSequenceRef.current };
    setPanelToasts((current) => [...current.slice(-2), next]);
  }, []);

  const dismissPanelToast = useCallback((id: number) => {
    setPanelToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notifyPanel = useCallback((tone: PanelToastTone, title: string, description: string) => {
    pushPanelToast({ tone, title, description });
  }, [pushPanelToast]);

  const switchPanel = useCallback((nextTab: PanelTabId) => {
    setActiveSection(nextTab);
    if (typeof window === 'undefined') return;
    const nextHash = `#${nextTab}`;
    if (window.location.hash !== nextHash) window.history.pushState({ ncraftTab: nextTab }, '', nextHash);
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [reduceMotion]);

  const handleMobileTabKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>, currentTab: PanelTabId) => {
    const currentIndex = PANEL_TABS.findIndex((tab) => tab.id === currentTab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % PANEL_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + PANEL_TABS.length) % PANEL_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = PANEL_TABS.length - 1;
    else return;
    event.preventDefault();
    const nextTab = PANEL_TABS[nextIndex]!;
    switchPanel(nextTab.id);
    window.requestAnimationFrame(() => document.getElementById(`mobile-tab-${nextTab.id}`)?.focus());
  }, [switchPanel]);

  const [versions, setVersions] = useState<PublicVersion[]>([]);
  const deploymentVersionOptions = useMemo<GlideSelectOption[]>(() => versions.map((version) => ({
    value: version.version,
    label: version.label,
    tag: version.releaseDate ?? `Client ${version.clientVersion}`,
  })), [versions]);
  const worldVersionOptions = useMemo<GlideSelectOption[]>(() => versions.map((version) => ({
    value: version.version,
    label: `BDS ${version.version}`,
    tag: `client ${version.clientVersion}`,
  })), [versions]);
  const [worlds, setWorlds] = useState<ManagedWorld[]>([]);
  const [worldsLoad, setWorldsLoad] = useState<'loading' | 'ready' | 'error'>('loading');
  const worldRequestRef = useRef(0);
  const initialWorldSelectionRef = useRef(false);
  const initialImportVersionRef = useRef(false);
  const [packWorldId, setPackWorldId] = useState('');
  const [worldPacks, setWorldPacks] = useState<ManagedBedrockPack[]>([]);
  const [worldPackLoading, setWorldPackLoading] = useState(false);
  const [worldPackFile, setWorldPackFile] = useState<File | null>(null);
  const [configuration, setConfiguration] = useState<DeployConfiguration>(defaultConfiguration);
  const [selectedWorldId, setSelectedWorldId] = useState<string | null>(null);
  const [worldEditId, setWorldEditId] = useState<string | null>(null);
  const [newWorldName, setNewWorldName] = useState('Nouveau monde');
  const [worldImportFile, setWorldImportFile] = useState<File | null>(null);
  const [worldImportName, setWorldImportName] = useState('');
  const [worldImportVersion, setWorldImportVersion] = useState('');
  const [worldBusyId, setWorldBusyId] = useState<string | null>(null);
  const [resumePreflight, setResumePreflight] = useState<{ id: string; name: string; version: string } | null>(null);
  const preflightIntentRef = useRef<symbol | null>(null);
  const preflightGenerationRef = useRef(0);
  const [worldSwipeNonce, setWorldSwipeNonce] = useState<Record<string, number>>({});
  const [worldManagerError, setWorldManagerError] = useState('');
  const [renameWorldId, setRenameWorldId] = useState<string | null>(null);
  const [renameWorldValue, setRenameWorldValue] = useState('');
  const [assignWorldVersion, setAssignWorldVersion] = useState<Record<string, string>>({});
  const configTouchedRef = useRef(false);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [statusReadError, setStatusReadError] = useState('');
  const [catalogReadError, setCatalogReadError] = useState('');
  const [chatbotBusy, setChatbotBusy] = useState(false);
  const [chatbotFeedback, setChatbotFeedback] = useState('');
  const [busyAction, setBusyAction] = useState<'deploy' | 'save-config' | 'start' | 'stop' | 'restart' | 'switch' | 'recover-world' | 'playit' | 'portwarp' | 'logout' | null>(null);
  // Also guard the interval before React renders, including confirmation dialogs.
  const lifecycleIntentRef = useRef<symbol | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLog[]>([]);
  const [consoleConnected, setConsoleConnected] = useState(false);
  const [command, setCommand] = useState('');
  const [consoleError, setConsoleError] = useState('');
  const socketRef = useRef<WebSocket | null>(null);
  const logViewportRef = useRef<HTMLDivElement>(null);
  const worldImportInputRef = useRef<HTMLInputElement>(null);
  const worldPackInputRef = useRef<HTMLInputElement>(null);

  const clearPrivatePanelData = useCallback(() => {
    dialogs.dismissAll();
    setStatus(null);
    statusRequestRef.current += 1;
    setWorlds([]);
    setWorldsLoad('loading');
    worldRequestRef.current += 1;
    initialWorldSelectionRef.current = false;
    initialImportVersionRef.current = false;
    setVersions([]);
    setWorldPacks([]);
    setWorldPackLoading(false);
    setSelectedWorldId(null);
    setWorldEditId(null);
    setPackWorldId('');
    setWorldImportFile(null);
    setWorldImportName('');
    setWorldImportVersion('');
    setWorldPackFile(null);
    setNewWorldName('Nouveau monde');
    setRenameWorldId(null);
    setRenameWorldValue('');
    setAssignWorldVersion({});
    setWorldSwipeNonce({});
    setWorldBusyId(null);
    setResumePreflight(null);
    preflightIntentRef.current = null;
    preflightGenerationRef.current += 1;
    setBusyAction(null);
    lifecycleIntentRef.current = null;
    setChatbotBusy(false);
    setChatbotFeedback('');
    setConsoleLogs([]);
    setConsoleConnected(false);
    setCommand('');
    setConsoleError('');
    setFormError('');
    setWorldManagerError('');
    setNotice('');
    setStatusReadError('');
    setCatalogReadError('');
    setPanelToasts([]);
    setConfiguration(defaultConfiguration);
    configTouchedRef.current = false;
  }, [dialogs]);

  const applySession = useCallback((next: AuthStatus) => {
    const previous = authStatusRef.current;
    if (previous?.authenticated && (!next.authenticated || previous.role !== next.role || previous.username !== next.username)) {
      advanceSessionEpoch();
      clearPrivatePanelData();
      if (!next.authenticated) setLoginError('La session a expiré. Connecte-toi à nouveau.');
    }
    authStatusRef.current = next;
    setAuthStatus(next);
    setAuthenticated(next.authenticated);
  }, [clearPrivatePanelData]);

  const expireSession = useCallback(() => {
    advanceSessionEpoch();
    const previous = authStatusRef.current;
    const next = previous ? { ...previous, authenticated: false, role: null, username: null } : null;
    authStatusRef.current = next;
    setAuthStatus(next);
    setAuthenticated(false);
    setToken('');
    setLoginError('La session a expiré. Connecte-toi à nouveau.');
    clearPrivatePanelData();
  }, [clearPrivatePanelData]);

  useEffect(() => onSessionUnauthorized(expireSession), [expireSession]);

  const tunnelProvider = status?.tunnelProvider ?? 'portwarp';
  const activeConfig = status?.state.activeConfig;
  const isExistingDeployment = Boolean(activeConfig);

  useEffect(() => {
    // A preflight is a point-in-time check, not a durable world selection.
    preflightGenerationRef.current += 1;
    setResumePreflight(null);
  }, [status?.state.server.status, status?.deployBusy, activeConfig?.version, activeConfig?.levelName, worlds]);

  const applyStatus = useCallback((nextStatus: StatusResponse) => {
    setStatus((current) => current && areJsonValuesEqual(current, nextStatus) ? current : nextStatus);
  }, []);
  const applyPanelState = useCallback((nextState: PersistentPanelState) => {
    setStatus((current) => {
      if (!current || areJsonValuesEqual(current.state, nextState)) return current;
      return { ...current, state: nextState };
    });
  }, []);
  const applyConfigurationIfChanged = useCallback((nextConfiguration: DeployConfiguration) => {
    setConfiguration((current) => hasDeployConfigurationChanged(current, nextConfiguration) ? nextConfiguration : current);
  }, []);

  useEffect(() => {
    previousActiveSectionRef.current = activeSection;
  }, [activeSection]);

  const isPipelineBusy = Boolean(
    status?.deployBusy
    || status?.state.pipeline.status === 'running'
    || busyAction === 'deploy'
    || busyAction === 'save-config'
    || busyAction === 'start'
    || busyAction === 'stop'
    || busyAction === 'restart'
    || busyAction === 'switch'
    || busyAction === 'recover-world',
  );
  const currentStepIndex = useMemo(
    () => pipelineSteps.findIndex((step) => step.id === status?.state.pipeline.step),
    [status?.state.pipeline.step],
  );

  const refreshWorlds = useCallback(async () => {
    const requestId = ++worldRequestRef.current;
    const isCurrentSession = captureSessionGuard();
    try {
      const result = await apiRequest('/api/server/worlds', { parse: parseWorldList });
      if (!isCurrentSession()) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (requestId !== worldRequestRef.current) return [];
      // Keep an unchanged list stable so a routine poll does not invalidate a
      // point-in-time preflight, but discard that result when the list changes.
      setWorlds((current) => areJsonValuesEqual(current, result.worlds) ? current : result.worlds);
      setWorldsLoad('ready');
      setWorldManagerError('');
      return result.worlds;
    } catch (error) {
      // Do not let callers continue with old privileged payloads after a role change.
      if (isInterruptedRequest(error)) throw error;
      if (!isCurrentSession()) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (requestId === worldRequestRef.current) {
        setWorlds([]);
        setWorldsLoad('error');
        setWorldManagerError((error as Error).message);
      }
      return [];
    }
  }, []);

  const handleResumePreflight = async (world: ManagedWorld) => {
    if (preflightIntentRef.current || worldBusyId !== null) return;
    const intent = Symbol('world-preflight');
    preflightIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    const generation = preflightGenerationRef.current;
    const busyKey = `preflight-${world.id}`;
    setWorldBusyId(busyKey);
    setWorldManagerError('');
    setResumePreflight(null);
    try {
      const result = await apiRequest(`/api/server/worlds/${encodeURIComponent(world.id)}/resume-preflight`, { parse: parseResumePreflight });
      if (!isCurrentSession() || generation !== preflightGenerationRef.current) return;
      if (result.world.id !== world.id) throw new Error('La vérification retournée ne correspond pas au monde demandé.');
      setResumePreflight(result.world);
    } catch (error) {
      if (isCurrentSession() && generation === preflightGenerationRef.current && !isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (preflightIntentRef.current === intent) preflightIntentRef.current = null;
      if (isCurrentSession()) setWorldBusyId((current) => current === busyKey ? null : current);
    }
  };

  const fetchWorldPacks = useCallback(async (worldId: string) => (
    apiRequest<WorldBedrockPacksSnapshot>(`/api/server/worlds/${encodeURIComponent(worldId)}/packs`)
  ), []);

  const refreshStatus = useCallback(async (forceConfiguration = false) => {
    const requestId = ++statusRequestRef.current;
    const isCurrentSession = captureSessionGuard();
    try {
      const next = await apiRequest('/api/server/status', { parse: parseStatusResponse });
      // A slow poll must not replace a newer manual/post-operation refresh.
      if (!isCurrentSession()) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (requestId !== statusRequestRef.current) return;
      applyStatus(next);
      setStatusReadError('');
      const nextActiveConfig = next.state.activeConfig;
      if (nextActiveConfig && (!configTouchedRef.current || forceConfiguration)) {
        applyConfigurationIfChanged(nextActiveConfig);
      }
    } catch (error) {
      if (isInterruptedRequest(error)) throw error;
      if (!isCurrentSession()) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (requestId !== statusRequestRef.current) return;
      // Do not keep presenting stale server/tunnel state as live on failure.
      setStatus(null);
      setStatusReadError((error as Error).message);
    }
  }, [applyConfigurationIfChanged, applyStatus]);

  useEffect(() => {
    if (!authenticated || !packWorldId) {
      setWorldPacks([]);
      setWorldPackLoading(false);
      return;
    }
    let cancelled = false;
    setWorldPackLoading(true);
    void fetchWorldPacks(packWorldId)
      .then((snapshot) => {
        if (!cancelled) setWorldPacks(snapshot.packs);
      })
      .catch((error) => {
        if (cancelled) return;
        if (!(error instanceof ApiError && (error.status === 401 || error.kind === 'aborted'))) {
          setWorldManagerError((error as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setWorldPackLoading(false);
      });
    return () => { cancelled = true; };
  }, [authenticated, fetchWorldPacks, packWorldId]);

  useEffect(() => {
    saveMetricHistory(metricHistory, getMetricStorage());
  }, [metricHistory]);

  useEffect(() => {
    const server = status?.state.server;
    if (!authenticated || server?.status !== 'running' || !server.metricsUpdatedAt) return;
    const timestamp = Date.parse(server.metricsUpdatedAt);
    if (!Number.isSafeInteger(timestamp)) return;
    setMetricHistory((current) => appendMetricSample(current, {
      timestamp,
      cpuPercent: server.cpuPercent,
      memoryBytes: server.memoryBytes,
    }));
  }, [authenticated, status?.state.server.status, status?.state.server.metricsUpdatedAt, status?.state.server.cpuPercent, status?.state.server.memoryBytes]);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void restoreSession(controller.signal)
      .then((result) => { if (alive) { applySession(result); setLoginError(''); } })
      .catch((error) => { if (alive) { setAuthStatus(null); setLoginError((error as Error).message); } })
      .finally(() => { if (alive) setAuthLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, [applySession, authRetry]);

  useEffect(() => {
    if (!authenticated) return undefined;
    let cancelled = false;
    const refreshSession = () => {
      if (document.visibilityState !== 'visible') return;
      void restoreSession().then((next) => {
        if (!cancelled) applySession(next);
      }).catch((error) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) expireSession();
        else if (!(error instanceof ApiError && error.kind === 'aborted')) setNotice('Session temporairement invérifiable ; vérifie la connexion.');
      });
    };
    const timer = window.setInterval(refreshSession, 30_000);
    document.addEventListener('visibilitychange', refreshSession);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshSession);
    };
  }, [authenticated, applySession, expireSession]);

  useEffect(() => {
    if (!authenticated) return;
    const restorePanelFromUrl = () => {
      const nextTab = panelTabFromHash(window.location.hash);
      if (nextTab) setActiveSection(nextTab);
      else if (window.location.hash === '') setActiveSection('overview');
    };
    window.addEventListener('popstate', restorePanelFromUrl);
    window.addEventListener('hashchange', restorePanelFromUrl);
    return () => {
      window.removeEventListener('popstate', restorePanelFromUrl);
      window.removeEventListener('hashchange', restorePanelFromUrl);
    };
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    let statusPollPending = false;
    let catalogLoaded = false;
    let catalogPending = false;
    let interval: number | undefined;
    const refreshCatalog = async () => {
      if (cancelled || catalogLoaded || catalogPending) return;
      catalogPending = true;
      const isCurrentSession = captureSessionGuard();
      try {
        const catalog = await apiRequest('/api/server/versions', { parse: parseVersionList });
        if (!cancelled && isCurrentSession()) {
          catalogLoaded = true;
          setVersions(catalog.versions);
          setCatalogReadError('');
        }
      } catch (error) {
        if (!cancelled && isCurrentSession() && !isInterruptedRequest(error)) setCatalogReadError('Catalogue des versions indisponible.');
      } finally { catalogPending = false; }
    };
    const pollStatus = async () => {
      if (statusPollPending) return;
      statusPollPending = true;
      try { await refreshStatus(); } catch { /* session changes are handled by the client */ }
      finally { statusPollPending = false; }
    };
    const stopPolling = () => {
      if (interval === undefined) return;
      window.clearInterval(interval);
      interval = undefined;
    };
    const startPolling = () => {
      if (document.visibilityState !== 'visible' || interval !== undefined) return;
      // Reads are independent: a failing catalog or world list cannot hide a
      // healthy status response, nor can a slow old status replace a newer poll.
      void refreshCatalog();
      void pollStatus();
      void refreshWorlds().catch(() => undefined);
      let ticks = 0;
      interval = window.setInterval(() => {
        void pollStatus();
        ticks += 1;
        if (ticks % 12 === 0) {
          void refreshCatalog();
          void refreshWorlds().catch(() => undefined);
        }
      }, 2500);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') startPolling();
      else stopPolling();
    };
    startPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [authenticated, panelRole, authStatus?.username, refreshStatus, refreshWorlds]);

  useEffect(() => {
    if (!authenticated || activeSection !== 'console') return undefined;
    let disposed = false;
    let reconnectTimer: number | undefined;
    let flushTimer: number | undefined;
    let currentSocket: WebSocket | null = null;
    let reconnectDelay = 2500;
    let pendingLines: ConsoleLog[] = [];

    const flushPendingLines = () => {
      if (flushTimer !== undefined) {
        window.clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      if (pendingLines.length === 0) return;
      const batch = pendingLines;
      pendingLines = [];
      setConsoleLogs((current) => [...current, ...batch].slice(-500));
    };
    const queueConsoleLine = (line: ConsoleLog) => {
      pendingLines.push(line);
      if (flushTimer === undefined) flushTimer = window.setTimeout(flushPendingLines, 100);
    };
    const closeCurrentSocket = () => {
      const socket = currentSocket;
      if (!socket) return;
      currentSocket = null;
      if (socketRef.current === socket) socketRef.current = null;
      flushPendingLines();
      socket.close();
      setConsoleConnected(false);
    };
    const connect = () => {
      if (disposed || document.visibilityState !== 'visible' || currentSocket) return;
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      const socket = new WebSocket(consoleWebSocketUrl(window.location));
      currentSocket = socket;
      socketRef.current = socket;
      socket.onopen = () => {
        if (disposed || currentSocket !== socket) return;
        reconnectDelay = 2500;
        setConsoleConnected(true);
        setConsoleError('');
      };
      socket.onmessage = (event) => {
        if (disposed || currentSocket !== socket) return;
        try {
          const message = parseConsoleMessage(JSON.parse(String(event.data)) as unknown);
          if (message.type === 'snapshot') {
            const nextLines = message.lines.slice(-500);
            setConsoleLogs((current) => haveSameConsoleLogIds(current, nextLines) ? current : nextLines);
            applyPanelState(message.state);
          } else if (message.type === 'line') {
            queueConsoleLine(message.line);
          } else if (message.type === 'state') {
            applyPanelState(message.state);
          } else if (message.type === 'error') {
            setConsoleError(message.error);
          }
        } catch {
          setConsoleError('Message WebSocket invalide.');
        }
      };
      socket.onclose = (event) => {
        if (currentSocket !== socket) return;
        currentSocket = null;
        if (socketRef.current === socket) socketRef.current = null;
        setConsoleConnected(false);
        flushPendingLines();
        if (event.code === 4401) {
          expireSession();
          return;
        }
        if (event.code === 4403) {
          void restoreSession().then((next) => { if (!disposed) applySession(next); }).catch((error) => {
            if (!disposed && !isInterruptedRequest(error)) setConsoleError('Permissions de session invérifiables.');
          });
        }
        if (!disposed && document.visibilityState === 'visible') {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = undefined;
            connect();
          }, reconnectDelay);
          reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
        }
      };
      socket.onerror = () => {
        if (currentSocket === socket) setConsoleConnected(false);
      };
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        connect();
        return;
      }
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      closeCurrentSocket();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    connect();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
      pendingLines = [];
      const socket = currentSocket;
      currentSocket = null;
      if (socketRef.current === socket) socketRef.current = null;
      socket?.close();
      setConsoleConnected(false);
    };
  }, [authenticated, activeSection, panelRole, authStatus?.username, applyPanelState, applySession, expireSession]);

  useEffect(() => {
    const viewport = logViewportRef.current;
    if (viewport && preferences.autoScrollConsole) viewport.scrollTop = viewport.scrollHeight;
  }, [consoleLogs, activeSection, preferences.autoScrollConsole]);

  useEffect(() => {
    if (!authenticated || initialWorldSelectionRef.current || worldsLoad !== 'ready' || !status) return;
    initialWorldSelectionRef.current = true;
    const currentConfig = status.state.activeConfig;
    if (currentConfig && !configTouchedRef.current) {
      const currentWorld = worlds.find((world) => world.version === currentConfig.version && world.folder === currentConfig.levelName);
      setSelectedWorldId(currentWorld?.id ?? null);
      setNewWorldName('Nouveau monde');
    }
  }, [authenticated, status, worlds, worldsLoad]);

  useEffect(() => {
    if (!authenticated || !status || initialImportVersionRef.current) return;
    const version = status.state.activeConfig?.version ?? versions[0]?.version;
    if (version) { initialImportVersionRef.current = true; setWorldImportVersion(version); }
  }, [authenticated, status?.state.activeConfig?.version, versions]);

  useEffect(() => {
    if (versions.length > 0 && !configuration.version && !status?.state.activeConfig) {
      setConfiguration((current) => ({ ...current, version: versions[0]!.version }));
    }
  }, [versions, configuration.version, status?.state.activeConfig]);

  useEffect(() => {
    if (authenticated && status?.state.server.status === 'running') void refreshWorlds().catch(() => undefined);
  }, [authenticated, status?.state.server.status, refreshWorlds]);

  const markConfigTouched = () => {
    configTouchedRef.current = true;
    setFormError('');
    setNotice('');
  };

  const changeField = <K extends keyof DeployConfiguration>(key: K, value: DeployConfiguration[K]) => {
    markConfigTouched();
    if (key === 'version') {
      setSelectedWorldId(null);
      setWorldEditId(null);
    }
    setConfiguration((current) => ({ ...current, [key]: value }));
  };

  const chooseWorld = (world: ManagedWorld, editSettings: boolean) => {
    if (!world.version || world.status !== 'ready') return;
    const fallback = configuration;
    const next = world.configuration ?? fallback;
    setSelectedWorldId(world.id);
    setWorldEditId(editSettings ? world.id : null);
    setConfiguration({
      ...next,
      version: world.version,
      levelName: world.folder,
      seed: world.seed ?? '',
      eulaAccepted: next.eulaAccepted || fallback.eulaAccepted,
    });
    configTouchedRef.current = true;
    setFormError('');
    setNotice('');
    setWorldManagerError('');
    switchPanel('deploy');
  };

  const chooseNewWorld = () => {
    setSelectedWorldId(null);
    setWorldEditId(null);
    setNewWorldName(`Nouveau monde ${worlds.filter((world) => world.version === configuration.version).length + 1}`);
    configTouchedRef.current = true;
    setFormError('');
    switchPanel('deploy');
  };

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoginBusy(true);
    setLoginError('');
    try {
      const result = await loginToPanel(loginUsername.trim()
        ? { kind: 'account', username: loginUsername.trim(), password: token }
        : { kind: 'owner', token });
      setToken('');
      setLoginUsername('');
      setShowToken(false);
      clearPrivatePanelData();
      applySession(result);
    } catch (error) {
      setLoginError((error as Error).message);
      setToken('');
      setShowToken(false);
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    const isCurrentSession = captureSessionGuard();
    setBusyAction('logout');
    try {
      await logoutFromPanel();
      const current = authStatusRef.current;
      if (current) applySession({ ...current, authenticated: false, role: null, username: null });
      else clearPrivatePanelData();
      setLoginError('');
    } catch (error) {
      if (!isInterruptedRequest(error)) setNotice((error as Error).message);
    } finally {
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleDeploy = async (event: FormEvent<HTMLFormElement>) => {
    const isCurrentSession = captureSessionGuard();
    event.preventDefault();
    setFormError('');
    setNotice('');
    const currentConfig = status?.state.activeConfig;
    if (selectedWorldId) {
      setFormError('Pour sélectionner un monde existant, utilise « Changer de monde » dans Mondes.');
      return;
    }
    if (status?.state.server.status === 'running') {
      setFormError('Arrête Bedrock avant de modifier la configuration ou la version.');
      return;
    }
    if (!isValidForm(configuration, !canAdmin)) {
      setFormError('Complète les champs requis, fournis 1 à 3 XUID numériques uniques et confirme l’EULA.');
      return;
    }
    if (!versions.some((version) => version.version === configuration.version)) {
      setFormError('Choisis une version Bedrock disponible dans le catalogue vérifié.');
      return;
    }
    if (status?.system.deployReady === false) {
      setFormError('Démarrage bloqué : les dépendances Linux obligatoires (glibc/libcurl) ne sont pas toutes détectées. Consulte les contrôles système ci-dessous.');
      return;
    }

    const targetConfiguration = { ...configuration, levelName: newWorldName.trim() };
    const worldDescription = `Demander la création d’un monde « ${newWorldName.trim()} » pour BDS ${configuration.version}.`;
    const versionOperation = !currentConfig || currentConfig.version !== configuration.version;
    const confirmationMessage = [
      `Destination serveur : ${status?.serverDirectory ?? 'BEDROCK_SERVER_DIR'}.`,
      worldDescription,
      versionOperation
        ? isExistingDeployment
          ? 'La version installée va changer et un nouveau monde sera créé. Le monde précédent reste associé à son ancienne version et ne pourra pas être sélectionné tant que la version correspondante n’est pas installée. Les réglages modifiés seront appliqués. Vérifie tes sauvegardes indépendantes ; le chargement du monde n’est pas confirmé.'
          : 'Première configuration demandée : vérifie les fichiers existants et tes sauvegardes indépendantes avant de continuer.'
        : 'Le binaire BDS déjà installé sera réutilisé ; aucun téléchargement de version ne sera effectué.',
      'Bedrock doit être arrêté. Le panneau tentera ensuite de le démarrer ; une demande acceptée ne confirme pas son démarrage ni le monde chargé. Le tunnel n’est pas arrêté par cette action.',
      status?.system.memoryWarning ? 'L’environnement du panneau est sous le budget mémoire recommandé ; un arrêt OOM est possible.' : '',
      status?.system.diskWarning && versionOperation ? `Espace disque détecté : DATA_DIR ${formatBytes(status.system.dataDiskFreeBytes)} libres / ${formatBytes(status.system.dataDiskRequiredBytes)} estimés${status.system.sharedDiskVolume === false ? ` ; BEDROCK_SERVER_DIR ${formatBytes(status.system.serverDiskFreeBytes)} libres / ${formatBytes(status.system.serverDiskRequiredBytes)} estimés` : status.system.sharedDiskVolume === null ? ' ; volume de BEDROCK_SERVER_DIR incertain' : ' ; volume partagé, archive + extraction incluses'}. Le déploiement reste autorisé, mais peut échouer si le volume est plein.` : '',
    ].filter(Boolean).join('\n\n');
    if (lifecycleIntentRef.current) return;
    const intent = Symbol('deploy');
    lifecycleIntentRef.current = intent;
    try {
      const confirmed = await dialogs.confirm({
        title: versionOperation ? `Déployer BDS ${configuration.version} ?` : `Démarrer le monde avec BDS ${configuration.version} ?`,
        message: confirmationMessage,
        eyebrow: 'OPÉRATION BEDROCK · VÉRIFICATION',
        tone: 'warning',
        confirmLabel: versionOperation ? 'Déployer & démarrer' : 'Démarrer le monde',
        cancelLabel: 'Annuler',
      });
      if (!confirmed || !isCurrentSession()) return;
      setBusyAction('deploy');
      const deployment = await apiRequest<{ worldId: string }>('/api/server/deploy', {
        method: 'POST',
        body: JSON.stringify({
          config: targetConfiguration,
          world: { mode: 'new', name: newWorldName.trim() },
        }),
      });
      if (!isCurrentSession()) return;
      setSelectedWorldId(deployment.worldId);
      configTouchedRef.current = false;
      setWorldEditId(null);
      setNotice('Opération acceptée. Suis le démarrage du monde et l’état du serveur dans le tableau de bord.');
      await Promise.all([refreshStatus(true), refreshWorlds()]);
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) setFormError((error as Error).message);
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleSaveConfiguration = async () => {
    const isCurrentSession = captureSessionGuard();
    setFormError('');
    setNotice('');
    const currentConfig = status?.state.activeConfig;
    if (!currentConfig) {
      setFormError('Aucune configuration Bedrock existante à modifier.');
      return;
    }
    if (isPipelineBusy || status?.state.server.status === 'running') {
      setFormError('Arrête Bedrock avant de modifier sa configuration. Le tunnel restera actif.');
      return;
    }
    if (configuration.version !== currentConfig.version) {
      setFormError('Pour changer la version Bedrock, utilise l’action de mise à jour.');
      return;
    }
    if (!hasConfigurationSettingsChanged(currentConfig, configuration)) return;
    if (!isValidForm(configuration, !canAdmin)) {
      setFormError('Vérifie les champs requis, les XUID uniques et la confirmation de l’EULA.');
      return;
    }
    const worldWarning = getWorldSettingsConfirmation(currentConfig, configuration);
    if (worldWarning) {
      const confirmed = await dialogs.confirm({
        title: 'Appliquer ces réglages ?',
        message: `${worldWarning}\n\nBedrock restera arrêté; le tunnel ne sera pas coupé.`,
        eyebrow: 'MODIFICATION DU MONDE',
        tone: 'warning',
        confirmLabel: 'Enregistrer les réglages',
        cancelLabel: 'Revenir aux réglages',
      });
      if (!confirmed || !isCurrentSession()) return;
    }

    setBusyAction('save-config');
    try {
      await apiRequest('/api/server/configuration', {
        method: 'POST',
        body: JSON.stringify({ config: configuration }),
      });
      setConfiguration(configuration);
      configTouchedRef.current = false;
      setNotice('Réglages enregistrés. Bedrock reste arrêté; tu peux le démarrer quand tu veux. Le tunnel reste actif.');
      await Promise.all([refreshStatus(true), refreshWorlds()]);
    } catch (error) {
      if (!isInterruptedRequest(error)) setFormError((error as Error).message);
    } finally {
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleSaveWorldSettings = async () => {
    const isCurrentSession = captureSessionGuard();
    const world = worldEditId ? worlds.find((candidate) => candidate.id === worldEditId) : undefined;
    if (!world || !world.version) {
      setWorldManagerError('Choisis un monde attribué à une version BDS avant de modifier ses options.');
      return;
    }
    if (isPipelineBusy || status?.state.server.status === 'running' || (status?.state.server.status === 'failed' && status.state.server.pid !== null)) {
      setWorldManagerError('Arrête Bedrock avant de modifier les options d’un monde.');
      return;
    }
    if (!isValidForm(configuration, !canAdmin)) {
      setWorldManagerError('Vérifie les options, les XUID administrateur et l’acceptation de l’EULA.');
      return;
    }
    const nextConfiguration = {
      ...configuration,
      version: world.version,
      levelName: world.folder,
      seed: world.seed ?? '',
    };
    setWorldBusyId(world.id);
    setWorldManagerError('');
    try {
      await apiRequest<{ world: ManagedWorld }>(`/api/server/worlds/${encodeURIComponent(world.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ configuration: nextConfiguration }),
      });
      const active = status?.state.activeConfig;
      const editsActiveWorld = active?.version === world.version && active.levelName === world.folder;
      setWorldEditId(null);
      configTouchedRef.current = !editsActiveWorld;
      pushPanelToast({
        tone: 'success',
        title: 'Réglages enregistrés',
        description: editsActiveWorld
          ? 'Les options sont enregistrées. Bedrock reste arrêté; les chunks et la seed n’ont pas été modifiés.'
          : 'Les options seront appliquées lorsque tu reprendras ce monde. Bedrock reste inchangé.',
      });
      await Promise.all([refreshWorlds(), ...(editsActiveWorld ? [refreshStatus(true)] : [])]);
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleRenameWorld = async (world: ManagedWorld) => {
    const isCurrentSession = captureSessionGuard();
    setWorldBusyId(world.id);
    setWorldManagerError('');
    try {
      await apiRequest(`/api/server/worlds/${encodeURIComponent(world.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: renameWorldValue }),
      });
      setRenameWorldId(null);
      setRenameWorldValue('');
      pushPanelToast({ tone: 'success', title: 'Monde renommé', description: 'Le dossier et les données n’ont pas été déplacés.' });
      await refreshWorlds();
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleAssignWorld = async (world: ManagedWorld) => {
    const isCurrentSession = captureSessionGuard();
    const version = assignWorldVersion[world.id] ?? '';
    if (!version) {
      setWorldManagerError('Choisis la version BDS exacte de ce monde.');
      return;
    }
    setWorldBusyId(world.id);
    setWorldManagerError('');
    try {
      await apiRequest(`/api/server/worlds/${encodeURIComponent(world.id)}/assign`, {
        method: 'POST',
        body: JSON.stringify({ version }),
      });
      pushPanelToast({ tone: 'success', title: 'Version associée', description: `BDS ${version} est liée à ce monde et ne sera pas modifiée automatiquement.` });
      await refreshWorlds();
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleDeleteWorld = async (world: ManagedWorld): Promise<boolean> => {
    const isCurrentSession = captureSessionGuard();
    const typedName = await dialogs.prompt({
      title: `Supprimer « ${world.name} » ?`,
      message: 'La suppression définitive de ce monde effacera ses chunks. Cette action est irréversible. Pour éviter une suppression accidentelle, saisis son nom exact ci-dessous.',
      eyebrow: 'ACTION IRRÉVERSIBLE · MONDE BEDROCK',
      tone: 'danger',
      inputLabel: 'Nom exact du monde',
      placeholder: world.name,
      expectedValue: world.name,
      helperText: `Saisis exactement « ${world.name} » pour activer la suppression.`,
      confirmLabel: 'Supprimer définitivement',
      cancelLabel: 'Conserver le monde',
    });
    if (typedName === null || !isCurrentSession()) return false;
    if (typedName !== world.name) {
      setWorldManagerError('Suppression annulée : le nom saisi ne correspond pas exactement.');
      return false;
    }
    setWorldBusyId(world.id);
    setWorldManagerError('');
    try {
      await apiRequest(`/api/server/worlds/${encodeURIComponent(world.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmName: typedName }),
      });
      if (selectedWorldId === world.id) {
        setSelectedWorldId(null);
        setWorldEditId(null);
      }
      pushPanelToast({ tone: 'success', title: 'Monde supprimé', description: `« ${world.name} » a été supprimé après confirmation du nom exact.` });
      await Promise.all([refreshWorlds(), refreshStatus(true)]);
      return true;
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
      return false;
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleImportWorld = async () => {
    const isCurrentSession = captureSessionGuard();
    if (!worldImportFile || !worldImportVersion) {
      setWorldManagerError('Choisis une archive .mcworld ou .zip et sa version BDS cible.');
      return;
    }
    const name = worldImportName.trim() || worldImportFile.name.replace(/\.(mcworld|zip)$/i, '');
    const query = new URLSearchParams({
      version: worldImportVersion,
      name,
      fileName: worldImportFile.name,
    });
    setWorldBusyId('import');
    setWorldManagerError('');
    try {
      const payload = await apiRequest<{ world: ManagedWorld }>(`/api/server/worlds/import?${query.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': worldImportFile.type || 'application/octet-stream' },
        body: worldImportFile,
        timeoutMs: null,
        parse: (value) => ({ world: parseWorld((value as { world?: unknown } | null)?.world) }),
      });
      setWorldImportFile(null);
      setWorldImportName('');
      if (worldImportInputRef.current) worldImportInputRef.current.value = '';
      const nextWorlds = await refreshWorlds();
      const imported = nextWorlds.find((world) => world.id === payload.world!.id) ?? payload.world;
      pushPanelToast({ tone: 'success', title: 'Import terminé', description: `« ${imported.name} » a été ajouté sans remplacer aucun autre monde.` });
      if (imported.status === 'ready') chooseWorld(imported, false);
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleImportPack = async () => {
    const isCurrentSession = captureSessionGuard();
    if (!worldPackFile) {
      setWorldManagerError('Choisis un fichier .mcpack ou une archive ZIP contenant un seul pack.');
      return;
    }
    const query = new URLSearchParams({ fileName: worldPackFile.name });
    setWorldBusyId('pack-import');
    setWorldManagerError('');
    try {
      const payload = await apiRequest<{ pack: ManagedBedrockPack }>(`/api/server/packs/import?${query.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: worldPackFile,
        timeoutMs: null,
        parse: (value) => {
          const pack = (value as { pack?: ManagedBedrockPack } | null)?.pack;
          if (!pack || typeof pack.uuid !== 'string' || typeof pack.name !== 'string') throw new Error('Invalid pack.');
          return { pack };
        },
      });
      setWorldPackFile(null);
      if (worldPackInputRef.current) worldPackInputRef.current.value = '';
      if (packWorldId) {
        const snapshot = await fetchWorldPacks(packWorldId);
        setWorldPacks(snapshot.packs);
      }
      pushPanelToast({
        tone: 'success',
        title: 'Pack importé',
        description: `« ${payload.pack.name} » est installé sans écraser de pack existant. ${packWorldId ? 'Active-le pour le monde choisi.' : 'Sélectionne un monde prêt pour l’activer.'}`,
      });
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleTogglePack = async (pack: ManagedBedrockPack) => {
    const isCurrentSession = captureSessionGuard();
    if (!packWorldId) return;
    setWorldBusyId(`pack-${pack.uuid}`);
    setWorldManagerError('');
    try {
      const snapshot = await apiRequest<WorldBedrockPacksSnapshot>(
        `/api/server/worlds/${encodeURIComponent(packWorldId)}/packs/${encodeURIComponent(pack.uuid)}`,
        { method: 'PUT', body: JSON.stringify({ enabled: !pack.active }) },
      );
      setWorldPacks(snapshot.packs);
      pushPanelToast({
        tone: 'success',
        title: pack.active ? 'Pack désactivé' : 'Pack activé',
        description: `« ${pack.name} » a été ${pack.active ? 'retiré de' : 'ajouté à'} la liste de packs de ce monde.`,
      });
    } catch (error) {
      if (!isInterruptedRequest(error)) setWorldManagerError((error as Error).message);
    } finally {
      if (isCurrentSession()) setWorldBusyId(null);
    }
  };

  const handleExportWorld = (world: ManagedWorld) => {
    const serverStatus = status?.state.server;
    const bedrockIsRunning = serverStatus?.status === 'running' || (serverStatus?.status === 'failed' && serverStatus.pid !== null);
    if (world.status !== 'ready' || bedrockIsRunning || isPipelineBusy) return;
    window.location.assign(`/api/server/worlds/${encodeURIComponent(world.id)}/export`);
  };

  const handlePlayitSetup = async () => {
    const isCurrentSession = captureSessionGuard();
    setBusyAction('playit');
    setNotice('');
    try {
      await apiRequest('/api/server/playit/setup', { method: 'POST', body: '{}' });
      setNotice('Le setup Playit est lancé. Le lien de claim apparaîtra ici dès qu’il sera prêt.');
      await refreshStatus();
    } catch (error) {
      if (!isInterruptedRequest(error)) {
        setNotice((error as Error).message);
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handlePortwarpRetry = async () => {
    const isCurrentSession = captureSessionGuard();
    setBusyAction('portwarp');
    setNotice('');
    try {
      await apiRequest('/api/server/portwarp/retry', { method: 'POST', body: '{}' });
      setNotice('Vérification Portwarp relancée. Le code d’autorisation, s’il est nécessaire, apparaîtra ici sans être enregistré.');
      await refreshStatus();
    } catch (error) {
      if (!isInterruptedRequest(error)) {
        setNotice((error as Error).message);
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const updateChatbotSnapshot = (chatbot: ChatbotSnapshot) => {
    setStatus((current) => current ? { ...current, chatbot } : current);
  };

  const handleChatbotLink = async () => {
    const isCurrentSession = captureSessionGuard();
    const confirmed = await dialogs.confirm({
      title: 'Lier le compte Bedrock dédié ?',
      message: 'N-Craft va démarrer une connexion Bedrock avec un compte Microsoft dédié. Si un code appareil est demandé, tu l’approuveras toi-même sur le site Microsoft officiel. Le compte ne doit pas être opérateur et occupera un emplacement joueur. Aucun mot de passe ne sera demandé à N-Craft.',
      eyebrow: 'AUTORISATION MICROSOFT · ACTION EXPLICITE',
      tone: 'warning',
      confirmLabel: 'Continuer vers Microsoft',
      cancelLabel: 'Pas maintenant',
    });
    if (!confirmed || !isCurrentSession()) return;
    setChatbotBusy(true);
    setChatbotFeedback('');
    try {
      const result = await apiRequest<{ accepted: boolean; chatbot: ChatbotSnapshot }>('/api/server/chatbot/link', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'I_CONFIRM_MICROSOFT_DEVICE_AUTH' }),
      });
      updateChatbotSnapshot(result.chatbot);
      setChatbotFeedback('Connexion lancée après confirmation. Aucun mot de passe n’est demandé à N-Craft.');
    } catch (error) {
      if (!isInterruptedRequest(error)) {
        setChatbotFeedback((error as Error).message);
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (isCurrentSession()) setChatbotBusy(false);
    }
  };

  const handleChatbotCancel = async () => {
    const isCurrentSession = captureSessionGuard();
    setChatbotBusy(true);
    setChatbotFeedback('');
    try {
      const result = await apiRequest<{ cancelled: boolean; chatbot: ChatbotSnapshot }>('/api/server/chatbot/cancel', {
        method: 'POST',
        body: '{}',
      });
      updateChatbotSnapshot(result.chatbot);
      setChatbotFeedback('Flux Microsoft annulé.');
    } catch (error) {
      if (!isInterruptedRequest(error)) setChatbotFeedback((error as Error).message);
    } finally {
      if (isCurrentSession()) setChatbotBusy(false);
    }
  };

  const handleChatbotUnlink = async () => {
    const isCurrentSession = captureSessionGuard();
    const confirmation = await dialogs.prompt({
      title: 'Délier le compte dédié ?',
      message: 'Le profil Bedrock sera délié et son cache OAuth privé supprimé définitivement de DATA_DIR. Cette action ne peut pas être annulée.',
      eyebrow: 'ACTION IRRÉVERSIBLE · COMPTE BEDROCK',
      tone: 'danger',
      inputLabel: 'Saisis SUPPRIMER pour confirmer',
      placeholder: 'SUPPRIMER',
      expectedValue: 'SUPPRIMER',
      helperText: 'Le mot doit correspondre exactement, en majuscules.',
      confirmLabel: 'Délier et supprimer',
      cancelLabel: 'Annuler',
    });
    if (!isCurrentSession()) return;
    if (confirmation !== 'SUPPRIMER') {
      setChatbotFeedback('Suppression annulée.');
      return;
    }
    setChatbotBusy(true);
    setChatbotFeedback('');
    try {
      const result = await apiRequest<{ unlinked: boolean; chatbot: ChatbotSnapshot }>('/api/server/chatbot/account', {
        method: 'DELETE',
        body: JSON.stringify({ confirm: 'UNLINK_BEDROCK_CHATBOT_ACCOUNT' }),
      });
      updateChatbotSnapshot(result.chatbot);
      setChatbotFeedback('Profil Bedrock et jetons OAuth supprimés.');
      pushPanelToast({ tone: 'success', title: 'Compte délié', description: 'Le profil Bedrock et son cache OAuth privé ont été supprimés.' });
    } catch (error) {
      if (!isInterruptedRequest(error)) setChatbotFeedback((error as Error).message);
    } finally {
      if (isCurrentSession()) setChatbotBusy(false);
    }
  };

  const handleSwitchWorld = async (world: ManagedWorld) => {
    if (!canOperate || lifecycleIntentRef.current || worldBusyId !== null) return;
    const intent = Symbol('switch-world');
    lifecycleIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    const busyKey = `switch-${world.id}`;
    try {
      const confirmed = await dialogs.confirm({
        title: `Changer pour « ${world.name} » ?`,
        message: 'Si Bedrock est en ligne, les joueurs seront déconnectés et le panneau attendra un arrêt gracieux avant de modifier uniquement la sélection du monde. Les réglages actuels sont conservés, pas les options enregistrées du monde cible. Vérifie tes sauvegardes indépendantes et assure-toi qu’aucun processus Bedrock externe n’utilise ces dossiers. Le signal de démarrage ne prouve pas quel monde a été chargé.',
        eyebrow: 'CHANGEMENT DE MONDE · BEDROCK',
        tone: 'warning',
        confirmLabel: 'Changer de monde',
        cancelLabel: 'Annuler',
      });
      if (!confirmed || !isCurrentSession()) return;
      setBusyAction('switch');
      setWorldBusyId(busyKey);
      setResumePreflight(null);
      setWorldManagerError('');
      setFormError('');
      setNotice('Changement en cours ; attends la confirmation de démarrage.');
      const result = await apiRequest(`/api/server/worlds/${encodeURIComponent(world.id)}/switch`, {
        method: 'POST', body: JSON.stringify({ confirm: 'SWITCH_BEDROCK_WORLD' }),
        expectedStatus: 200, parse: parseWorldSwitchResult,
      });
      if (!isCurrentSession()) return;
      if (result.world.id !== world.id || result.world.version !== world.version) {
        throw new ApiError('Le résultat ne correspond pas au monde demandé.', 0, 'invalid-response');
      }
      setNotice('Sélection enregistrée et démarrage signalé par Bedrock. Le monde effectivement chargé reste non vérifiable ; l’état peut avoir changé depuis.');
      await Promise.all([refreshStatus(), refreshWorlds()]);
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) {
        const apiError = error instanceof ApiError ? error : null;
        setNotice('');
        setFormError(apiError?.kind === 'network' || apiError?.kind === 'timeout' || apiError?.kind === 'invalid-response'
          ? 'Résultat du changement non confirmé : il peut encore être en cours. Vérifie l’état avant toute nouvelle action.'
          : apiError?.status === 502 || apiError?.status === 504
            ? 'Changement non confirmé. Vérifie l’état, les journaux et la configuration avant de réessayer.'
            : (error as Error).message);
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) {
        setBusyAction(null);
        setWorldBusyId((current) => current === busyKey ? null : current);
      }
    }
  };

  const handleRecoverWorldSwitch = async () => {
    if (!canAdmin || lifecycleIntentRef.current) return;
    const intent = Symbol('recover-world-switch');
    lifecycleIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    try {
      const confirmed = await dialogs.confirm({
        title: 'Restaurer la configuration précédente ?',
        message: 'Avant de confirmer, arrête et vérifie TOUS les processus Bedrock utilisant cette installation, y compris les processus externes ou orphelins après redémarrage du panneau. Le panneau ne peut pas les détecter. La configuration précédente sera restaurée uniquement si les fichiers correspondent au journal ; Bedrock restera arrêté. Ne confirme pas sans ce contrôle manuel.',
        eyebrow: 'RÉCUPÉRATION · CONTRÔLE MANUEL OBLIGATOIRE',
        tone: 'warning',
        confirmLabel: 'Tous les processus sont arrêtés · restaurer',
        cancelLabel: 'Annuler',
      });
      if (!confirmed || !isCurrentSession()) return;
      setBusyAction('recover-world');
      setNotice('Restauration de la configuration précédente en cours.');
      setFormError('');
      await apiRequest('/api/server/world-switch/recover', {
        method: 'POST', body: JSON.stringify({ confirm: 'ALL_BEDROCK_PROCESSES_STOPPED' }),
        expectedStatus: 200, parse: parseWorldSwitchRecoveryResult,
      });
      if (!isCurrentSession()) return;
      setNotice('Configuration précédente restaurée ; Bedrock reste arrêté. Vérifie l’installation avant de le redémarrer.');
      await Promise.all([refreshStatus(), refreshWorlds()]);
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) {
        setNotice('');
        setFormError(`Restauration non confirmée : ${(error as Error).message} Vérifie les processus et les fichiers avant toute action.`);
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleStart = async () => {
    if (lifecycleIntentRef.current) return;
    const intent = Symbol('start');
    lifecycleIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    setBusyAction('start');
    setNotice('');
    setFormError('');
    try {
      await apiRequest('/api/server/start', { method: 'POST', body: '{}' });
      if (!isCurrentSession()) return;
      setNotice('Démarrage accepté, chargement du monde non vérifié. Consulte l’état et les logs et conserve des sauvegardes indépendantes.');
      await refreshStatus();
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) setNotice((error as Error).message);
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleStop = async () => {
    if (lifecycleIntentRef.current) return;
    const intent = Symbol('stop');
    lifecycleIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    try {
      const confirmed = await dialogs.confirm({
        title: 'Arrêter le serveur Bedrock ?',
        message: `Le panneau demandera à Bedrock de s’arrêter sans couper le tunnel ${tunnelProvider}. Si la commande ne répond pas, il peut envoyer SIGTERM puis SIGKILL, au risque d’interrompre une sauvegarde. Vérifie l’état et les sauvegardes avant de poursuivre.`,
        eyebrow: 'ARRÊT · BEDROCK',
        tone: 'warning',
        confirmLabel: 'Arrêter Bedrock',
        cancelLabel: 'Garder le serveur en ligne',
      });
      if (!confirmed || !isCurrentSession()) return;
      setBusyAction('stop');
      setNotice('');
      await apiRequest('/api/server/stop', { method: 'POST', body: '{}' });
      if (!isCurrentSession()) return;
      await refreshStatus();
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) setNotice((error as Error).message);
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleRestart = async () => {
    if (lifecycleIntentRef.current) return;
    const intent = Symbol('restart');
    lifecycleIntentRef.current = intent;
    const isCurrentSession = captureSessionGuard();
    try {
      const confirmed = await dialogs.confirm({
        title: 'Redémarrer le serveur Bedrock ?',
        message: `Les joueurs seront déconnectés pendant l’arrêt puis le redémarrage. Cette action ne modifie pas volontairement les fichiers du monde ni le tunnel ${tunnelProvider} ; un arrêt ou un démarrage peut échouer.`,
        eyebrow: 'REDÉMARRAGE · BEDROCK',
        tone: 'warning',
        confirmLabel: 'Redémarrer Bedrock',
        cancelLabel: 'Annuler',
      });
      if (!confirmed || !isCurrentSession()) return;
      setBusyAction('restart');
      setFormError('');
      setNotice('Redémarrage en cours ; attends la confirmation de Bedrock.');
      await apiRequest('/api/server/restart', {
        method: 'POST', body: JSON.stringify({ confirm: 'RESTART_BEDROCK' }),
        expectedStatus: 200, parse: parseRestartResult,
      });
      if (!isCurrentSession()) return;
      // The response describes the server at completion time, not necessarily
      // now. Refresh instead of overwriting a newer poll with a delayed reply.
      setNotice('Bedrock a signalé son démarrage à la fin du redémarrage ; son état peut avoir changé depuis.');
      await refreshStatus();
    } catch (error) {
      if (!isInterruptedRequest(error) && isCurrentSession()) {
        const apiError = error instanceof ApiError ? error : null;
        setNotice('');
        if (apiError?.status === 504) {
          setFormError('Délai dépassé pendant l’arrêt ou le démarrage de Bedrock. Le redémarrage n’est pas confirmé ; vérifie l’état et les journaux.');
        } else if (apiError?.kind === 'network' || apiError?.kind === 'timeout' || apiError?.kind === 'invalid-response') {
          setFormError('Résultat du redémarrage non confirmé : l’opération peut encore être en cours. Vérifie l’état avant de réessayer.');
        } else {
          setFormError(apiError?.status === 502 ? 'Le redémarrage a échoué ou n’a pas été confirmé. Vérifie l’état et les journaux.' : (error as Error).message);
        }
        await refreshStatus().catch(() => undefined);
      }
    } finally {
      if (lifecycleIntentRef.current === intent) lifecycleIntentRef.current = null;
      if (isCurrentSession()) setBusyAction(null);
    }
  };

  const handleCommand = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = command.trim();
    const socket = socketRef.current;
    if (!value) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setConsoleError('Console WebSocket déconnectée.');
      return;
    }
    try {
      socket.send(JSON.stringify({ type: 'command', command: value }));
      setCommand('');
      setConsoleError('');
    } catch {
      setConsoleError('L’envoi WebSocket a échoué. La commande n’est pas confirmée ; vérifie la console avant de réessayer.');
    }
  };

  const addAdminField = () => {
    if (configuration.adminXuids.length >= 3) return;
    changeField('adminXuids', [...configuration.adminXuids, '']);
  };

  const setAdminXuid = (index: number, value: string) => {
    const next = [...configuration.adminXuids];
    next[index] = value;
    changeField('adminXuids', next);
  };

  const removeAdminField = (index: number) => {
    if (configuration.adminXuids.length <= 1) return;
    changeField('adminXuids', configuration.adminXuids.filter((_value, currentIndex) => currentIndex !== index));
  };

  const handleCopy = async (value: string, label: string) => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copié.`);
      setFormError('');
    } catch {
      setNotice(`Copie automatique indisponible. Sélectionne ${label.toLowerCase()} puis copie-le manuellement.`);
    }
  };

  if (authLoading) {
    return (
      <main className="ncraft-shell ncraft-auth-shell">
        <NetherAmbientBackground />
        <div className="ncraft-auth-orbit" aria-hidden="true" />
        <motion.div
          className="ncraft-loading-card"
          initial={reduceMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <span className="brand-mark"><NebulaBrandMark /></span>
          <Loader2 className="spin-soft" size={18} />
          <span>Chargement du panneau…</span>
        </motion.div>
      </main>
    );
  }

  if (!authenticated) {
    return (
      <PanelLoginView
        authStatus={authStatus}
        reduceMotion={reduceMotion}
        loginUsername={loginUsername}
        onUsernameChange={setLoginUsername}
        token={token}
        onTokenChange={setToken}
        showToken={showToken}
        onToggleShowToken={() => setShowToken((visible) => !visible)}
        loginBusy={loginBusy}
        loginError={loginError}
        onRetryAuth={() => { setLoginError(''); setAuthLoading(true); setAuthRetry((value) => value + 1); }}
        onSubmit={(event) => { void handleLogin(event); }}
      />
    );
  }

  const server = status?.state.server;
  const playit = status?.state.playit;
  const localtonet = status?.state.localtonet;
  const portwarp = status?.state.portwarp;
  const activeTunnel = tunnelProvider === 'portwarp'
    ? portwarp
    : tunnelProvider === 'localtonet' ? localtonet : playit;
  const playitSetup = status?.playitSetup;
  const portwarpSetup = status?.portwarpSetup;
  const system = status?.system;
  const pipeline = status?.state.pipeline;
  const scheduler = status?.scheduler;
  const activeWorld = activeConfig
    ? worlds.find((world) => world.version === activeConfig.version && world.folder === activeConfig.levelName)
    : undefined;
  const selectedWorld = selectedWorldId ? worlds.find((world) => world.id === selectedWorldId) : undefined;
  const packWorld = packWorldId ? worlds.find((world) => world.id === packWorldId) : undefined;
  const readyPackWorlds = worlds.filter((world) => world.status === 'ready');
  const editingWorld = worldEditId ? worlds.find((world) => world.id === worldEditId) : undefined;
  const selectedVersion = versions.find((version) => version.version === configuration.version);
  const configurationLocked = !canOperate || isPipelineBusy || !server
    || server.status === 'running'
    || server.status === 'starting'
    || server.status === 'stopping'
    || (server.status === 'failed' && server.pid !== null);
  const packImportLocked = !canAdmin || configurationLocked || worldBusyId !== null;
  const packMutationLocked = packImportLocked || !packWorld || packWorld.status !== 'ready';
  const worldsForSelectedVersion = worlds.filter((world) => world.version === configuration.version && world.status === 'ready');
  const hasVersionChange = Boolean(activeConfig && configuration.version !== activeConfig.version);
  const hasWorldChange = selectedWorldId ? selectedWorld?.id !== activeWorld?.id : true;
  const isEditingWorldSettings = Boolean(editingWorld && selectedWorldId === editingWorld.id);
  const hasSettingsChanges = Boolean(activeConfig && hasConfigurationSettingsChanged(activeConfig, configuration));
  const hasEditedWorldSettings = Boolean(editingWorld?.configuration
    ? hasConfigurationSettingsChanged(editingWorld.configuration, {
      ...configuration,
      version: editingWorld.version ?? configuration.version,
      levelName: editingWorld.folder,
      seed: editingWorld.seed ?? '',
    })
    : isEditingWorldSettings);
  const operationNeedsDeploy = !isExistingDeployment || hasVersionChange || hasWorldChange;
  const invalidWorldTarget = selectedWorldId
    ? !selectedWorld || selectedWorld.status !== 'ready' || selectedWorld.version !== configuration.version
    : !newWorldName.trim();
  const configurationActionDisabled = configurationLocked
    || !isValidForm(configuration, !canAdmin)
    || (!isEditingWorldSettings && Boolean(selectedWorldId) && hasWorldChange)
    || (isEditingWorldSettings
      ? !editingWorld?.version || !hasEditedWorldSettings
      : operationNeedsDeploy
        ? !selectedVersion || invalidWorldTarget || system?.deployReady === false
        : !hasSettingsChanges);
  const configurationActionLabel = busyAction === 'save-config' || (worldBusyId && isEditingWorldSettings)
    ? 'Enregistrement…'
    : isPipelineBusy
      ? busyAction === 'deploy' ? `Déploiement : ${statusLabel(pipeline?.step ?? 'preflight')}` : 'Opération en cours…'
      : !server
        ? 'Vérification du serveur…'
        : server.status === 'running' || (server.status === 'failed' && server.pid !== null)
          ? 'Arrête Bedrock pour modifier'
          : server.status === 'starting' || server.status === 'stopping'
            ? 'Bedrock en transition…'
            : isEditingWorldSettings
              ? 'Enregistrer les options du monde'
              : selectedWorldId && hasWorldChange
                ? 'Changer de monde depuis Mondes'
                : !isExistingDeployment
                ? 'Installer & démarrer le monde'
                : hasVersionChange
                  ? 'Mettre à jour & démarrer'
                  : hasWorldChange
                    ? selectedWorld ? 'Demander le démarrage de ce monde' : 'Créer & démarrer le monde'
                    : hasSettingsChanges ? 'Enregistrer les réglages' : 'Aucun changement';
  const providerName = !status ? 'indisponible' : tunnelProvider === 'portwarp' ? 'Portwarp' : tunnelProvider === 'localtonet' ? 'Localtonet' : 'Playit';
  const versionEntry = activeConfig?.version
    ? versions.find((version) => version.version === activeConfig.version)
    : undefined;
  const tunnelStatus = activeTunnel?.status ?? 'unknown';
  const visibleError = formError || statusReadError || catalogReadError;
  const bedrockMayBeRunning = server?.status === 'running' || (server?.status === 'failed' && server.pid !== null);
  const serverInTransition = server?.status === 'starting' || server?.status === 'stopping';
  const worldRecoveryRequired = Boolean(status?.worldSwitchRecoveryRequired && status.lifecycleBusy === false);
  const startDisabled = !canOperate || isPipelineBusy || !activeConfig || !system?.bedrockBinary.ok || bedrockMayBeRunning || serverInTransition || busyAction === 'stop';
  // An unresolved journal blocks new work, but the operator must still be
  // able to stop the panel-owned child before an administrator can recover.
  const stopDisabled = !canOperate || !bedrockMayBeRunning || (worldRecoveryRequired ? busyAction !== null : isPipelineBusy);
  const restartDisabled = !canOperate || isPipelineBusy || server?.status !== 'running' || !activeConfig
    || !system?.bedrockBinary.ok || scheduler?.phase === 'countdown' || scheduler?.phase === 'restarting';
  const switchLocked = !canOperate || isPipelineBusy || !activeConfig || !server || !system?.bedrockBinary.ok
    || serverInTransition || (server.status === 'running' ? server.pid === null : server.pid !== null)
    || scheduler?.phase === 'countdown' || scheduler?.phase === 'restarting';
  const worldRecoveryDisabled = !canAdmin || !worldRecoveryRequired || busyAction !== null || !server
    || (server.status !== 'stopped' && server.status !== 'failed') || server.pid !== null;
  const chatbot = status?.chatbot;
  const chatbotPillStatus = !chatbot ? 'unknown' : chatbot.status === 'online' ? 'running'
    : chatbot.status === 'failed' ? 'failed'
      : chatbot?.status === 'awaiting_approval' || chatbot?.status === 'connecting' ? 'starting' : 'stopped';
  const chatbotPillLabel = !chatbot ? 'INDISPONIBLE' : !chatbot.protocolSupported ? 'BUILD NON VALIDÉ'
    : chatbot?.status === 'online' ? 'ACTIF'
      : chatbot?.status === 'awaiting_approval' ? 'CODE À APPROUVER'
        : chatbot?.status === 'connecting' ? 'CONNEXION'
          : chatbot?.status === 'failed' ? 'ERREUR' : 'INACTIF';

  return (
    <main className="ncraft-shell live-panel-shell">
      <a className="skip-link" href="#main-content">Aller au contenu principal</a>
      {preferences.ambientGlow && <>
        <div className="ncraft-ambient ncraft-ambient--magma" aria-hidden="true" />
        <div className="ncraft-ambient ncraft-ambient--portal" aria-hidden="true" />
        <div className="ncraft-grid-glow" aria-hidden="true" />
        <NetherAmbientBackground />
      </>}

      <LiveDashboardShell
        activeTab={activeSection}
        onSelectTab={switchPanel}
        status={server?.status}
        worldName={activeWorld?.name ?? activeConfig?.levelName}
        version={activeConfig?.version}
        username={authStatus?.username}
        role={panelRole}
        worlds={worlds}
        alerts={status?.monitoring?.alerts ?? null}
        preferences={preferences}
        setPreferences={setPreferences}
        startDisabled={startDisabled}
        stopDisabled={stopDisabled}
        stopActionVisible={bedrockMayBeRunning}
        logoutBusy={busyAction === 'logout'}
        onStart={() => { void handleStart(); }}
        onStop={() => { void handleStop(); }}
        onLogout={() => { void handleLogout(); }}
        onUpdate={() => switchPanel('deploy')}
        onAbout={() => setAboutOpen(true)}
      >
      <div id="main-content" tabIndex={-1} className="ncraft-main">
        {worldRecoveryRequired && <div role="alert" className="nether-banner nether-banner--danger">
          <AlertTriangle size={18} /><span>Changement de monde non résolu : arrête Bedrock et fais vérifier tous les processus externes avant restauration.</span>
          <button type="button" onClick={() => switchPanel('worlds')}>Ouvrir Mondes</button>
        </div>}
        <AnimatePresence initial={false}>
          {(notice || visibleError) && (
            <motion.div
              key={visibleError ? 'error' : 'notice'}
              role={visibleError ? 'alert' : 'status'}
              aria-live={visibleError ? 'assertive' : 'polite'}
              className={`nether-banner ${visibleError ? 'nether-banner--danger' : busyAction === 'restart' || busyAction === 'switch' || busyAction === 'recover-world' ? '' : 'nether-banner--success'}`}
              initial={reduceMotion ? false : { opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: -8 }}
            >
              {visibleError ? <AlertTriangle size={18} /> : busyAction === 'restart' || busyAction === 'switch' || busyAction === 'recover-world' ? <Loader2 className="spin-soft" size={18} /> : <CheckCircle2 size={18} />}
              <span>{visibleError || notice}</span>
              <button type="button" onClick={() => { setNotice(''); setFormError(''); setStatusReadError(''); setCatalogReadError(''); }} aria-label="Fermer le message"><X size={17} /></button>
            </motion.div>
          )}
        </AnimatePresence>

        <section
          id="panel-overview"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-overview"
          tabIndex={0}
          hidden={activeSection !== 'overview'}
        >
          {activeSection === 'overview' && (
            <OverviewPanel
              key={`${authStatus?.username ?? ''}:${panelRole ?? ''}`}
              worlds={worlds}
              worldsReady={worldsLoad === 'ready'}
              monitoring={status?.monitoring}
              system={status?.system}
              snapshots={status?.snapshots}
              canAdmin={canAdmin}
              reduceMotion={reduceMotion}
              animatePanelEntry={animatePanelEntry}
              isPipelineBusy={isPipelineBusy}
              activeConfig={activeConfig}
              activeWorld={activeWorld}
              server={server}
              startDisabled={startDisabled}
              stopDisabled={stopDisabled}
              restartDisabled={restartDisabled}
              busyAction={busyAction}
              scheduler={scheduler}
              providerName={providerName}
              tunnelProvider={tunnelProvider}
              tunnelStatus={tunnelStatus}
              activeTunnel={activeTunnel}
              portwarp={portwarp}
              portwarpSetup={portwarpSetup}
              localtonet={localtonet}
              playit={playit}
              playitSetup={playitSetup}
              canOperate={canOperate}
              metricHistory={metricHistory}
              showMetricSeconds={preferences.showMetricSeconds}
              versionEntry={versionEntry}
              onStart={() => { void handleStart(); }}
              onStop={() => { void handleStop(); }}
              onRestart={() => { void handleRestart(); }}
              onSwitchPanel={switchPanel}
              onCopy={(value, label) => { void handleCopy(value, label); }}
              onPlayitSetup={() => { void handlePlayitSetup(); }}
              onPortwarpRetry={() => { void handlePortwarpRetry(); }}
            />
          )}
        </section>

        <section
          id="panel-deploy"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-deploy"
          tabIndex={0}
          hidden={activeSection !== 'deploy'}
        >
          {activeSection === 'deploy' && (
            <Suspense fallback={<PanelLoadingFallback label="Chargement du déploiement…" />}>
              <DeployPanel
                reduceMotion={reduceMotion}
                animatePanelEntry={animatePanelEntry}
                canAdmin={canAdmin}
                isExistingDeployment={isExistingDeployment}
                bedrockMayBeRunning={bedrockMayBeRunning}
                configurationLocked={configurationLocked}
                deploymentVersionOptions={deploymentVersionOptions}
                configuration={configuration}
                selectedVersion={selectedVersion}
                versionsCount={versions.length}
                selectedWorldId={selectedWorldId}
                selectedWorld={selectedWorld}
                worldsForSelectedVersion={worldsForSelectedVersion}
                newWorldName={newWorldName}
                isPipelineBusy={isPipelineBusy}
                isEditingWorldSettings={isEditingWorldSettings}
                editingWorld={editingWorld}
                worldBusyId={worldBusyId}
                operationNeedsDeploy={operationNeedsDeploy}
                configurationActionDisabled={configurationActionDisabled}
                configurationActionLabel={configurationActionLabel}
                onDeploySubmit={(event) => { void handleDeploy(event); }}
                onSaveWorldSettings={() => { void handleSaveWorldSettings(); }}
                onSaveConfiguration={() => { void handleSaveConfiguration(); }}
                onChangeField={changeField}
                onChooseNewWorld={chooseNewWorld}
                onChooseWorld={chooseWorld}
                onNewWorldNameChange={(value) => { markConfigTouched(); setNewWorldName(value); }}
                onAddAdminField={addAdminField}
                onSetAdminXuid={setAdminXuid}
                onRemoveAdminField={removeAdminField}
                onCopy={handleCopy}
              />
              <AdvancedBedrockControls key={`${authStatus?.username ?? ''}:${panelRole ?? ''}`} canOperate={canOperate} locked={configurationLocked || worldBusyId !== null} version={activeConfig?.version ?? null} world={activeConfig?.levelName ?? null} />
            </Suspense>
          )}
        </section>

        <section
          id="panel-worlds"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-worlds"
          tabIndex={0}
          hidden={activeSection !== 'worlds'}
        >
          {activeSection === 'worlds' && (
            <Suspense fallback={<PanelLoadingFallback label="Chargement du gestionnaire de mondes…" />}>
              <WorldsPanel
                reduceMotion={reduceMotion}
                animatePanelEntry={animatePanelEntry}
                canOperate={canOperate}
                canAdmin={canAdmin}
                configurationLocked={configurationLocked}
                configurationVersion={versions.some((version) => version.version === configuration.version) ? configuration.version : ''}
                versionsAvailable={versions.length > 0}
                isValidImportVersion={versions.some((version) => version.version === worldImportVersion)}
                worlds={worlds}
                worldsLoad={worldsLoad}
                activeWorld={activeWorld}
                installedVersion={activeConfig?.version ?? null}
                startDisabled={startDisabled}
                switchLocked={switchLocked}
                recoveryRequired={worldRecoveryRequired}
                recoveryDisabled={worldRecoveryDisabled}
                worldManagerError={worldManagerError}
                resumePreflight={resumePreflight}
                worldVersionOptions={worldVersionOptions}
                worldImportVersion={worldImportVersion}
                worldImportName={worldImportName}
                worldImportFile={worldImportFile}
                worldImportInputRef={worldImportInputRef}
                worldBusyId={worldBusyId}
                renameWorldId={renameWorldId}
                renameWorldValue={renameWorldValue}
                assignWorldVersion={assignWorldVersion}
                worldSwipeNonce={worldSwipeNonce}
                packWorldId={packWorldId}
                packWorld={packWorld}
                readyPackWorlds={readyPackWorlds}
                packImportLocked={packImportLocked}
                packMutationLocked={packMutationLocked}
                worldPackFile={worldPackFile}
                worldPackInputRef={worldPackInputRef}
                worldPackLoading={worldPackLoading}
                worldPacks={worldPacks}
                onRefreshWorlds={() => { void refreshWorlds().catch(() => undefined); }}
                onSetWorldImportVersion={setWorldImportVersion}
                onSetWorldImportName={setWorldImportName}
                onSelectWorldImportFile={(file) => {
                  setWorldImportFile(file);
                  if (file && !worldImportName) setWorldImportName(file.name.replace(/\.(mcworld|zip)$/i, ''));
                }}
                onImportWorld={() => { void handleImportWorld(); }}
                onChooseNewWorld={chooseNewWorld}
                onChooseWorld={chooseWorld}
                onValidateResume={(world) => { void handleResumePreflight(world); }}
                onSwitchWorld={(world) => { void handleSwitchWorld(world); }}
                onRecoverWorldSwitch={() => { void handleRecoverWorldSwitch(); }}
                onStartServer={() => { void handleStart(); }}
                onExportWorld={handleExportWorld}
                onStartRenameWorld={(world) => { setRenameWorldId(world.id); setRenameWorldValue(world.name); }}
                onCancelRenameWorld={() => setRenameWorldId(null)}
                onChangeRenameWorldValue={setRenameWorldValue}
                onCommitRenameWorld={(world) => { void handleRenameWorld(world); }}
                onChangeAssignWorldVersion={(worldId, version) => setAssignWorldVersion((current) => ({ ...current, [worldId]: version }))}
                onAssignWorld={(world) => { void handleAssignWorld(world); }}
                onDeleteWorld={handleDeleteWorld}
                onResetWorldSwipe={(worldId) => setWorldSwipeNonce((current) => ({ ...current, [worldId]: (current[worldId] ?? 0) + 1 }))}
                onCopy={handleCopy}
                onSetPackWorldId={setPackWorldId}
                onSelectWorldPackFile={setWorldPackFile}
                onImportPack={() => { void handleImportPack(); }}
                onTogglePack={(pack) => { void handleTogglePack(pack); }}
              />
            </Suspense>
          )}
        </section>

        <section
          id="panel-diagnostics"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-diagnostics"
          tabIndex={0}
          hidden={activeSection !== 'diagnostics'}
        >
          {activeSection === 'diagnostics' && (
            <Suspense fallback={<PanelLoadingFallback label="Chargement des diagnostics…" />}>
              <DiagnosticsPanel
                reduceMotion={reduceMotion}
                animatePanelEntry={animatePanelEntry}
                canOperate={canOperate}
                chatbot={chatbot}
                chatbotPillStatus={chatbotPillStatus}
                chatbotPillLabel={chatbotPillLabel}
                chatbotBusy={chatbotBusy}
                chatbotFeedback={chatbotFeedback}
                pipeline={pipeline}
                isPipelineBusy={isPipelineBusy}
                currentStepIndex={currentStepIndex}
                system={system}
                serverDirectory={status?.serverDirectory}
                tunnelProvider={tunnelProvider}
                onChatbotLink={() => { void handleChatbotLink(); }}
                onChatbotCancel={() => { void handleChatbotCancel(); }}
                onChatbotUnlink={() => { void handleChatbotUnlink(); }}
                onChatbotUnlinkUndo={() => {
                  setChatbotFeedback('Déliaison annulée.');
                  pushPanelToast({ tone: 'info', title: 'Déliaison annulée', description: 'Le compte Bedrock dédié et ses jetons restent inchangés.' });
                }}
              />
            </Suspense>
          )}
        </section>

        <section
          id="panel-operations"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-operations"
          tabIndex={0}
          hidden={activeSection !== 'operations'}
        >
          {activeSection === 'operations' && (
            <Suspense fallback={<PanelLoadingFallback label="Chargement des opérations…" />}>
              <OperationsView
                key={`operations:${authStatus?.username ?? ''}:${panelRole ?? ''}`}
                role={panelRole}
                authStatus={authStatus}
                worlds={worlds}
                worldsLoad={worldsLoad}
                state={status?.state ?? null}
                lifecycleBusy={isPipelineBusy}
                system={status?.system ?? null}
                snapshots={status?.snapshots ?? null}
                recovery={status?.recovery ?? null}
                monitoring={status?.monitoring ?? null}
                refreshStatus={refreshStatus}
                onNotify={notifyPanel}
              />
              <RuntimeSettingsControls key={`runtime:${authStatus?.username ?? ''}:${panelRole ?? ''}`} canAdmin={canAdmin} />
            </Suspense>
          )}
        </section>

        <section
          id="panel-console"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-console"
          tabIndex={0}
          hidden={activeSection !== 'console'}
        >
          {activeSection === 'console' && (
            <Suspense fallback={<PanelLoadingFallback label="Chargement de la console…" />}>
              <ConsolePanel
                reduceMotion={reduceMotion}
                animatePanelEntry={animatePanelEntry}
                canOperate={canOperate}
                canAdmin={canAdmin}
                serverRunning={server?.status === 'running'}
                consoleConnected={consoleConnected}
                consoleLogs={consoleLogs}
                consoleError={consoleError}
                command={command}
                logViewportRef={logViewportRef}
                onCommandChange={setCommand}
                onSubmitCommand={handleCommand}
              />
            </Suspense>
          )}
        </section>

        <section
          id="panel-pixel-studio"
          className="ncraft-tab-panel"
          role="tabpanel"
          aria-labelledby="mobile-tab-pixel-studio"
          tabIndex={0}
          hidden={activeSection !== 'pixel-studio'}
        >
          {activeSection === 'pixel-studio' && (canOperate ? (
            <Suspense fallback={<PanelLoadingFallback label="Chargement de Pixel Studio…" />}>
              <PixelStudioView key={`${authStatus?.username ?? ''}:${panelRole ?? ''}`} onNotify={notifyPanel} />
            </Suspense>
          ) : (
            <div className="nether-callout nether-callout--warning" role="status">
              <ShieldCheck size={17} />
              <span>La génération d’images et d’animations est réservée aux comptes operator, admin ou owner.</span>
            </div>
          ))}
        </section>

        <footer className="ncraft-footer">
          <span><Activity size={14} /> Panel mono-instance · pas de Docker imbriqué · aucune base de données</span>
          <span>{system?.checkedAt ? `Dernier précontrôle · ${new Date(system.checkedAt).toLocaleTimeString('fr-FR')}` : 'Précontrôle en attente'}</span>
        </footer>
      </div>

      <nav className="mobile-dock" role="tablist" aria-label="Sections du panneau" aria-orientation="horizontal">
        {PANEL_TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              id={`mobile-tab-${tab.id}`}
              role="tab"
              aria-label={tab.label}
              aria-controls={`panel-${tab.id}`}
              aria-selected={activeSection === tab.id}
              tabIndex={activeSection === tab.id ? 0 : -1}
              onClick={() => switchPanel(tab.id)}
              onKeyDown={(event) => handleMobileTabKeyDown(event, tab.id)}
            >
              <Icon size={17} aria-hidden="true" />
              <span className="mobile-dock__label" aria-hidden="true">
                <span className="mobile-dock__label-full">{tab.label}</span>
                <span className="mobile-dock__label-compact">{tab.compactLabel}</span>
              </span>
            </button>
          );
        })}
      </nav>

      </LiveDashboardShell>

      {panelToasts.length > 0 && (
        <div className="ncraft-toast-stack" role="region" aria-label="Notifications du panneau">
          {panelToasts.map((toast) => {
            const look = PANEL_TOAST_LOOKS[toast.tone];
            return (
              <SwipeToast
                key={toast.id}
                title={toast.title}
                description={toast.description}
                icon={look.icon}
                background={look.background}
                color="#fff7f0"
                fuseColor={look.fuse}
                width={440}
                radius={13}
                duration={5200}
                fuse="bottom"
                closeButton
                closeLabel="Fermer la notification"
                inline
                onClose={() => dismissPanelToast(toast.id)}
                className="ncraft-panel-toast"
              />
            );
          })}
        </div>
      )}

      <AnimatePresence initial={false}>
        {aboutOpen && <AboutModal key="about" onClose={() => setAboutOpen(false)} />}
      </AnimatePresence>
    </main>
  );
}
