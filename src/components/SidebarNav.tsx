import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  InformationCircleIcon,
  LockPasswordIcon,
} from '@hugeicons/core-free-icons';
import { PanelLeftClose, PanelLeftOpen, SlidersHorizontal } from 'lucide-react';
import { motion } from 'motion/react';
import type { PanelRole, ServerLifecycle } from '../types/backend.ts';
import type { PanelTabId } from '../views/panel/panelHelpers.ts';
import { RESOLVED_NAV_GROUPS } from '../navigation/shellNavigation.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getInteractiveButtonProps } from '../motion/motionPresets.ts';
import { BdsVersionBadge } from './BdsVersionBadge.tsx';
import { CollapsedTooltip } from './CollapsedTooltip.tsx';
import { NebulaBrandMark } from './NebulaBrandMark.tsx';
import { NebulaStatus, serverStatusPresentation } from './StatusPill.tsx';

interface SidebarNavProps {
  activeTab: PanelTabId;
  onSelectTab: (tab: PanelTabId) => void;
  serverStatus: ServerLifecycle | undefined;
  bdsVersion: string | null;
  activeWorldName: string;
  role: PanelRole | null;
  username: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  onLogout: () => void;
  logoutBusy: boolean;
}

interface NavIndicatorMetrics {
  left: number;
  top: number;
  height: number;
}

