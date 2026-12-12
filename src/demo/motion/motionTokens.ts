export const MOTION_DURATION = {
  instant: 0.1,
  fast: 0.14,
  standard: 0.18,
  view: 0.2,
  expand: 0.22,
  medium: 0.24,
  context: 0.26,
  slow: 0.3,
} as const;

export const MOTION_DURATION_MS = {
  instant: 100,
  fast: 140,
  standard: 180,
  view: 200,
  expand: 220,
  medium: 240,
  context: 260,
  slow: 300,
} as const;

export const MOTION_EASING = {
  standard: [0.2, 0, 0, 1] as const,
  enter: [0, 0, 0.2, 1] as const,
  exit: [0.4, 0, 1, 1] as const,
  emphasized: [0.2, 0, 0, 1] as const,
} as const;

export const MOTION_TRANSITION = {
  instant: { duration: MOTION_DURATION.instant, ease: MOTION_EASING.standard },
  fast: { duration: MOTION_DURATION.fast, ease: MOTION_EASING.standard },
  standard: { duration: MOTION_DURATION.standard, ease: MOTION_EASING.standard },
  view: { duration: MOTION_DURATION.view, ease: MOTION_EASING.enter },
  expand: { duration: MOTION_DURATION.expand, ease: MOTION_EASING.standard },
  enter: { duration: MOTION_DURATION.medium, ease: MOTION_EASING.enter },
  context: { duration: MOTION_DURATION.context, ease: MOTION_EASING.standard },
  exit: { duration: MOTION_DURATION.fast, ease: MOTION_EASING.exit },
  slow: { duration: MOTION_DURATION.slow, ease: MOTION_EASING.emphasized },
  /** Reserved for deliberate spatial continuity (shared layoutId indicators, modals) */
  spatialSpring: { type: 'spring' as const, stiffness: 420, damping: 34, mass: 0.78 },
  reduced: { duration: 0.08, ease: 'linear' as const },
} as const;

export const NEBULA_LAYOUT_IDS = {
  sidebarActiveSurface: 'nebula-sidebar-active-surface',
  mobileNavActiveBar: 'nebula-mobile-nav-active-bar',
  worldSelectedIndicator: 'nebula-world-selected-indicator',
  worldInspectorTab: 'nebula-world-inspector-tab',
  deployActivePipelineStep: 'nebula-deploy-active-pipeline-step',
  commandPaletteHighlight: 'nebula-command-palette-highlight',
} as const;
