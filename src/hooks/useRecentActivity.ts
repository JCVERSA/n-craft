import { useEffect, useState } from 'react';
import { apiRequest, isInterruptedRequest } from '../api/client.ts';
import { parseAuditList } from '../api/contracts.ts';
import type { AuditEvent } from '../types/backend.ts';

export type RecentActivity =
  | { state: 'restricted' | 'loading' | 'error'; events: [] }
  | { state: 'ready'; events: AuditEvent[] };

/** Read the existing admin audit service; never poll it for lower roles. */
export function useRecentActivity(canAdmin: boolean): RecentActivity {
  const [activity, setActivity] = useState<RecentActivity>({ state: canAdmin ? 'loading' : 'restricted', events: [] });
  useEffect(() => {
    if (!canAdmin) {
      setActivity({ state: 'restricted', events: [] });
      return undefined;
    }
    let cancelled = false;
    let pending = false;
    let controller: AbortController | null = null;
    let timer: number | undefined;
    setActivity({ state: 'loading', events: [] });
    const refresh = async () => {
      if (cancelled || pending || document.visibilityState !== 'visible') return;
      pending = true;
      const requestController = new AbortController();
      controller = requestController;
      try {
        const result = await apiRequest('/api/server/audit?limit=20', { signal: requestController.signal, parse: parseAuditList });
        if (!cancelled) setActivity({ state: 'ready', events: result.events });
      } catch (error) {
        if (!cancelled && !isInterruptedRequest(error)) setActivity({ state: 'error', events: [] });
      } finally {
        pending = false;
        if (controller === requestController) controller = null;
      }
    };
    const start = () => {
      if (timer !== undefined || document.visibilityState !== 'visible') return;
      void refresh();
      timer = window.setInterval(() => { void refresh(); }, 30_000);
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') start();
      else if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    };
    start();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [canAdmin]);
  // A demotion is rendered restricted immediately, even before effect cleanup.
  return canAdmin ? activity : { state: 'restricted', events: [] };
}
