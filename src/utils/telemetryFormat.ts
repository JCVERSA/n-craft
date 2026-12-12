import type { ServerLifecycle } from '../types/backend.ts';

// Presentation-only adaptation of ncrafto's status/telemetry formatting.
export type SignatureStatusTone = 'moss' | 'magma' | 'danger' | 'portal' | 'soul' | 'neutral';

export function getServerStatusPresentation(status: ServerLifecycle | undefined): {
  label: string; shortLabel: string; tone: SignatureStatusTone; pulse: boolean;
} {
  switch (status) {
    case 'running': return { label: 'En ligne', shortLabel: 'En ligne', tone: 'moss', pulse: true };
    case 'starting': return { label: 'Démarrage…', shortLabel: 'Démarrage', tone: 'magma', pulse: true };
    case 'stopping': return { label: 'Arrêt en cours…', shortLabel: 'Arrêt', tone: 'magma', pulse: true };
    case 'failed': return { label: 'Échec', shortLabel: 'Échec', tone: 'danger', pulse: false };
    case 'stopped': return { label: 'Arrêté', shortLabel: 'Arrêté', tone: 'neutral', pulse: false };
    default: return { label: 'Indisponible', shortLabel: 'Indisponible', tone: 'neutral', pulse: false };
  }
}

export function clampPercentage(value: number | null, max = 100): number {
  if (value === null || !Number.isFinite(value) || max <= 0) return 0;
  return Math.max(0, Math.min(100, (value / max) * 100));
}