export const SidebarNav = memo(function SidebarNav({
  activeTab,
  onSelectTab,
  serverStatus,
  bdsVersion,
  activeWorldName,
  role,
  username,
  collapsed,
  onToggleCollapse,
  onOpenSettings,
  onOpenAbout,
  onLogout,
  logoutBusy,
}: SidebarNavProps) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const statusInfo = serverStatusPresentation(serverStatus);

  const navRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Partial<Record<PanelTabId, HTMLButtonElement | null>>>({});
  const hasPlacedRef = useRef(false);
  const prevCollapsedRef = useRef(collapsed);
  const [indicator, setIndicator] = useState<NavIndicatorMetrics | null>(null);
  const [enableSlide, setEnableSlide] = useState(false);

  const measureIndicator = useCallback(() => {
    const activeButton = itemRefs.current[activeTab];
    if (!activeButton || activeButton.offsetHeight === 0) return;
    const next: NavIndicatorMetrics = {
      left: activeButton.offsetLeft + (collapsed ? 4 : 6),
      top: activeButton.offsetTop + 9,
      height: Math.max(12, activeButton.offsetHeight - 18),
    };
    setIndicator((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.height === next.height
        ? prev
        : next,
    );
    if (prevCollapsedRef.current !== collapsed) {
      prevCollapsedRef.current = collapsed;
      setEnableSlide(false);
      return;
    }
    if (!hasPlacedRef.current) {
      hasPlacedRef.current = true;
    } else if (!enableSlide) {
      setEnableSlide(true);
    }
  }, [activeTab, collapsed, enableSlide]);

  useLayoutEffect(() => {
    measureIndicator();
  }, [measureIndicator]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureIndicator();
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, [measureIndicator]);

  return (
    <aside
      aria-label="Navigation principale"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={`hidden md:flex md:shrink-0 md:flex-col nc-sidebar-aside sticky top-0 z-40 h-screen h-dvh overflow-hidden transition-[width] duration-[var(--duration-view)] ease-[var(--ease-settle)] ${
        collapsed ? 'md:w-[72px]' : 'md:w-[248px]'
      }`}
    >
      {/* Fixed 52px Brand + Collapse Header aligned horizontally with TopHeader */}
      <div
        className={`shrink-0 flex h-[52px] items-center border-b border-white/[0.06] ${
          collapsed ? 'justify-center px-2' : 'justify-between gap-2 px-3.5'
        }`}
      >
        {collapsed ? (
          <CollapsedTooltip enabled={collapsed} label="Développer la navigation">
            {(tooltipProps) => (
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label="Développer la navigation"
                aria-expanded="false"
                {...tooltipProps}
                className="group relative grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[#1C1728] ring-1 ring-white/[0.07] p-1 hover:bg-[#241A35] hover:ring-[#A78BFA]/35 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]/70"
              >
                <span className="grid h-full w-full place-items-center transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0">
                  <NebulaBrandMark />
                </span>
                <PanelLeftOpen
                  size={16}
                  aria-hidden="true"
                  className="pointer-events-none absolute text-[#F3EEFC] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </button>
            )}
          </CollapsedTooltip>
        ) : (
          <>
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onToggleCollapse}
                title="Réduire la navigation"
                aria-label="Réduire la navigation"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[#1C1728] ring-1 ring-white/[0.07] p-1 hover:bg-[#241A35] hover:ring-[#A78BFA]/30 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]/70"
              >
                <NebulaBrandMark />
              </button>
              <div className="min-w-0 whitespace-nowrap">
                <div className="text-[14px] font-bold tracking-tight text-[#F3EEFC] truncate" translate="no">
                  Nebula Craft
                </div>
                <div className="text-[11px] leading-tight text-[#8D83A6] truncate">
                  Bedrock Control Deck
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onToggleCollapse}
              title="Réduire la navigation"
              aria-label="Réduire la navigation"
              aria-expanded="true"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[#8D83A6] hover:bg-[#1C1728] hover:text-[#F3EEFC] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]/70"
            >
              <PanelLeftClose size={15} />
            </button>
          </>
        )}
      </div>

      {/* Scrollable Grouped Navigation + Signature Instance active Status */}
      <div
        className={`nc-sidebar-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden ${
          collapsed ? 'pl-2 pr-0 py-3' : 'pl-3 pr-0 py-3'
        } flex flex-col justify-between gap-3`}
      >
        <nav ref={navRef} className="relative flex flex-col gap-3.5" aria-label="Sections du panneau" data-sidebar-nav="true">
          <span
            aria-hidden="true"
            className={`nc-sliding-indicator pointer-events-none absolute top-0 left-0 z-10 w-[3px] rounded-full bg-[#A78BFA]${
              enableSlide && !reducedMotion ? ' is-animated' : ''
            }`}
            style={
              indicator
                ? {
                    transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
                    height: `${indicator.height}px`,
                    opacity: 1,
                  }
                : { opacity: 0 }
            }
          />
          {RESOLVED_NAV_GROUPS.map((group, groupIdx) => (
            <div key={group.id} className="flex flex-col gap-0.5">
              {!collapsed ? (
                <div className="px-3 pr-6 pb-1 text-[11px] font-medium text-[#8D83A6] whitespace-nowrap">
                  {group.label}
                </div>
              ) : (
                groupIdx > 0 && <div className="mx-3 mr-4 my-1.5 border-t border-white/[0.06]" aria-hidden="true" />
              )}

              {group.items.map((tab) => {
                const active = activeTab === tab.id;
                const layoutPadding = collapsed
                  ? active
                    ? 'mr-0 justify-center pl-2 pr-[16px]'
                    : 'mr-2 justify-center px-2'
                  : active
                    ? 'mr-0 gap-2.5 pl-3 pr-6'
                    : 'mr-3 gap-2.5 px-3';

                return (
                  <CollapsedTooltip
                    key={tab.id}
                    enabled={collapsed}
                    label={tab.label}
                    secondary={tab.description}
                  >
                    {(tooltipProps) => (
                      <motion.button
                        ref={(el) => {
                          itemRefs.current[tab.id] = el;
                        }}
                        type="button"
                        aria-label={collapsed ? tab.label : undefined}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => onSelectTab(tab.id)}
                        {...tooltipProps}
                        {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
                        className={`nc-sidebar-link group ${layoutPadding}${active ? ' is-active' : ''}`}
                      >
                        {active && (
                          <>
                            <span
                              className="pointer-events-none absolute inset-y-0 left-0 right-[14px] rounded-l-[14px] border-y border-l border-[#F3EEFC]/[0.06]"
                              aria-hidden="true"
                            />
                            <span
                              className="pointer-events-none absolute inset-y-0 -right-[2px] w-[3px] bg-[#0B0912]"
                              aria-hidden="true"
                            />
                            <svg
                              width="16"
                              height="15"
                              viewBox="0 0 16 15"
                              fill="none"
                              aria-hidden="true"
                              className="pointer-events-none absolute -right-[2px] -top-[14px] z-[2] block"
                            >
                              <path d="M 14 0 A 14 14.5 0 0 1 0 14.5 L 0 15 L 16 15 L 16 0 Z" fill="#0B0912" />
                              <path
                                d="M 13.5 0 L 13.5 0.5 A 13.5 14 0 0 1 0 14.5"
                                stroke="rgba(243, 238, 252, 0.06)"
                                strokeWidth="1"
                              />
                            </svg>
                            <svg
                              width="16"
                              height="15"
                              viewBox="0 0 16 15"
                              fill="none"
                              aria-hidden="true"
                              className="pointer-events-none absolute -right-[2px] -bottom-[14px] z-[2] block"
                            >
                              <path d="M 0 0 L 16 0 L 16 15 L 14 15 A 14 14.5 0 0 0 0 0.5 Z" fill="#0B0912" />
                              <path
                                d="M 0 0.5 A 13.5 14 0 0 1 13.5 14.5 L 13.5 15"
                                stroke="rgba(243, 238, 252, 0.06)"
                                strokeWidth="1"
                              />
                            </svg>
                          </>
                        )}
                        <span
                          className={`relative z-10 grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors duration-150 ${
                            active ? 'text-[#A78BFA]' : 'text-[#8D83A6] group-hover:text-[#A78BFA]'
                          }`}
                        >
                          <HugeiconsIcon icon={tab.icon} size={16} strokeWidth={1.9} />
                        </span>
                        {!collapsed && <span className="relative z-10 truncate whitespace-nowrap">{tab.label}</span>}
                      </motion.button>
                    )}
                  </CollapsedTooltip>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Instance active Status */}
        <div className={collapsed ? 'pr-2' : 'pr-3'}>
          {collapsed ? (
            <CollapsedTooltip
              enabled={collapsed}
              label={activeWorldName}
              secondary={`${statusInfo.shortLabel} · ${bdsVersion ? `BDS ${bdsVersion}` : 'version indisponible'}`}
            >
              {(tooltipProps) => (
                <button
                  type="button"
                  onClick={() => onSelectTab('overview')}
                  aria-label={`Instance active ${activeWorldName} (${statusInfo.shortLabel})`}
                  {...tooltipProps}
                  className="relative mx-auto grid h-10 w-10 place-items-center rounded-xl bg-[#1C1728] ring-1 ring-white/[0.06] hover:bg-[#241A35] transition-colors"
                >
                  <img
                    src="/assets/minecraft/grass-block.webp"
                    alt=""
                    className="h-5 w-5 object-contain [image-rendering:pixelated]"
                  />
                  <span
                    className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rotate-45 rounded-[2px] ring-2 ring-[#15111F] ${
                      statusInfo.tone === 'moss'
                        ? 'bg-[#9BE6B0]'
                        : statusInfo.tone === 'magma'
                          ? 'bg-[#FFB875]'
                          : statusInfo.tone === 'danger'
                            ? 'bg-[#FF8F92]'
                            : 'bg-[#8D83A6]'
                    }`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </CollapsedTooltip>
          ) : (
            <button
              type="button"
              onClick={() => onSelectTab('overview')}
              className="w-full rounded-xl bg-[#1C1728]/85 ring-1 ring-white/[0.06] p-2.5 text-left hover:bg-[#241A35]/85 transition-colors space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[#8D83A6] whitespace-nowrap">Instance active</span>
                <NebulaStatus
                  label={statusInfo.shortLabel}
                  tone={statusInfo.tone}
                  pulse={statusInfo.pulse}
                  surface="inline"
                />
              </div>

              <div className="flex items-center gap-2 min-w-0">
                <img
                  src="/assets/minecraft/grass-block.webp"
                  alt=""
                  className="h-5 w-5 shrink-0 object-contain [image-rendering:pixelated]"
                />
                <span className="truncate text-[13px] font-semibold text-[#F3EEFC]">{activeWorldName}</span>
              </div>

              <BdsVersionBadge version={bdsVersion} compact />
            </button>
          )}
        </div>
      </div>

      {/* Browser preferences, about, and the authenticated account. */}
      <div className={`shrink-0 border-t border-white/[0.06] flex flex-col gap-2 ${collapsed ? 'p-2.5' : 'p-3'}`}>
        <div className={`flex ${collapsed ? 'flex-col items-center gap-1' : 'items-center gap-1.5'}`}>
          <CollapsedTooltip enabled={collapsed} label="Préférences" secondary="Préférences d’interface">
            {(tooltipProps) => (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="Préférences d’interface"
                {...tooltipProps}
                className={`flex items-center ${
                  collapsed ? 'justify-center w-10 h-9' : 'flex-1 gap-2 px-2.5 h-8'
                } rounded-lg text-xs font-medium text-[#B8AED0] hover:bg-[#1C1728] hover:text-[#F3EEFC] transition-colors whitespace-nowrap`}
              >
                <SlidersHorizontal size={14} className="shrink-0 text-[#8D83A6]" />
                {!collapsed && <span>Réglages</span>}
              </button>
            )}
          </CollapsedTooltip>

          <CollapsedTooltip enabled={collapsed} label="À propos" secondary="Panneau Nebula Craft">
            {(tooltipProps) => (
              <button
                type="button"
                onClick={onOpenAbout}
                aria-label="À propos de Nebula Craft"
                {...tooltipProps}
                className={`flex items-center ${
                  collapsed ? 'justify-center w-10 h-9' : 'flex-1 gap-2 px-2.5 h-8'
                } rounded-lg text-xs font-medium text-[#B8AED0] hover:bg-[#1C1728] hover:text-[#F3EEFC] transition-colors whitespace-nowrap`}
              >
                <HugeiconsIcon icon={InformationCircleIcon} size={15} className="shrink-0 text-[#8D83A6]" />
                {!collapsed && <span>À propos</span>}
              </button>
            )}
          </CollapsedTooltip>
        </div>

        <a href="/demo.html" aria-label="Démo isolée" title="Ouvrir la démo isolée (sans connexion au serveur)"
          className={`flex h-8 items-center rounded-lg text-xs font-medium text-[#B8AED0] hover:bg-[#1C1728] hover:text-[#F3EEFC] ${collapsed ? 'justify-center' : 'gap-2 px-2.5'}`}>
          <span aria-hidden="true">✦</span>{!collapsed && <span>Démo isolée</span>}
        </a>

        {collapsed ? (
          <CollapsedTooltip
            enabled={collapsed}
            label="Déconnexion"
            secondary={`${username} · ${role}`}
          >
            {(tooltipProps) => (
              <button
                type="button"
                onClick={onLogout}
                disabled={logoutBusy}
                aria-label="Déconnexion"
                {...tooltipProps}
                className="mx-auto grid h-9 w-10 place-items-center rounded-lg bg-[#1C1728] text-[#A78BFA] hover:bg-[#241A35] transition-colors"
              >
                <HugeiconsIcon icon={LockPasswordIcon} size={15} />
              </button>
            )}
          </CollapsedTooltip>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#1C1728] px-2.5 py-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[#F3EEFC]">{username}</p>
              <p className="font-mono text-[10.5px] capitalize text-[#A78BFA] whitespace-nowrap">
                Compte · {role ?? '—'}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              disabled={logoutBusy}
              aria-label="Déconnexion"
              title="Déconnexion du panneau"
              className="inline-flex h-7 items-center gap-1.5 rounded-[7px] bg-[#241A35] px-2.5 text-[11px] font-medium text-[#B8AED0] hover:bg-[#2C2140] hover:text-[#F3EEFC] transition-colors whitespace-nowrap shrink-0"
            >
              <HugeiconsIcon icon={LockPasswordIcon} size={12} />
              {logoutBusy ? 'Déconnexion…' : 'Quitter'}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
});
