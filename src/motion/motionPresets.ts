import type { MotionProps } from 'motion/react';
import { MOTION_TRANSITION } from './motionTokens.ts';
import {
  bottomSheetVariants,
  drawerPanelVariants,
  expandCollapseVariants,
  fadeInVariants,
  listItemVariants,
  modalBackdropVariants,
  modalPanelVariants,
  notificationItemVariants,
  popoverVariants,
  sideDrawerVariants,
  statusBadgeVariants,
  subtleScaleEntranceVariants,
  subtleVerticalEntranceVariants,
  tabContentVariants,
  viewPanelVariants,
} from './motionVariants.ts';

export function getFadePreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'transition' | 'variants'> {
  return {
    variants: fadeInVariants,
    initial: reduced ? false : 'initial',
    animate: 'animate',
    exit: 'exit',
    transition: reduced ? MOTION_TRANSITION.reduced : MOTION_TRANSITION.fast,
  };
}

export function getVerticalEntrancePreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'transition' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: subtleVerticalEntranceVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getScaleEntrancePreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'transition' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: subtleScaleEntranceVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getExpandCollapsePreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) {
    return {
      initial: false,
      animate: { opacity: 1, height: 'auto', transition: MOTION_TRANSITION.reduced },
      exit: { opacity: 0, height: 0, transition: MOTION_TRANSITION.reduced },
    };
  }
  return {
    variants: expandCollapseVariants,
    initial: 'collapsed',
    animate: 'expanded',
    exit: 'collapsed',
  };
}

export function getPopoverPreset(
  reduced: boolean,
  transformOrigin?: string,
): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants' | 'style'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: popoverVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
    ...(transformOrigin ? { style: { transformOrigin } } : {}),
  };
}

export function getModalBackdropPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: modalBackdropVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getModalPanelPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: modalPanelVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getDrawerPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: drawerPanelVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getSideDrawerPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: sideDrawerVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getBottomSheetPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: bottomSheetVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getViewTransitionPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: viewPanelVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getTabTransitionPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: tabContentVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getListItemPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: listItemVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getStatusTransitionPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: statusBadgeVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getNotificationItemPreset(reduced: boolean): Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'variants'> {
  if (reduced) return getFadePreset(true);
  return {
    variants: notificationItemVariants,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };
}

export function getInteractiveButtonProps(reduced: boolean, disabled = false, _isTouch = false): MotionProps {
  if (reduced || disabled) return {};
  return {
    whileTap: { scale: 0.985 },
    transition: MOTION_TRANSITION.instant,
  };
}

export function getInteractiveCardProps(reduced: boolean, disabled = false, _isTouch = false): MotionProps {
  if (reduced || disabled) return {};
  return {
    whileTap: { scale: 0.992 },
    transition: MOTION_TRANSITION.fast,
  };
}
