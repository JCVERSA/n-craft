/*
 * From Uiverse.io by mobinkakei (Mobeen)
 * https://uiverse.io/mobinkakei/grumpy-turtle-41
 * MIT License — Copyright (c) 2024 Mobeen (mobinkakei)
 */

import './ThreeBallLoader.css';

interface ThreeBallLoaderProps {
  label?: string;
  showLabel?: boolean;
  className?: string;
}

export function ThreeBallLoader({
  label = 'Checking…',
  showLabel = true,
  className = '',
}: ThreeBallLoaderProps) {
  return (
    <span role="status" aria-live="polite" className={`uiv-balls ${className}`.trim()}>
      <span className="uiv-balls__stage" aria-hidden="true">
        <span className="uiv-balls__circle" />
        <span className="uiv-balls__circle" />
        <span className="uiv-balls__circle" />
        <span className="uiv-balls__shadow" />
        <span className="uiv-balls__shadow" />
        <span className="uiv-balls__shadow" />
      </span>
      {showLabel ? (
        <span className="uiv-balls__label">{label}</span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
