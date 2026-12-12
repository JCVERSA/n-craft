import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import { InformationCircleIcon, LockPasswordIcon } from '@hugeicons/core-free-icons';
import { SlidersHorizontal, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { RESOLVED_NAV_GROUPS } from '../navigation/shellNavigation.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import {
  getInteractiveButtonProps,
  getModalBackdropPreset,
  getSideDrawerPreset,
} from '../motion/motionPresets.ts';
import type { PanelRole, PanelTabId, ServerLifecycle } from '../types/panel.ts';
import { BdsVersionBadge } from './BdsVersionBadge.tsx';
import { NebulaBrandMark } from './NebulaBrandMark.tsx';
import { NebulaStatus, serverStatusPresentation } from './StatusPill.tsx';

interface MobileNavDrawerProps {
  open: boolean;
  onClose: () => void;
  activeTab: PanelTabId;
  onSelectTab: (tab: PanelTabId) => void;
  serverStatus: ServerLifecycle;
  bdsVersion: string;
  activeWorldName: string;
  role: PanelRole;
  demoUser: string;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  onLockDemo: () => void;
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>;
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
}

export function MobileNavDrawerContent({
  onClose,
  activeTab,
  onSelectTab,
  serverStatus,
  bdsVersion,
  activeWorldName,
  role,
  demoUser,
  onOpenSettings,
  onOpenAbout,
  onLockDemo,
}: Omit<MobileNavDrawerProps, 'open' | 'returnFocusRef'>) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const statusInfo = serverStatusPresentation(serverStatus);

  return (
    <div className="flex h-full min-h-0 flex-col pt-[env(safe-area-inset-top)] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {/* Drawer Brand Header */}
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[#1C1728] ring-1 ring-white/[0.07] p-1">
            <NebulaBrandMark />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[14px] font-bold tracking-tight text-[#F3EEFC]" translate="no">
              Nebula Craft
            </div>
            <div className="truncate text-[11px] leading-tight text-[#8D83A6]">
              Bedrock Control Deck
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          data-drawer-close="true"
          aria-label="Close navigation menu"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[#8D83A6] hover:bg-[#1C1728] hover:text-[#F3EEFC] transition-colors"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {/* Scrollable Workspace & Runtime Groups */}
      <div className="nc-no-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 flex flex-col justify-between gap-4">
        <nav className="flex flex-col gap-3" aria-label="Mobile navigation">
          {RESOLVED_NAV_GROUPS.map((group) => (
            <div key={group.id} className="flex flex-col gap-0.5">
              <div className="px-3 pb-1 text-[11px] font-medium text-[#8D83A6]">
                {group.label}
              </div>
              {group.items.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <motion.button
                    key={tab.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      onSelectTab(tab.id);
                      onClose();
                    }}
                    {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
                    className={`relative flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 text-left text-[13.5px] transition-colors ${
                      active
                        ? 'bg-[#1C1728] font-semibold text-[#F3EEFC] ring-1 ring-white/[0.06]'
                        : 'font-medium text-[#B8AED0] hover:bg-[#1C1728]/60 hover:text-[#F3EEFC]'
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[#A78BFA]"
                      />
                    )}
                    <span
                      className={`grid h-6 w-6 shrink-0 place-items-center rounded-md ${
                        active ? 'text-[#A78BFA]' : 'text-[#8D83A6]'
                      }`}
                    >
                      <HugeiconsIcon icon={tab.icon} size={17} strokeWidth={1.9} />
                    </span>
                    <span className="truncate">{tab.label}</span>
                  </motion.button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Active Instance Status */}
        <button
          type="button"
          onClick={() => {
            onSelectTab('overview');
            onClose();
          }}
          className="w-full rounded-xl bg-[#1C1728]/90 ring-1 ring-white/[0.06] p-3 text-left hover:bg-[#241A35] transition-colors space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#8D83A6]">Active Instance</span>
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
      </div>

      {/* Bottom Utility & Demo Account Footer */}
      <div className="shrink-0 border-t border-white/[0.06] p-3 grid gap-2">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
            className="flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#1C1728]/70 px-3 text-xs font-medium text-[#B8AED0] hover:bg-[#1C1728] hover:text-[#F3EEFC] transition-colors"
          >
            <SlidersHorizontal size={14} className="shrink-0 text-[#8D83A6]" />
            <span>Settings</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAbout();
            }}
            className="flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#1C1728]/70 px-3 text-xs font-medium text-[#B8AED0] hover:bg-[#1C1728] hover:text-[#F3EEFC] transition-colors"
          >
            <HugeiconsIcon icon={InformationCircleIcon} size={15} className="shrink-0 text-[#8D83A6]" />
            <span>About</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl bg-[#1C1728] px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-[#F3EEFC]">{demoUser}</p>
            <p className="font-mono text-[10.5px] capitalize text-[#A78BFA]">
              Demo · {role}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              onClose();
              onLockDemo();
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-[#241A35] px-2.5 text-xs font-medium text-[#B8AED0] hover:bg-[#2C2140] hover:text-[#F3EEFC] transition-colors"
          >
            <HugeiconsIcon icon={LockPasswordIcon} size={13} />
            Login
          </button>
        </div>
      </div>
    </div>
  );
}

export function MobileNavDrawer({
  open,
  onClose,
  returnFocusRef,
  ...contentProps
}: MobileNavDrawerProps) {
  const { reducedMotion } = useNebulaMotion();
  const drawerRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;

    const appRoot = document.getElementById('root');
    const hadInert = appRoot?.hasAttribute('inert') ?? false;
    const prevOverflow = document.body.style.overflow;
    appRoot?.setAttribute('inert', '');
    document.body.style.overflow = 'hidden';

    const panel = drawerRef.current;
    const frame = window.requestAnimationFrame(() => {
      const closeBtn = panel?.querySelector<HTMLElement>('[data-drawer-close="true"]');
      (closeBtn ?? panel)?.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const items = focusableElements(panel);
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleResize = () => {
      if (window.innerWidth >= 768) {
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
      if (!hadInert) appRoot?.removeAttribute('inert');
      document.body.style.overflow = prevOverflow;
      const returnTarget = returnFocusRef?.current;
      if (returnTarget?.isConnected) {
        window.requestAnimationFrame(() => {
          returnTarget.focus({ preventScroll: true });
        });
      }
    };
  }, [open, returnFocusRef]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex md:hidden">
          <motion.div
            aria-hidden="true"
            {...getModalBackdropPreset(reducedMotion)}
            onClick={onClose}
            className="fixed inset-0 bg-[#07050D]/75 backdrop-blur-sm"
          />
          <motion.aside
            ref={drawerRef}
            id="nebula-mobile-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            tabIndex={-1}
            {...getSideDrawerPreset(reducedMotion)}
            className="relative z-10 h-full w-[min(300px,86vw)] max-w-full bg-[#15111F] border-r border-white/[0.08] shadow-2xl outline-none"
          >
            <MobileNavDrawerContent onClose={onClose} {...contentProps} />
          </motion.aside>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
