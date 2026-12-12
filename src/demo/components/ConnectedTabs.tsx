import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getTabTransitionPreset } from '../motion/motionPresets.ts';

export interface ConnectedTabItem<T extends string> {
  value: T;
  label: string;
  badge?: string | number;
}

interface ConnectedTabsProps<T extends string> {
  tabs: readonly ConnectedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  layoutId?: string;
  children: ReactNode;
  className?: string;
  panelClassName?: string;
}

interface BridgeMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function ConnectedTabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  children,
  className = '',
  panelClassName = '',
}: ConnectedTabsProps<T>) {
  const { reducedMotion } = useNebulaMotion();
  const baseId = useId();
  const railRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasPlacedRef = useRef(false);
  const [bridge, setBridge] = useState<BridgeMetrics | null>(null);
  const [enableSlide, setEnableSlide] = useState(false);

  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.value === value),
  );

  const measureBridge = useCallback(() => {
    const activeButton = tabRefs.current[activeIndex];
    if (!activeButton) return;
    const next: BridgeMetrics = {
      left: activeButton.offsetLeft,
      top: activeButton.offsetTop,
      width: activeButton.offsetWidth,
      height: activeButton.offsetHeight,
    };
    setBridge((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
    if (!hasPlacedRef.current) {
      hasPlacedRef.current = true;
    } else if (!enableSlide) {
      setEnableSlide(true);
    }
  }, [activeIndex, enableSlide]);

  const tabSignature = tabs.map((tab) => `${tab.value}:${tab.label}:${tab.badge ?? ''}`).join('|');

  useLayoutEffect(() => {
    measureBridge();
  }, [measureBridge, tabSignature]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureBridge();
    });
    observer.observe(rail);
    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(measureBridge);
    }
    return () => observer.disconnect();
  }, [measureBridge]);

  useEffect(() => {
    const activeButton = tabRefs.current[activeIndex];
    if (activeButton && typeof activeButton.scrollIntoView === 'function') {
      activeButton.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }, [activeIndex, reducedMotion]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') nextIndex = index === 0 ? last : index - 1;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = last;

    if (nextIndex === null) return;
    event.preventDefault();
    const target = tabs[nextIndex];
    if (!target) return;
    onChange(target.value);
    tabRefs.current[nextIndex]?.focus();
  };

  const activeTabId = `${baseId}-tab-${value}`;
  const activePanelId = `${baseId}-panel`;

  return (
    <div className={`nc-connected-tabs${className ? ` ${className}` : ''}`}>
      <div className="nc-connected-tabs__rail-wrap">
        <div
          ref={railRef}
          role="tablist"
          aria-label={ariaLabel}
          data-bridge-ready={bridge ? 'true' : undefined}
          className="nc-connected-tabs__rail"
        >
          <span
            aria-hidden="true"
            className={`nc-connected-tabs__bridge${
              enableSlide && !reducedMotion ? ' is-animated' : ''
            }`}
            style={
              bridge
                ? {
                    transform: `translate3d(${bridge.left}px, 0, 0)`,
                    top: `${bridge.top}px`,
                    width: `${bridge.width}px`,
                    height: `${bridge.height}px`,
                    opacity: 1,
                  }
                : { opacity: 0 }
            }
          />
          {tabs.map((tab, index) => {
            const active = index === activeIndex;
            const tabId = `${baseId}-tab-${tab.value}`;
            return (
              <button
                key={tab.value}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={tabId}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={activePanelId}
                tabIndex={active ? 0 : -1}
                onClick={() => onChange(tab.value)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                className={`nc-connected-tabs__tab${active ? ' is-active' : ''}`}
              >
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  <span>{tab.label}</span>
                  {tab.badge !== undefined && (
                    <span
                      className={`font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                        active ? 'text-[#A78BFA]' : 'text-[#8D83A6]'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        id={activePanelId}
        role="tabpanel"
        aria-labelledby={activeTabId}
        className={`nc-connected-tabs__panel${panelClassName ? ` ${panelClassName}` : ''}`}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={value}
            {...getTabTransitionPreset(reducedMotion)}
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
