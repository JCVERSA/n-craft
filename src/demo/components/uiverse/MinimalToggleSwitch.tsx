/*
 * From Uiverse.io by iSweat-exe (iSweat)
 * https://uiverse.io/iSweat-exe/unlucky-wasp-16
 * MIT License — Copyright (c) 2024 iSweat (iSweat-exe)
 */

import './MinimalToggleSwitch.css';

interface MinimalToggleSwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (next: boolean) => void;
  className?: string;
}

export function MinimalToggleSwitch({
  id,
  checked,
  disabled = false,
  ariaLabel,
  onChange,
  className = '',
}: MinimalToggleSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`uiv-min-sw ${className}`.trim()}
    >
      <span className="uiv-min-sw__thumb" aria-hidden="true" />
    </button>
  );
}
