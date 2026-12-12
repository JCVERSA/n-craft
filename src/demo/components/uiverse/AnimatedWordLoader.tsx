/*
 * From Uiverse.io by kennyotsu (kotsu)
 * https://uiverse.io/kennyotsu/fresh-lizard-20
 * MIT License — Copyright (c) 2024 kotsu (kennyotsu)
 */

import { useNebulaMotion } from '../../motion/MotionProvider.tsx';
import './AnimatedWordLoader.css';

interface AnimatedWordLoaderProps {
  prefix?: string;
  words?: string[];
  activeWord?: string;
  className?: string;
}

const DEFAULT_WORDS = ['preflight', 'archive', 'staging', 'world', 'preflight'];

export function AnimatedWordLoader({
  prefix = 'loading',
  words = DEFAULT_WORDS,
  activeWord,
  className = '',
}: AnimatedWordLoaderProps) {
  const { reducedMotion } = useNebulaMotion();
  const displayWords = words.length >= 5 ? words.slice(0, 5) : DEFAULT_WORDS;
  const staticWord = activeWord ?? displayWords[0] ?? 'running';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`uiv-wordload ${className}`.trim()}
    >
      <span className="uiv-wordload__prefix">{prefix}</span>
      {reducedMotion ? (
        <span className="uiv-wordload__word uiv-wordload__word--soul">
          {staticWord}
        </span>
      ) : (
        <div className="uiv-wordload__window" aria-hidden="true">
          <div className="uiv-wordload__track">
            {displayWords.map((word, index) => (
              <span
                key={`${word}-${index}`}
                className={`uiv-wordload__word ${
                  index % 3 === 1
                    ? 'uiv-wordload__word--soul'
                    : index % 3 === 2
                      ? 'uiv-wordload__word--moss'
                      : ''
                }`.trim()}
              >
                {word}
              </span>
            ))}
          </div>
        </div>
      )}
      <span className="sr-only">{`${prefix} ${staticWord}`}</span>
    </div>
  );
}
