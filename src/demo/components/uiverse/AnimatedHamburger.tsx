/*
 * From Uiverse.io by JulanDeAlb
 * https://uiverse.io/JulanDeAlb/tall-swan-6
 * MIT License — Copyright (c) JulanDeAlb
 */

import { forwardRef } from 'react';
import './AnimatedHamburger.css';

interface AnimatedHamburgerProps {
  open: boolean;
  onToggle: () => void;
  ariaControls?: string;
  className?: string;
}

export const AnimatedHamburger = forwardRef<HTMLButtonElement, AnimatedHamburgerProps>(
  function AnimatedHamburger({ open, onToggle, ariaControls = 'nebula-mobile-drawer', className = '' }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={open}
        aria-controls={ariaControls}
        data-open={open ? 'true' : 'false'}
        onClick={onToggle}
        className={`uiv-hamburger ${className}`.trim()}
      >
        <svg
          className="uiv-hamburger__svg"
          viewBox="0 0 32 32"
          aria-hidden="true"
        >
          <path
            className="uiv-hamburger__line uiv-hamburger__line--top-bottom"
            d="M27 10 13 10C10.8 10 9 8.2 9 6 9 3.5 10.8 2 13 2 15.2 2 17 3.8 17 6L17 26C17 28.2 18.8 30 21 30 23.2 30 25 28.2 25 26 25 23.8 23.2 22 21 22L7 22"
          />
          <path className="uiv-hamburger__line" d="M7 16 27 16" />
        </svg>
      </button>
    );
  },
);
