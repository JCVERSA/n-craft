/*
 * From Uiverse.io by csozidev (Csőke Zalán)
 * https://uiverse.io/csozidev/weak-cheetah-44
 * MIT License — Copyright (c) 2024 Csőke Zalán (csozidev)
 */

import './PixelArtSwitch.css';

interface PixelArtSwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (next: boolean) => void;
  className?: string;
}

export function PixelArtSwitch({
  id,
  checked,
  disabled = false,
  ariaLabel,
  onChange,
  className = '',
}: PixelArtSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`uiv-pixel-sw ${className}`.trim()}
    >
      <span className="uiv-pixel-sw__track-hint" aria-hidden="true">
        <span>ON</span>
        <span>OFF</span>
      </span>
      <span className="uiv-pixel-sw__thumb" aria-hidden="true">
        <img
          src={checked ? '/assets/minecraft/netherrack.png' : '/assets/minecraft/grass-block.webp'}
          alt=""
          referrerPolicy="no-referrer"
          className="uiv-pixel-sw__img"
        />
      </span>
    </button>
  );
}
