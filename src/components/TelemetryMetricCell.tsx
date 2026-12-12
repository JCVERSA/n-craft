import type { ReactNode } from 'react';
import { clampPercentage } from '../utils/telemetryFormat.ts';

export type MetricAccent = 'portal' | 'magma' | 'soul' | 'moss' | 'danger' | 'neutral';

const ACCENT_VALUE_CLASS: Record<MetricAccent, string> = {
  portal: 'text-[#A78BFA]',
  magma: 'text-[#FFB875]',
  soul: 'text-[#69E5EA]',
  moss: 'text-[#9BE6B0]',
  danger: 'text-[#FF8F92]',
  neutral: 'text-[#F3EEFC]',
};

const ACCENT_FILL_CLASS: Record<MetricAccent, string> = {
  portal: 'bg-[#A78BFA]',
  magma: 'bg-[#FFB875]',
  soul: 'bg-[#69E5EA]',
  moss: 'bg-[#9BE6B0]',
  danger: 'bg-[#FF8F92]',
  neutral: 'bg-[#B8AED0]',
};

const ACCENT_GLOW_CLASS: Record<MetricAccent, string> = {
  portal: 'shadow-[0_0_10px_rgba(167,139,250,0.45)]',
  magma: 'shadow-[0_0_10px_rgba(255,184,117,0.45)]',
  soul: 'shadow-[0_0_10px_rgba(105,229,234,0.45)]',
  moss: 'shadow-[0_0_10px_rgba(155,230,176,0.45)]',
  danger: 'shadow-[0_0_10px_rgba(255,143,146,0.45)]',
  neutral: '',
};

interface TelemetryMetricCellProps {
  label: string;
  value: ReactNode;
  unit?: ReactNode;
  accent?: MetricAccent;
  /** Optional 0-100 progress percentage for bounded meters */
  meterPercent?: number;
  /** Optional 0-100 position for an alert threshold tick mark on the meter */
  thresholdPercent?: number;
  /** Optional right-aligned threshold or target readout in the header row */
  targetLabel?: string;
  /** Contextual subtitle or secondary telemetry line */
  meta?: ReactNode;
  className?: string;
}

export function TelemetryMetricCell({
  label,
  value,
  unit,
  accent = 'neutral',
  meterPercent,
  thresholdPercent,
  targetLabel,
  meta,
  className = '',
}: TelemetryMetricCellProps) {
  const showMeter = meterPercent !== undefined;
  const clampedMeter = showMeter ? clampPercentage(meterPercent, 100) : 0;
  const clampedThreshold = thresholdPercent !== undefined ? clampPercentage(thresholdPercent, 100) : null;

  return (
    <div className={`min-w-0 flex flex-col justify-between ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="nc-meta truncate">{label}</span>
        {targetLabel && (
          <span className="font-mono text-[11px] tabular-nums text-[#8D83A6] shrink-0">
            {targetLabel}
          </span>
        )}
      </div>

      <p className={`mt-1.5 font-mono text-[22px] leading-tight font-bold tabular-nums ${ACCENT_VALUE_CLASS[accent]}`}>
        {value}
        {unit !== undefined && (
          <span className="ml-1 text-xs font-medium text-[#8D83A6]">{unit}</span>
        )}
      </p>

      {showMeter ? (
        <div className="mt-2.5 space-y-1.5">
          <div
            className="relative h-2 w-full overflow-hidden rounded-[4px] bg-[#15111F] ring-1 ring-white/[0.06] shadow-[inset_0_1px_2px_rgba(0,0,0,0.5)]"
            role="progressbar"
            aria-label={label}
            aria-valuenow={Math.round(clampedMeter)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full w-full origin-left rounded-[3px] transition-transform duration-300 ease-out ${ACCENT_FILL_CLASS[accent]} ${
                clampedMeter > 4 ? ACCENT_GLOW_CLASS[accent] : ''
              }`}
              style={{ transform: `scaleX(${(clampedMeter / 100).toFixed(4)})` }}
            />
            {clampedThreshold !== null && (
              <span
                className="absolute top-0 bottom-0 w-[2px] bg-[#F3EEFC]/60"
                style={{ left: `calc(${clampedThreshold}% - 1px)` }}
                aria-hidden="true"
              />
            )}
          </div>
          {meta && <div className="font-mono text-[11px] tabular-nums text-[#8D83A6] truncate">{meta}</div>}
        </div>
      ) : (
        meta && <p className="mt-2 font-mono text-[11px] tabular-nums text-[#B8AED0] truncate">{meta}</p>
      )}
    </div>
  );
}
