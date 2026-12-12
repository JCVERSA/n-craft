import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface CollapsedTooltipProps {
  enabled: boolean;
  label: string;
  secondary?: string;
  children: (triggerProps: {
    'aria-describedby'?: string;
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => void;
    onMouseLeave: () => void;
    onFocus: (event: React.FocusEvent<HTMLElement>) => void;
    onBlur: () => void;
  }) => ReactNode;
}

/**
 * Portal-mounted tooltip for the collapsed icon-only sidebar.
 * Avoids overflow-hidden clipping on the width-animating <aside> while
 * supporting both pointer hover and keyboard focus.
 */
export function CollapsedTooltip({
  enabled,
  label,
  secondary,
  children,
}: CollapsedTooltipProps) {
  const tooltipId = useId();
  const [anchorRect, setAnchorRect] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!enabled || !anchorRect) return undefined;
    const close = () => setAnchorRect(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', close, true);
    };
  }, [anchorRect, enabled]);

  useEffect(() => {
    if (!enabled) setAnchorRect(null);
  }, [enabled]);

  const showForElement = (el: HTMLElement) => {
    if (!enabled || typeof document === 'undefined') return;
    const rect = el.getBoundingClientRect();
    setAnchorRect({
      top: rect.top + rect.height / 2,
      left: rect.right + 10,
    });
  };

  return (
    <>
      {children({
        'aria-describedby': enabled && anchorRect ? tooltipId : undefined,
        onMouseEnter: (event) => showForElement(event.currentTarget),
        onMouseLeave: () => setAnchorRect(null),
        onFocus: (event) => {
          // Only show on keyboard focus-visible to avoid sticky tooltips after mouse clicks
          if (event.currentTarget.matches(':focus-visible')) {
            showForElement(event.currentTarget);
          }
        },
        onBlur: () => setAnchorRect(null),
      })}
      {enabled &&
        anchorRect &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            style={{ top: anchorRect.top, left: anchorRect.left }}
            className="pointer-events-none fixed z-[80] -translate-y-1/2 rounded-lg border border-white/[0.1] bg-[#241A35] px-2.5 py-1.5 shadow-xl"
          >
            <div className="whitespace-nowrap text-xs font-semibold text-[#F3EEFC]">{label}</div>
            {secondary && (
              <div className="whitespace-nowrap font-mono text-[10.5px] text-[#B8AED0]">{secondary}</div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
