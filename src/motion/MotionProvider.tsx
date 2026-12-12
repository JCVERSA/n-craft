import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { MOTION_TRANSITION } from './motionTokens.ts';
import { useReducedMotion } from './useReducedMotion.ts';

interface NebulaMotionContextValue {
  reducedMotion: boolean;
  isTouch: boolean;
}

const NebulaMotionContext = createContext<NebulaMotionContextValue>({
  reducedMotion: false,
  isTouch: false,
});

export function useNebulaMotion(): NebulaMotionContextValue {
  return useContext(NebulaMotionContext);
}

export function MotionProvider({ children }: { children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const [isTouch, setIsTouch] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(hover: none), (pointer: coarse)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(hover: none), (pointer: coarse)');
    const update = () => setIsTouch(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const value = useMemo<NebulaMotionContextValue>(
    () => ({ reducedMotion, isTouch }),
    [isTouch, reducedMotion],
  );

  return (
    <MotionConfig
      reducedMotion="user"
      transition={reducedMotion ? MOTION_TRANSITION.reduced : MOTION_TRANSITION.standard}
    >
      <NebulaMotionContext.Provider value={value}>
        {children}
      </NebulaMotionContext.Provider>
    </MotionConfig>
  );
}
