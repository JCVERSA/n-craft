/*
 * From Uiverse.io by kamehame-ha (kameHame HA)
 * https://uiverse.io/kamehame-ha/chilly-snake-91
 * MIT License — Copyright (c) 2024 kameHame HA (kamehame-ha)
 */

import { ArrowRight, Globe, Server, Stethoscope } from 'lucide-react';
import type { PanelSimulation } from '../../state/usePanelSimulation.ts';
import './InteractiveThreeCards.css';

export function InteractiveThreeCards({ sim }: { sim: PanelSimulation }) {
  const activePacks = sim.packs.filter((p) => p.active).length;
  const attentionChecks = sim.diagnostics.filter((d) => d.status !== 'ok').length;
  const activeWorld = sim.activeWorld;

  const cards = [
    {
      id: 'runtime',
      toneClass: 'uiv-cards__card--portal',
      icon: <Server size={15} className="text-[#A78BFA]" aria-hidden="true" />,
      kicker: 'Bedrock Engine',
      title: `BDS ${sim.activeConfig.version}`,
      detail: `Protocol ${sim.chatbotSnapshot.protocolVersion} · ${sim.serverStatus === 'running' ? 'Online (Sim)' : sim.serverStatus}`,
      actionText: 'Configure Deploy',
      onClick: () => sim.setActiveTab('deploy'),
    },
    {
      id: 'world',
      toneClass: 'uiv-cards__card--moss',
      icon: <Globe size={15} className="text-[#9BE6B0]" aria-hidden="true" />,
      kicker: 'World & Add-ons',
      title: activeWorld?.name ?? sim.activeConfig.levelName,
      detail: `${activePacks} active pack(s) · ${activeWorld?.backupCount ?? 0} backup(s)`,
      actionText: 'Open Worlds',
      onClick: () => sim.setActiveTab('worlds'),
    },
    {
      id: 'health',
      toneClass: 'uiv-cards__card--soul',
      icon: <Stethoscope size={15} className="text-[#69E5EA]" aria-hidden="true" />,
      kicker: 'Relay & Health',
      title: `${sim.tunnel.provider} (${sim.lastProbe?.latencyMs ? `${sim.lastProbe.latencyMs} ms` : sim.tunnel.status})`,
      detail:
        attentionChecks === 0
          ? 'All simulated checks passing'
          : `${attentionChecks} check(s) awaiting attention`,
      actionText: 'Inspect Diagnostics',
      onClick: () => sim.setActiveTab('diagnostics'),
    },
  ];

  return (
    <section aria-label="Posture spotlight cards" className="uiv-cards">
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          onClick={card.onClick}
          className={`uiv-cards__card ${card.toneClass}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#B8AED0]">
              {card.icon}
              {card.kicker}
            </span>
            <ArrowRight size={13} className="text-[#8D83A6]" aria-hidden="true" />
          </div>
          <div>
            <div className="text-base font-bold tracking-tight text-[#F3EEFC] truncate">
              {card.title}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[#B8AED0] truncate">
              {card.detail}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-[#A78BFA]">{card.actionText}</div>
        </button>
      ))}
    </section>
  );
}
