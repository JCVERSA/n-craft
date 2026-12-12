import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';

export type ConnectedExpandableTone = 'canvas' | 'nested';

interface ConnectedExpandableProps {
  /** Header content inside the clickable toggle button */
  header: ReactNode;
  /** Optional secondary info/actions shown on the right side of the header before the chevron */
  headerMeta?: ReactNode;
  /** Body content revealed inside the joined tonal surface */
  children: ReactNode;
  /** Controlled expanded state; omit for uncontrolled */
  expanded?: boolean;
  /** Initial state when uncontrolled */
  defaultExpanded?: boolean;
  /** Toggle callback */
  onToggle?: (nextExpanded: boolean) => void;
  /**
   * 'canvas' = sits on #0B0912 main canvas (header #1C1728 when open, #15111F collapsed -> joined body #15111F)
   * 'nested' = sits inside a #15111F or #1C1728 surface (header #1C1728 / #241A35 -> joined body #120E1B)
   */
  tone?: ConnectedExpandableTone;
  /** Allow dropdown popovers inside body to escape overflow when open */
  allowOverflowWhenOpen?: boolean;
  /** Keep children mounted in DOM when collapsed so form/tool inputs never reset (default true) */
  preserveState?: boolean;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  /** Optional accessible label override for toggle button */
  ariaLabel?: string;
}

export function ConnectedExpandable({
  header,
  headerMeta,
  children,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onToggle,
  tone = 'canvas',
  allowOverflowWhenOpen = false,
  preserveState = true,
  className = '',
  headerClassName = '',
  bodyClassName = '',
  ariaLabel,
}: ConnectedExpandableProps) {
  const { reducedMotion } = useNebulaMotion();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded);
  const expanded = controlledExpanded ?? uncontrolledExpanded;
  const panelId = useId();
  const buttonId = useId();

  const handleToggle = () => {
    const next = !expanded;
    if (controlledExpanded === undefined) {
      setUncontrolledExpanded(next);
    }
    onToggle?.(next);
  };

  return (
    <div
      className={`nc-joined nc-joined--${tone}${expanded ? ' is-expanded' : ''}${
        className ? ` ${className}` : ''
      }`}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <button
        id={buttonId}
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={ariaLabel}
        onClick={handleToggle}
        className={`nc-joined__header${headerClassName ? ` ${headerClassName}` : ''}`}
      >
        <div className="min-w-0 flex-1 text-left">{header}</div>
        <div className="flex items-center gap-3 shrink-0">
          {headerMeta}
          <ChevronDown
            size={17}
            aria-hidden="true"
            className={`text-[#A78BFA] transition-transform duration-200 ease-out ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </div>
      </button>

      {(preserveState || expanded) && (
        <div
          id={panelId}
          role="region"
          aria-labelledby={buttonId}
          aria-hidden={!expanded}
          inert={!expanded ? true : undefined}
          data-expanded={expanded ? 'true' : 'false'}
          data-reduced={reducedMotion ? 'true' : 'false'}
          data-allow-overflow={allowOverflowWhenOpen ? 'true' : 'false'}
          className={`nc-joined__collapse nc-grid-collapse${!expanded ? ' pointer-events-none' : ''}`}
        >
          <div className="nc-grid-collapse__inner">
            <div className={`nc-joined__body${bodyClassName ? ` ${bodyClassName}` : ''}`}>
              {children}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
