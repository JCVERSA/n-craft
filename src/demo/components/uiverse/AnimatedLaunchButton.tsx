/*
 * From Uiverse.io by JoplayXYZ
 * https://uiverse.io/JoplayXYZ/calm-robin-10
 * MIT License — Copyright (c) mahiatlinux (Maheswar Kumar), JoplayXYZ (JoplayXYZ)
 */

import { CheckCircle2, Rocket, RotateCcw } from 'lucide-react';
import './AnimatedLaunchButton.css';

export type LaunchButtonState = 'ready' | 'launching' | 'launched' | 'error';

interface AnimatedLaunchButtonProps {
  state: LaunchButtonState;
  label?: string;
  launchingLabel?: string;
  launchedLabel?: string;
  errorLabel?: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
}

export function AnimatedLaunchButton({
  state,
  label = 'Simulate Deploy & Start',
  launchingLabel = 'Launching…',
  launchedLabel = 'Launched (Re-deploy)',
  errorLabel = 'Retry Launch',
  disabled = false,
  onClick,
  className = '',
}: AnimatedLaunchButtonProps) {
  const effectiveDisabled = disabled || state === 'launching';
  const text =
    state === 'launching'
      ? launchingLabel
      : state === 'launched'
        ? launchedLabel
        : state === 'error'
          ? errorLabel
          : label;

  const chars = Array.from(text);

  return (
    <span
      className={`uiv-launch-wrap ${className}`.trim()}
      data-disabled={effectiveDisabled ? 'true' : 'false'}
      data-state={state}
    >
      <button
        type="button"
        disabled={effectiveDisabled}
        aria-busy={state === 'launching'}
        data-state={state}
        onClick={onClick}
        className="uiv-launch-btn"
      >
        <span className="uiv-launch-btn__icon" aria-hidden="true">
          {state === 'launched' ? (
            <CheckCircle2 size={16} />
          ) : state === 'error' ? (
            <RotateCcw size={15} />
          ) : (
            <Rocket size={16} />
          )}
        </span>
        <span className="uiv-launch-btn__letters">
          {chars.map((char, index) => (
            <span
              key={`${index}-${char}`}
              className="uiv-launch-btn__letter"
              style={{ ['--char-idx' as string]: index }}
            >
              {char}
            </span>
          ))}
        </span>
      </button>
    </span>
  );
}
