/*
 * From Uiverse.io by morgan_9597 (Typovrak)
 * https://uiverse.io/morgan_9597/slimy-grasshopper-33
 * MIT License — Copyright (c) 2024 Typovrak (morgan_9597)
 */

import { FileCode2 } from 'lucide-react';
import './AnimatedDemoButton.css';

interface AnimatedDemoButtonProps {
  label?: string;
  badge?: string | number;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
}

export function AnimatedDemoButton({
  label = 'Preview server.properties',
  badge,
  ariaLabel,
  disabled = false,
  className = '',
  onClick,
}: AnimatedDemoButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? label}
      onClick={onClick}
      className={`uiv-demo-btn ${className}`.trim()}
    >
      <span className="uiv-demo-btn__icon-wrap" aria-hidden="true">
        <FileCode2 size={15} />
      </span>
      <span className="uiv-demo-btn__label">{label}</span>
      {badge !== undefined && (
        <span className="uiv-demo-btn__badge">
          <span className="uiv-demo-btn__ping" aria-hidden="true" />
          <span>{badge}</span>
        </span>
      )}
    </button>
  );
}
