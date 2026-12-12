import { Activity, AlertTriangle, ArrowRight, Archive, CalendarClock } from 'lucide-react';
import type { MonitoringSnapshot } from '../../monitoring.ts';
import type { RecentActivity } from '../../hooks/useRecentActivity.ts';
import type { ScheduledRestartSnapshot, SnapshotManagerSnapshot } from '../../types/backend.ts';
import { ConnectedExpandable } from '../../components/ConnectedExpandable.tsx';
import { NebulaEmptyState } from '../../components/NebulaEmptyState.tsx';
import { InteractiveCalendarCard } from '../../components/uiverse/InteractiveCalendarCard.tsx';
import { formatBytes, type PanelTabId } from './panelHelpers.ts';

function displayDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date indisponible' : date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
}

export function OverviewQuickAccess({ monitoring, snapshots, onSelect }: {
  monitoring: MonitoringSnapshot | undefined;
  snapshots: SnapshotManagerSnapshot | undefined;
  onSelect: (tab: PanelTabId) => void;
}) {
  const recent = snapshots ? [...snapshots.snapshots].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3) : [];
  return (
    <section className="nc-surface--secondary p-5" aria-label="Alertes et snapshots récents">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
        <div><h2 className="nc-section-title">Alertes & sauvegardes</h2><p className="mt-0.5 nc-meta">Données des services de supervision</p></div>
        <button type="button" onClick={() => onSelect('operations')} className="text-xs font-semibold text-[#A78BFA]">Opérations <ArrowRight size={13} className="inline" /></button>
      </div>
      <h3 className="mt-4 flex items-center gap-2 text-xs font-semibold text-[#F3EEFC]"><AlertTriangle size={14} className="text-[#FFB875]" /> Alertes actives</h3>
      {!monitoring ? <p className="mt-2 text-xs text-[#B8AED0]">Alertes indisponibles.</p>
        : monitoring.alerts.length === 0 ? <p className="mt-2 text-xs text-[#B8AED0]">Aucune alerte active signalée.</p>
          : <ul className="mt-2 grid gap-2">{monitoring.alerts.slice(0, 3).map((alert) => <li key={alert.id} className="rounded-lg bg-[#211A20] p-2.5 text-xs"><strong className="text-[#FFB875]">{alert.title}</strong><p className="mt-1 text-[#B8AED0]">{alert.detail}</p><small className="text-[#8D83A6]">Depuis {displayDate(alert.since)}</small></li>)}</ul>}
      <h3 className="mt-5 flex items-center gap-2 text-xs font-semibold text-[#F3EEFC]"><Archive size={14} className="text-[#69E5EA]" /> Snapshots récents</h3>
      {!snapshots ? <p className="mt-2 text-xs text-[#B8AED0]">Snapshots indisponibles.</p>
        : recent.length === 0 ? <p className="mt-2 text-xs text-[#B8AED0]">Aucun snapshot enregistré.</p>
          : <ul className="mt-2 grid gap-2">{recent.map((snapshot) => <li key={snapshot.id} className="flex items-center justify-between gap-3 rounded-lg bg-[#120E1B] p-2.5 text-xs"><span className="min-w-0 truncate text-[#F3EEFC]">{snapshot.worldName}<small className="block text-[#8D83A6]">{displayDate(snapshot.createdAt)}</small></span><span className="shrink-0 font-mono text-[#69E5EA]">{formatBytes(snapshot.sizeBytes)}</span></li>)}</ul>}
    </section>
  );
}

export function OverviewActivityCalendar({ activity, snapshots, scheduler, onSelect }: {
  activity: RecentActivity;
  snapshots: SnapshotManagerSnapshot | undefined;
  scheduler: ScheduledRestartSnapshot | undefined;
  onSelect: (tab: PanelTabId) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-6 border-t border-white/[0.06] pt-6 lg:grid-cols-2">
      <section aria-label="Activité récente">
        <div className="flex items-center justify-between gap-3 pb-3"><div><h2 className="nc-section-title">Activité récente</h2><p className="mt-0.5 nc-meta">Journal réel des opérations du panneau</p></div>
          <button type="button" onClick={() => onSelect('operations')} className="text-xs font-semibold text-[#A78BFA]">Journal complet <ArrowRight size={13} className="inline" /></button></div>
        {activity.state === 'restricted' ? <NebulaEmptyState compact motif="checks" title="Activité réservée" description="Le journal d’audit est réservé aux administrateurs et au propriétaire." />
          : activity.state === 'loading' ? <p className="text-xs text-[#B8AED0]" role="status">Chargement du journal…</p>
            : activity.state === 'error' ? <p className="text-xs text-[#FFB875]" role="status">Journal d’activité indisponible. Réessaie dans Opérations.</p>
              : activity.events.length === 0 ? <NebulaEmptyState compact motif="checks" title="Aucune activité enregistrée" description="Les opérations enregistrées apparaîtront ici." />
                : <ul className="grid gap-2">{activity.events.slice(0, 5).map((event) => <li key={event.id}>
                  <ConnectedExpandable preserveState={false} header={<div className="flex min-w-0 items-center gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#120E1B]"><Activity size={14} className="text-[#A78BFA]" /></span><span className="min-w-0"><strong className="block truncate text-sm text-[#F3EEFC]">{event.action}</strong><small className="text-[#8D83A6]">{event.actor} · {event.role}</small></span></div>}
                    headerMeta={<time className="hidden text-[11px] text-[#8D83A6] sm:block" dateTime={event.timestamp}>{displayDate(event.timestamp)}</time>}>
                    <p className="text-xs text-[#B8AED0]">{event.detail || 'Aucun détail supplémentaire.'}</p>
                    <time className="mt-2 block text-[11px] text-[#8D83A6]" dateTime={event.timestamp}>{displayDate(event.timestamp)}</time>
                  </ConnectedExpandable>
                </li>)}</ul>}
      </section>
      <section aria-label="Calendrier et planification">
        <div className="flex items-center gap-2 pb-3"><CalendarClock size={16} className="text-[#A78BFA]" /><div><h2 className="nc-section-title">Calendrier des opérations</h2><p className="nc-meta">Snapshots, activité autorisée et prochain redémarrage</p></div></div>
        <InteractiveCalendarCard snapshots={snapshots} activity={activity} scheduler={scheduler} />
      </section>
    </div>
  );
}
