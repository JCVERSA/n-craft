import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  Command,
  Globe,
  Info,
  Lock,
  Play,
  RefreshCw,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { PanelSimulation } from '../state/usePanelSimulation.ts';
import { PANEL_TABS } from '../state/panelSimulationCore.ts';
import type { PanelRole } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getModalBackdropPreset, getModalPanelPreset } from '../motion/motionPresets.ts';
import { NebulaEmptyState } from './NebulaEmptyState.tsx';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  sim: PanelSimulation;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Navigation' | 'Server & Simulation' | 'Worlds' | 'Preferences & Role';
  label: string;
  hint: string;
  keywords: string;
  icon: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onClose,
  sim,
  onOpenSettings,
  onOpenAbout,
}: CommandPaletteProps) {
  const { reducedMotion } = useNebulaMotion();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasPlacedRef = useRef(false);
  const prevResetKeyRef = useRef('');
  const [highlight, setHighlight] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [enableSlide, setEnableSlide] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const {
    activeConfig,
    capabilities,
    pipelineBusy,
    preferences,
    rerunDiagnostics,
    restartServer,
    role,
    runNetworkProbe,
    serverStatus,
    setActiveTab,
    setDemoLocked,
    setPreferences,
    startServer,
    stopServer,
    switchDemoRole,
    tunnel,
    worlds,
  } = sim;

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const navItems: PaletteItem[] = PANEL_TABS.map((tab) => ({
      id: `nav-${tab.id}`,
      group: 'Navigation',
      label: `Go to ${tab.label}`,
      hint: tab.description,
      keywords: `${tab.label} ${tab.shortLabel} ${tab.description}`,
      icon: tab.id === 'console' ? <Terminal size={15} /> : tab.id === 'worlds' ? <Globe size={15} /> : <Server size={15} />,
      onSelect: () => setActiveTab(tab.id),
    }));

    const serverActions: PaletteItem[] = [
      serverStatus === 'running'
        ? {
            id: 'act-stop',
            group: 'Server & Simulation',
            label: 'Stop Simulated Server',
            hint: capabilities.canOperate ? 'Graceful shutdown' : 'Requires Operator role or higher',
            keywords: 'stop shutdown server',
            icon: <Square size={14} className="text-[#FF8F92]" />,
            disabled: !capabilities.canOperate || pipelineBusy,
            onSelect: () => stopServer(),
          }
        : {
            id: 'act-start',
            group: 'Server & Simulation',
            label: 'Start Simulated Server',
            hint: capabilities.canOperate ? `Launch ${activeConfig.serverName}` : 'Requires Operator role or higher',
            keywords: 'start launch boot server',
            icon: <Play size={14} className="text-[#9BE6B0]" />,
            disabled: !capabilities.canOperate || pipelineBusy,
            onSelect: () => startServer(),
          },
      {
        id: 'act-restart',
        group: 'Server & Simulation',
        label: 'Restart Simulated Server',
        hint: capabilities.canOperate ? 'Cycle simulated BDS process' : 'Requires Operator role or higher',
        keywords: 'restart reboot cycle server',
        icon: <RefreshCw size={14} className="text-[#FFB875]" />,
        disabled: !capabilities.canOperate || serverStatus !== 'running' || pipelineBusy,
        onSelect: () => restartServer(),
      },
      {
        id: 'act-diagnostics',
        group: 'Server & Simulation',
        label: 'Run Diagnostics Sweep',
        hint: 'Simulate subsystem check progression & append report',
        keywords: 'diagnostics health checks sweep',
        icon: <Wrench size={14} className="text-[#69E5EA]" />,
        onSelect: () => {
          setActiveTab('diagnostics');
          rerunDiagnostics();
        },
      },
      {
        id: 'act-probe',
        group: 'Server & Simulation',
        label: 'Run RakNet UDP Probe',
        hint: `Ping simulated relay (${tunnel.provider})`,
        keywords: 'udp network probe ping latency',
        icon: <Activity size={14} className="text-[#69E5EA]" />,
        onSelect: () => runNetworkProbe(),
      },
    ];

    const worldItems: PaletteItem[] = worlds.slice(0, 4).map((w) => ({
      id: `world-${w.id}`,
      group: 'Worlds',
      label: `Open World: ${w.name}`,
      hint: `worlds/${w.folder} · ${w.version ?? 'Unassigned'}`,
      keywords: `world ${w.name} ${w.folder} ${w.version ?? ''}`,
      icon: <Globe size={14} className="text-[#9BE6B0]" />,
      onSelect: () => setActiveTab('worlds'),
    }));

    const prefItems: PaletteItem[] = [
      {
        id: 'pref-sidebar',
        group: 'Preferences & Role',
        label: preferences.sidebarCollapsed ? 'Expand Desktop Sidebar' : 'Collapse Desktop Sidebar',
        hint: 'Toggle compact navigation rail',
        keywords: 'sidebar collapse expand rail',
        icon: <SlidersHorizontal size={14} />,
        onSelect: () =>
          setPreferences((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed })),
      },
      {
        id: 'pref-settings',
        group: 'Preferences & Role',
        label: 'Open Interface Settings',
        hint: 'Console scroll, metric seconds, sidebar width',
        keywords: 'settings preferences modal',
        icon: <SlidersHorizontal size={14} />,
        onSelect: onOpenSettings,
      },
      {
        id: 'pref-about',
        group: 'Preferences & Role',
        label: 'About Nebula Craft',
        hint: 'Prototype info, links, and version details',
        keywords: 'about info version credits',
        icon: <Info size={14} />,
        onSelect: onOpenAbout,
      },
      {
        id: 'pref-login',
        group: 'Preferences & Role',
        label: 'Preview Demo Login Screen',
        hint: 'Switch into simulated Demo Mode login screen',
        keywords: 'login lock demo auth preview',
        icon: <Lock size={14} />,
        onSelect: () => setDemoLocked(true),
      },
      ...(['owner', 'admin', 'operator', 'viewer'] as PanelRole[]).map((roleOption) => ({
        id: `role-${roleOption}`,
        group: 'Preferences & Role' as const,
        label: `Switch Demo Role: ${roleOption}`,
        hint: role === roleOption ? 'Currently active preview role' : 'Test RBAC visibility & controls',
        keywords: `role switch rbac ${roleOption}`,
        icon: <Shield size={14} className="text-[#A78BFA]" />,
        onSelect: () => switchDemoRole(roleOption),
      })),
    ];

    return [...navItems, ...serverActions, ...worldItems, ...prefItems];
  }, [
    activeConfig.serverName,
    capabilities.canOperate,
    onOpenAbout,
    onOpenSettings,
    open,
    pipelineBusy,
    preferences.sidebarCollapsed,
    rerunDiagnostics,
    restartServer,
    role,
    runNetworkProbe,
    serverStatus,
    setActiveTab,
    setDemoLocked,
    setPreferences,
    startServer,
    stopServer,
    switchDemoRole,
    tunnel.provider,
    worlds,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [items, query]);

  const filterSignature = `${open}:${query}:${filtered.length}`;

  const measureHighlight = useCallback(() => {
    if (!open || filtered.length === 0) {
      hasPlacedRef.current = false;
      setEnableSlide(false);
      setHighlight(null);
      return;
    }
    const activeEl = itemRefs.current[activeIndex];
    if (!activeEl || activeEl.offsetHeight === 0) return;
    const next = {
      left: activeEl.offsetLeft,
      top: activeEl.offsetTop,
      width: activeEl.offsetWidth,
      height: activeEl.offsetHeight,
    };
    setHighlight((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
    if (prevResetKeyRef.current !== filterSignature) {
      prevResetKeyRef.current = filterSignature;
      hasPlacedRef.current = true;
      setEnableSlide(false);
      return;
    }
    if (!hasPlacedRef.current) {
      hasPlacedRef.current = true;
    } else if (!enableSlide) {
      setEnableSlide(true);
    }
  }, [activeIndex, enableSlide, filterSignature, filtered.length, open]);

  useLayoutEffect(() => {
    measureHighlight();
  }, [measureHighlight]);

  useEffect(() => {
    const list = listRef.current;
    if (!open || !list || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureHighlight();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [measureHighlight, open]);

  useEffect(() => {
    if (!open) return;
    const activeEl = itemRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'nearest',
      });
    }
  }, [activeIndex, open, reducedMotion]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleWindowKeyDown);
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [onClose, open]);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item || item.disabled) return;
    onClose();
    item.onSelect();
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          role="presentation"
          {...getModalBackdropPreset(reducedMotion)}
          className="fixed inset-0 z-[95] flex items-start justify-center bg-[#07050D]/80 px-4 pt-[12vh] backdrop-blur-md"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Nebula Craft command palette"
            {...getModalPanelPreset(reducedMotion)}
            className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-white/[0.11] bg-[#15111F] shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                runItem(filtered[activeIndex]);
              }
            }}
          >
            {/* Search Bar */}
            <div className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-3">
              <Search size={16} className="shrink-0 text-[#A78BFA]" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls="nebula-command-list"
                placeholder="Jump to view, world, role, or simulated action…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full bg-transparent text-sm text-[#F3EEFC] placeholder:text-[#8D83A6] focus:outline-none"
              />
              <kbd className="hidden sm:inline-flex shrink-0 items-center rounded bg-[#1C1728] px-1.5 py-0.5 font-mono text-[10px] text-[#8D83A6]">
                ESC
              </kbd>
            </div>

            {/* Results */}
            <div
              ref={listRef}
              id="nebula-command-list"
              role="listbox"
              className="relative max-h-[340px] overflow-y-auto p-2"
            >
              {filtered.length > 0 && (
                <span
                  aria-hidden="true"
                  className={`nc-sliding-indicator pointer-events-none absolute top-0 left-0 rounded-xl bg-[#241A35]${
                    enableSlide && !reducedMotion ? ' is-animated' : ''
                  }`}
                  style={
                    highlight
                      ? {
                          transform: `translate3d(${highlight.left}px, ${highlight.top}px, 0)`,
                          width: `${highlight.width}px`,
                          height: `${highlight.height}px`,
                          opacity: 1,
                        }
                      : { opacity: 0 }
                  }
                />
              )}
              {filtered.length === 0 ? (
                <NebulaEmptyState
                  compact
                  motif="search"
                  title={`No commands for "${query}"`}
                  description="Try searching by view name, world folder, role, or server action."
                  actionLabel="Clear Search"
                  onAction={() => {
                    setQuery('');
                    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
                  }}
                />
              ) : (
                filtered.map((item, idx) => {
                  const active = idx === activeIndex;
                  const showHeader = idx === 0 || filtered[idx - 1]?.group !== item.group;
                  return (
                    <div key={item.id}>
                      {showHeader && (
                        <div className="relative z-10 px-2.5 pt-2 pb-1 text-[11px] font-semibold text-[#8D83A6]">
                          {item.group}
                        </div>
                      )}
                      <button
                        ref={(el) => {
                          itemRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={active}
                        disabled={item.disabled}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => runItem(item)}
                        className={`relative z-10 flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 ${
                          item.disabled ? 'opacity-45 cursor-not-allowed' : ''
                        } ${active ? 'text-[#F3EEFC]' : 'text-[#B8AED0]'}`}
                      >
                        <div className="relative z-10 flex items-center gap-3 min-w-0">
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#1C1728] text-[#A78BFA]">
                            {item.icon}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold">{item.label}</div>
                            <div className="truncate text-[11px] text-[#8D83A6]">{item.hint}</div>
                          </div>
                        </div>
                        <span className="relative z-10 font-mono text-[10px] text-[#8D83A6] shrink-0">
                          {item.disabled ? 'Locked' : active ? 'Enter' : ''}
                        </span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer hints */}
            <div className="flex items-center justify-between border-t border-white/[0.06] bg-[#120E1B] px-4 py-2 text-[11px] text-[#8D83A6]">
              <span className="inline-flex items-center gap-1.5">
                <Command size={12} className="text-[#A78BFA]" />
                Simulated control deck actions only
              </span>
              <span className="font-mono">↑↓ navigate · ↵ run</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
