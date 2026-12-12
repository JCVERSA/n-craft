/*
 * From Uiverse.io by dexter-st
 * https://uiverse.io/dexter-st/silent-earwig-80
 * MIT License — Copyright (c) dexter-st
 */

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import './AnimatedCopyButton.css';

interface AnimatedCopyButtonProps {
  value: string;
  label?: string;
  copiedLabel?: string;
  failedLabel?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  onCopied?: (value: string) => void;
  onError?: (reason: string) => void;
}

export function AnimatedCopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied!',
  failedLabel = 'Copy failed',
  ariaLabel,
  disabled = false,
  className = '',
  onCopied,
  onError,
}: AnimatedCopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const scheduleReset = () => {
    if (typeof window === 'undefined') return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
    }, 1800);
  };

  const handleCopy = async () => {
    if (disabled || !value) return;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(value);
      setStatus('copied');
      onCopied?.(value);
      scheduleReset();
    } catch (err) {
      setStatus('error');
      const reason = err instanceof Error ? err.message : 'Clipboard permission denied';
      onError?.(reason);
      scheduleReset();
    }
  };

  const visibleLabel =
    status === 'copied' ? copiedLabel : status === 'error' ? failedLabel : label;

  return (
    <button
      type="button"
      disabled={disabled || !value}
      aria-label={ariaLabel ?? `${label}: ${value}`}
      data-copy-state={status}
      onClick={() => {
        void handleCopy();
      }}
      className={`uiv-copy-btn ${className}`.trim()}
    >
      <span className="uiv-copy-btn__drawer uiv-copy-btn__drawer--top" aria-hidden="true" />
      <span className="uiv-copy-btn__drawer uiv-copy-btn__drawer--bottom" aria-hidden="true" />

      <span className="uiv-copy-btn__bracket uiv-copy-btn__bracket--tl" aria-hidden="true" />
      <span className="uiv-copy-btn__bracket uiv-copy-btn__bracket--tr" aria-hidden="true" />
      <span className="uiv-copy-btn__bracket uiv-copy-btn__bracket--bl" aria-hidden="true" />
      <span className="uiv-copy-btn__bracket uiv-copy-btn__bracket--br" aria-hidden="true" />

      <span className="uiv-copy-btn__content">
        {status === 'copied' ? (
          <Check size={13} aria-hidden="true" />
        ) : status === 'error' ? (
          <AlertTriangle size={13} aria-hidden="true" />
        ) : (
          <Copy size={13} aria-hidden="true" />
        )}
        <span aria-live="polite">{visibleLabel}</span>
      </span>
    </button>
  );
}
