import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getInteractiveButtonProps, getVerticalEntrancePreset } from '../motion/motionPresets.ts';

interface NebulaEmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  motif?: 'world' | 'console' | 'checks' | 'archive' | 'search';
  compact?: boolean;
  extra?: ReactNode;
}

function EmptyMotif({ motif }: { motif: NonNullable<NebulaEmptyStateProps['motif']> }) {
  if (motif === 'console') {
    return (
      <svg width="42" height="42" viewBox="0 0 44 44" fill="none" className="text-[#69E5EA]" aria-hidden="true">
        <rect x="5" y="8" width="34" height="28" rx="6" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" fill="#15111F" />
        <path d="M13 18L18 22L13 26" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M22 26H30" stroke="#A78BFA" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (motif === 'checks') {
    return (
      <svg width="42" height="42" viewBox="0 0 44 44" fill="none" className="text-[#A78BFA]" aria-hidden="true">
        <path d="M22 6L36 14V30L22 38L8 30V14L22 6Z" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" fill="#15111F" />
        <path d="M15 22H19L21.5 17L24.5 27L27 22H29.5" stroke="#69E5EA" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (motif === 'archive') {
    return (
      <svg width="42" height="42" viewBox="0 0 44 44" fill="none" className="text-[#69E5EA]" aria-hidden="true">
        <rect x="7" y="10" width="30" height="8" rx="3" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" fill="#15111F" />
        <path d="M10 18H34V32C34 33.6569 32.6569 35 31 35H13C11.3431 35 10 33.6569 10 32V18Z" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5" fill="#120E1B" />
        <path d="M18 24H26" stroke="#A78BFA" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  // 'world' or 'search': isometric wireframe cube motif
  return (
    <svg width="42" height="42" viewBox="0 0 44 44" fill="none" className="text-[#A78BFA]" aria-hidden="true">
      <path d="M22 6L36 14V30L22 38L8 30V14L22 6Z" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" fill="#15111F" />
      <path d="M8 14L22 22L36 14" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.4" />
      <path d="M22 22V38" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.4" />
      <path d="M22 11L27 14L22 17L17 14L22 11Z" fill="#69E5EA" fillOpacity="0.7" />
    </svg>
  );
}

export function NebulaEmptyState({
  title,
  description,
  actionLabel,
  onAction,
  actionDisabled = false,
  motif = 'world',
  compact = false,
  extra,
}: NebulaEmptyStateProps) {
  const { reducedMotion, isTouch } = useNebulaMotion();

  return (
    <motion.div
      {...getVerticalEntrancePreset(reducedMotion)}
      className={`flex flex-col items-center justify-center text-center ${
        compact ? 'py-7 px-4 gap-2.5' : 'py-10 px-6 gap-3'
      }`}
    >
      <div className="relative grid place-items-center">
        <div
          className="pointer-events-none absolute -inset-3 rounded-full opacity-70"
          style={{
            background: 'radial-gradient(circle, rgba(167, 139, 250, 0.14) 0%, transparent 70%)',
          }}
          aria-hidden="true"
        />
        <div className="relative">
          <EmptyMotif motif={motif} />
        </div>
      </div>
      <div className="space-y-1 max-w-sm">
        <p className="text-sm font-semibold text-[#F3EEFC]">{title}</p>
        <p className="text-xs leading-relaxed text-[#8D83A6]">{description}</p>
      </div>
      {actionLabel && onAction && (
        <motion.button
          type="button"
          disabled={actionDisabled}
          {...getInteractiveButtonProps(reducedMotion, actionDisabled, isTouch)}
          onClick={onAction}
          className="mt-1 nether-btn nether-btn--quiet nether-btn--tiny"
        >
          {actionLabel}
        </motion.button>
      )}
      {extra}
    </motion.div>
  );
}
