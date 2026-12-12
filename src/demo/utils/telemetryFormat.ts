import type { DiagnosticStatus, ServerLifecycle } from '../types/panel.ts';

export type SignatureStatusTone = 'moss' | 'magma' | 'danger' | 'portal' | 'soul' | 'neutral';

export interface StatusPresentation {
  label: string;
  shortLabel: string;
  tone: SignatureStatusTone;
  pulse: boolean;
}

export function getServerStatusPresentation(status: ServerLifecycle): StatusPresentation {
  switch (status) {
    case 'running':
      return { label: 'Online (Simulated)', shortLabel: 'Online', tone: 'moss', pulse: true };
    case 'starting':
      return { label: 'Starting…', shortLabel: 'Starting', tone: 'magma', pulse: true };
    case 'stopping':
      return { label: 'Stopping…', shortLabel: 'Stopping', tone: 'magma', pulse: true };
    case 'failed':
      return { label: 'Fault', shortLabel: 'Fault', tone: 'danger', pulse: false };
    case 'stopped':
    default:
      return { label: 'Stopped', shortLabel: 'Stopped', tone: 'neutral', pulse: false };
  }
}

export function getDiagnosticStatusPresentation(status: DiagnosticStatus): {
  label: string;
  tone: SignatureStatusTone;
} {
  if (status === 'failed') return { label: 'Failed', tone: 'danger' };
  if (status === 'warning') return { label: 'Degraded · Warning', tone: 'magma' };
  return { label: 'Healthy', tone: 'moss' };
}

export function clampPercentage(value: number | null, max = 100): number {
  if (value === null || !Number.isFinite(value) || max <= 0) return 0;
  return Math.max(0, Math.min(100, (value / max) * 100));
}

export function isThresholdExceeded(
  value: number | null,
  threshold: number,
  mode: 'above' | 'below' = 'above',
): boolean {
  if (value === null || !Number.isFinite(value)) return false;
  return mode === 'above' ? value >= threshold : value < threshold;
}
