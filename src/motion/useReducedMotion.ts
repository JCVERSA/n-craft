import { useReducedMotion as useMotionReducedMotion } from 'motion/react';

/**
 * Centralized reduced-motion hook wrapping Motion's media-query observer
 * with safe SSR/Node test fallback.
 */
export function useReducedMotion(): boolean {
  const prefersReduced = useMotionReducedMotion();
  return Boolean(prefersReduced);
}
