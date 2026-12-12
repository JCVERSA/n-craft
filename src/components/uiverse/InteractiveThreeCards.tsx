/*
 * From Uiverse.io by kamehame-ha (kameHame HA)
 * https://uiverse.io/kamehame-ha/chilly-snake-91
 * MIT License — Copyright (c) 2024 kameHame HA (kamehame-ha)
 * Pinned ncrafto presentation adapted to real status/monitoring snapshots.
 */
import { ArrowRight, Globe, Server, Stethoscope } from 'lucide-react';
import type { ManagedWorld, PersistentPanelState, SnapshotManagerSnapshot } from '../../types/backend.ts';
import type { MonitoringSnapshot } from '../../monitoring.ts';
import { statusLabel, type PanelTabId } from '../../views/panel/panelHelpers.ts';
import { getServerStatusPresentation } from '../../utils/telemetryFormat.ts';
import './InteractiveThreeCards.css';

export function InteractiveThreeCards({ server, version, world, snapshots, providerName, tunnelStatus, monitoring, onSelect }: {
  server: PersistentPanelState['server'] | undefined;
  version: string | null | undefined;
  world: ManagedWorld | undefined;
  snapshots: SnapshotManagerSnapshot | undefined;
  providerName: string;
  tunnelStatus: string | undefined;
  monitoring: MonitoringSnapshot | undefined;
  onSelect: (tab: PanelTabId) => void;
}) {
  const worldSnapshots = world && snapshots ? snapshots.snapshots.filter((item) => item.worldId === world.id).length : null;
  const cards = [
    { id: 'runtime', tone: 'portal', icon: <Server size={15} />, kicker: 'Moteur Bedrock', title: version ? `BDS ${version}` : 'Version indisponible',
      detail: getServerStatusPresentation(server?.status).label, action: 'Ouvrir le déploiement', tab: 'deploy' as const },
    { id: 'world', tone: 'moss', icon: <Globe size={15} />, kicker: 'Monde & sauvegardes', title: world?.name ?? 'Monde non identifié',
      detail: worldSnapshots === null ? 'Snapshots du monde indisponibles' : `${worldSnapshots} snapshot(s) enregistré(s)`, action: 'Ouvrir les mondes', tab: 'worlds' as const },
    { id: 'health', tone: 'soul', icon: <Stethoscope size={15} />, kicker: 'Relais & supervision', title: tunnelStatus ? `${providerName} · ${statusLabel(tunnelStatus)}` : 'Relais indisponible',
      detail: !monitoring ? 'Alertes indisponibles' : monitoring.alerts.length ? `${monitoring.alerts.length} alerte(s) active(s)` : 'Aucune alerte active', action: 'Ouvrir les opérations', tab: 'operations' as const },
  ];
  return <section aria-label="État de l’instance" className="uiv-cards">{cards.map((card) => (
    <button key={card.id} type="button" onClick={() => onSelect(card.tab)} className={`uiv-cards__card uiv-cards__card--${card.tone}`}>
      <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-2 text-xs font-semibold text-[#B8AED0]">{card.icon}{card.kicker}</span><ArrowRight size={13} className="uiv-cards__arrow text-[#A78BFA]" aria-hidden="true" /></div>
      <div><div className="text-base font-bold tracking-tight text-[#F3EEFC] truncate">{card.title}</div><div className="mt-1 font-mono text-[11px] text-[#B8AED0] truncate">{card.detail}</div></div>
      <div className="text-[11px] font-semibold text-[#A78BFA]">{card.action}</div>
    </button>
  ))}</section>;
}
