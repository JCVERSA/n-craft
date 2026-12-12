import { AnimatePresence, motion } from 'motion/react';
import type { ServerLifecycle } from '../types/backend.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getStatusTransitionPreset } from '../motion/motionPresets.ts';
import { getServerStatusPresentation, type SignatureStatusTone } from '../utils/telemetryFormat.ts';

export type StatusTone = SignatureStatusTone;

export function serverStatusPresentation(status: ServerLifecycle | undefined): {
  label: string;
  shortLabel: string;
  tone: StatusTone;
  pulse: boolean;
} {
  return getServerStatusPresentation(status);
}

const TONE_TEXT: Record<StatusTone, string> = {
  moss: 'text-[#9BE6B0]',
  magma: 'text-[#FFB875]',
  danger: 'text-[#FF8F92]',
  portal: 'text-[#A78BFA]',
  soul: 'text-[#69E5EA]',
  neutral: 'text-[#B8AED0]',
};

const TONE_SURFACE: Record<StatusTone, string> = {
  moss: 'bg-[#9BE6B0]/[0.09] ring-1 ring-[#9BE6B0]/20',
  magma: 'bg-[#FFB875]/[0.09] ring-1 ring-[#FFB875]/22',
  danger: 'bg-[#FF8F92]/[0.10] ring-1 ring-[#FF8F92]/24',
  portal: 'bg-[#A78BFA]/[0.10] ring-1 ring-[#A78BFA]/24',
  soul: 'bg-[#69E5EA]/[0.09] ring-1 ring-[#69E5EA]/22',
  neutral: 'bg-[#1C1728] ring-1 ring-white/[0.08]',
};

/**
 * Custom geometric Bedrock-faceted status beacon.
 * Replaces generic circular status dots with a crisp Nebula Craft diamond/cube signature mark.
 */
export function StatusBeacon({
  tone,
  pulse = false,
  reducedMotion = false,
  size = 12,
  beaconVariant = 'diamond',
}: {
  tone: StatusTone;
  pulse?: boolean;
  reducedMotion?: boolean;
  size?: number;
  beaconVariant?: 'diamond' | 'chamfer';
}) {
  if (pulse && tone === 'magma') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 14 14"
        fill="none"
        className={`shrink-0 ${reducedMotion ? '' : 'animate-spin'}`}
        aria-hidden="true"
      >
        <path
          d="M7 1.5L12.5 7L7 12.5L1.5 7L7 1.5Z"
          stroke="currentColor"
          strokeOpacity="0.28"
          strokeWidth="1.4"
        />
        <path
          d="M7 1.5L12.5 7"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (tone === 'danger') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0" aria-hidden="true">
        <path
          d="M7 1.4L12.6 7L7 12.6L1.4 7L7 1.4Z"
          stroke="currentColor"
          strokeWidth="1.4"
          fill="currentColor"
          fillOpacity="0.16"
        />
        <path d="M5 5L9 9M9 5L5 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  if (tone === 'magma') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0" aria-hidden="true">
        <path
          d="M7 1.5L12.5 7L7 12.5L1.5 7L7 1.5Z"
          stroke="currentColor"
          strokeWidth="1.4"
          fill="currentColor"
          fillOpacity="0.16"
        />
        <rect x="6.25" y="4.2" width="1.5" height="3.4" rx="0.6" fill="currentColor" />
        <rect x="6.25" y="8.6" width="1.5" height="1.5" rx="0.6" fill="currentColor" />
      </svg>
    );
  }

  if (tone === 'neutral') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0" aria-hidden="true">
        <path
          d="M7 1.8L12.2 7L7 12.2L1.8 7L7 1.8Z"
          stroke="currentColor"
          strokeOpacity="0.65"
          strokeWidth="1.4"
        />
        <rect x="5.5" y="5.5" width="3" height="3" rx="0.5" fill="currentColor" fillOpacity="0.45" />
      </svg>
    );
  }

  if (beaconVariant === 'chamfer') {
    return (
      <span className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="relative" aria-hidden="true">
          <path
            d="M4.6 1.5H9.4L12.5 4.6V9.4L9.4 12.5H4.6L1.5 9.4V4.6L4.6 1.5Z"
            stroke="currentColor"
            strokeWidth="1.35"
            fill="currentColor"
            fillOpacity="0.16"
          />
          <path
            d="M5.4 4.8H8.6L9.2 5.4V8.6L8.6 9.2H5.4L4.8 8.6V5.4L5.4 4.8Z"
            fill="currentColor"
          />
        </svg>
      </span>
    );
  }

  // moss, portal, soul — faceted obsidian diamond with inner core
  return (
    <span className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      {pulse && !reducedMotion && (
        <span
          className="absolute inset-0 rotate-45 rounded-[2px] border border-current opacity-40 animate-ping"
          aria-hidden="true"
        />
      )}
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="relative" aria-hidden="true">
        <path
          d="M7 1.4L12.6 7L7 12.6L1.4 7L7 1.4Z"
          stroke="currentColor"
          strokeWidth="1.35"
          fill="currentColor"
          fillOpacity="0.18"
        />
        <path d="M7 4.4L9.6 7L7 9.6L4.4 7L7 4.4Z" fill="currentColor" />
      </svg>
    </span>
  );
}

export interface NebulaStatusProps {
  label: string;
  tone?: StatusTone;
  pulse?: boolean;
  surface?: 'badge' | 'inline';
  size?: 'sm' | 'md';
  beaconVariant?: 'diamond' | 'chamfer';
  className?: string;
}

export function NebulaStatus({
  label,
  tone = 'neutral',
  pulse = false,
  surface = 'badge',
  size = 'sm',
  beaconVariant = 'diamond',
  className = '',
}: NebulaStatusProps) {
  const { reducedMotion } = useNebulaMotion();
  const isBadge = surface === 'badge';

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={`${tone}-${label}-${surface}`}
        {...getStatusTransitionPreset(reducedMotion)}
        className={`inline-flex items-center gap-1.5 font-mono font-semibold whitespace-nowrap shrink-0 ${
          size === 'md' ? 'text-xs' : 'text-[11px]'
        } ${
          isBadge ? `rounded-[7px] px-2 py-0.5 ${TONE_SURFACE[tone]}` : ''
        } ${TONE_TEXT[tone]} ${className}`}
      >
        <StatusBeacon
          tone={tone}
          pulse={pulse}
          reducedMotion={reducedMotion}
          size={size === 'md' ? 13 : 12}
          beaconVariant={beaconVariant}
        />
        <span>{label}</span>
      </motion.span>
    </AnimatePresence>
  );
}

export const StatusPill = NebulaStatus;
