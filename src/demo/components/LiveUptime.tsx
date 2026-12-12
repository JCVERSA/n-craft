import { useCallback, useSyncExternalStore } from 'react';
import { formatDuration } from '../state/panelSimulationCore.ts';

interface LiveUptimeProps {
  uptimeSeconds: number;
  getUptimeSeconds?: () => number;
  subscribeUptime?: (listener: () => void) => () => void;
  running: boolean;
  format?: 'clock' | 'short';
}

/**
 * Isolates the 1-second server uptime tick to a single leaf text node so
 * parent views, charts, and navigation shells never re-render every second.
 */
export function LiveUptime({
  uptimeSeconds,
  getUptimeSeconds,
  subscribeUptime,
  running,
  format = 'clock',
}: LiveUptimeProps) {
  const subscribe = useCallback(
    (onStoreChange: () => void) => (subscribeUptime ? subscribeUptime(onStoreChange) : () => {}),
    [subscribeUptime],
  );
  const getSnapshot = useCallback(
    () => (getUptimeSeconds ? getUptimeSeconds() : uptimeSeconds),
    [getUptimeSeconds, uptimeSeconds],
  );
  const getServerSnapshot = useCallback(() => uptimeSeconds, [uptimeSeconds]);

  const liveSeconds = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  if (!running) {
    return <>{format === 'short' ? 'Stopped' : '00:00:00'}</>;
  }

  if (format === 'short') {
    return <>{`${Math.floor(liveSeconds / 60)}m ${liveSeconds % 60}s`}</>;
  }

  return <>{formatDuration(liveSeconds)}</>;
}
