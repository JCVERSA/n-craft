import type { Variants } from 'motion/react';
import { MOTION_DURATION, MOTION_EASING, MOTION_TRANSITION } from './motionTokens.ts';

export const fadeInVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: MOTION_TRANSITION.fast },
  exit: { opacity: 0, transition: MOTION_TRANSITION.exit },
};

export const subtleVerticalEntranceVariants: Variants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.standard },
  exit: { opacity: 0, y: -3, transition: MOTION_TRANSITION.exit },
};

export const subtleScaleEntranceVariants: Variants = {
  initial: { opacity: 0, scale: 0.98 },
  animate: { opacity: 1, scale: 1, transition: MOTION_TRANSITION.standard },
  exit: { opacity: 0, scale: 0.985, transition: MOTION_TRANSITION.exit },
};

export const expandCollapseVariants: Variants = {
  collapsed: {
    opacity: 0,
    height: 0,
    transition: {
      height: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.exit },
      opacity: { duration: MOTION_DURATION.instant, ease: MOTION_EASING.exit },
    },
  },
  expanded: {
    opacity: 1,
    height: 'auto',
    transition: {
      height: { duration: MOTION_DURATION.expand, ease: MOTION_EASING.enter },
      opacity: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.enter },
    },
  },
};

export const popoverVariants: Variants = {
  initial: { opacity: 0, y: 4, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITION.fast },
  exit: { opacity: 0, y: 2, scale: 0.99, transition: { duration: MOTION_DURATION.instant, ease: MOTION_EASING.exit } },
};

export const modalBackdropVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: MOTION_TRANSITION.standard },
  exit: { opacity: 0, transition: MOTION_TRANSITION.fast },
};

export const modalPanelVariants: Variants = {
  initial: { opacity: 0, y: 8, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITION.enter },
  exit: { opacity: 0, y: 4, scale: 0.99, transition: MOTION_TRANSITION.exit },
};

export const drawerPanelVariants: Variants = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.enter },
  exit: { opacity: 0, y: 8, transition: MOTION_TRANSITION.exit },
};

export const sideDrawerVariants: Variants = {
  initial: { opacity: 0, x: -24 },
  animate: { opacity: 1, x: 0, transition: MOTION_TRANSITION.enter },
  exit: { opacity: 0, x: -20, transition: MOTION_TRANSITION.exit },
};

export const bottomSheetVariants: Variants = {
  initial: { opacity: 0, y: 28, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITION.enter },
  exit: { opacity: 0, y: 22, scale: 0.99, transition: MOTION_TRANSITION.exit },
};

export const viewPanelVariants: Variants = {
  initial: { opacity: 0, y: 5 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.view },
  exit: { opacity: 0, transition: { duration: MOTION_DURATION.instant, ease: MOTION_EASING.exit } },
};

export const tabContentVariants: Variants = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.fast },
  exit: { opacity: 0, transition: MOTION_TRANSITION.exit },
};

export const listItemVariants: Variants = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.fast },
  exit: { opacity: 0, transition: MOTION_TRANSITION.exit },
};

export const statusBadgeVariants: Variants = {
  initial: { opacity: 0, y: -2 },
  animate: { opacity: 1, y: 0, transition: MOTION_TRANSITION.fast },
  exit: { opacity: 0, y: 2, transition: MOTION_TRANSITION.instant },
};

export const notificationItemVariants: Variants = {
  initial: { opacity: 0, y: -6, height: 0 },
  animate: {
    opacity: 1,
    x: 0,
    y: 0,
    scale: 1,
    height: 'auto',
    transition: {
      height: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.enter },
      opacity: { duration: MOTION_DURATION.fast, delay: 0.03, ease: MOTION_EASING.enter },
      y: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.enter },
    },
  },
  exit: {
    opacity: 0,
    x: 24,
    scale: 0.96,
    height: 0,
    transition: {
      opacity: { duration: MOTION_DURATION.fast, ease: MOTION_EASING.exit },
      x: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.exit },
      scale: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.exit },
      height: { duration: MOTION_DURATION.standard, delay: 0.05, ease: MOTION_EASING.standard },
    },
  },
};
