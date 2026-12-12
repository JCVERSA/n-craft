import { useEffect, useRef, useState } from 'react';

interface NebulaSliderProps {
  id?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (nextValue: number) => void;
  disabled?: boolean;
  ariaLabel: string;
  valueText?: string;
  formatReadout?: (value: number) => string;
  className?: string;
}

/**
 * GPU-composited range slider that keeps visual thumb/fill feedback immediate
 * on pointer drag via local state and CSS transform scaleX without lagging
 * behind heavy parent re-renders.
 */
export function NebulaSlider({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  disabled = false,
  ariaLabel,
  valueText,
  formatReadout,
  className = '',
}: NebulaSliderProps) {
  const [dragging, setDragging] = useState(false);
  const [draftValue, setDraftValue] = useState(value);
  const rafRef = useRef<number | null>(null);
  const pendingValueRef = useRef<number | null>(null);

  useEffect(() => {
    if (!dragging) {
      setDraftValue(value);
    }
  }, [dragging, value]);

  useEffect(() => () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
  }, []);

  const displayValue = dragging ? draftValue : value;
  const span = Math.max(0.0001, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));

  const flushChange = (nextVal: number) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingValueRef.current = null;
    onChange(nextVal);
  };

  const scheduleChange = (nextVal: number) => {
    pendingValueRef.current = nextVal;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (pendingValueRef.current !== null) {
        const val = pendingValueRef.current;
        pendingValueRef.current = null;
        onChange(val);
      }
    });
  };

  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <div
        className="nc-slider flex-1"
        data-dragging={dragging ? 'true' : 'false'}
        data-disabled={disabled ? 'true' : 'false'}
        style={{ '--slider-ratio': ratio.toFixed(4) } as React.CSSProperties}
      >
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={displayValue}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-valuetext={valueText}
          className="nc-slider__input"
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => {
            setDragging(false);
            if (pendingValueRef.current !== null) {
              flushChange(pendingValueRef.current);
            }
          }}
          onPointerCancel={() => {
            setDragging(false);
            if (pendingValueRef.current !== null) {
              flushChange(pendingValueRef.current);
            }
          }}
          onBlur={() => {
            if (dragging) {
              setDragging(false);
              if (pendingValueRef.current !== null) {
                flushChange(pendingValueRef.current);
              }
            }
          }}
          onChange={(e) => {
            const nextVal = Number(e.target.value);
            setDraftValue(nextVal);
            if (dragging) {
              scheduleChange(nextVal);
            } else {
              flushChange(nextVal);
            }
          }}
        />
        <div className="nc-slider__track" aria-hidden="true">
          <div className="nc-slider__fill" />
        </div>
        <div className="nc-slider__thumb" aria-hidden="true" />
      </div>
      {formatReadout && (
        <span className="font-mono text-xs tabular-nums text-[#F3EEFC] shrink-0">
          {formatReadout(displayValue)}
        </span>
      )}
    </div>
  );
}
