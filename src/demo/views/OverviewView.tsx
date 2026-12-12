import { memo, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon,
  CommandLineIcon,
  Globe02Icon,
  Rocket01Icon,
  Settings02Icon,
  Stethoscope02Icon,
} from '@hugeicons/core-free-icons';
import {
  Archive,
  Globe,
  Power,
  Rocket,
  Shield,
  Wifi,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PanelSimulation } from '../state/usePanelSimulation.ts';
import { formatBytes, formatTimestamp } from '../state/panelSimulationCore.ts';
import type { ActivityCategory } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import {
  getInteractiveButtonProps,
  getListItemPreset,
} from '../motion/motionPresets.ts';
import { BedrockMetricsChart } from '../components/BedrockMetricsChart.tsx';
import { ConnectedExpandable } from '../components/ConnectedExpandable.tsx';
import { NebulaEmptyState } from '../components/NebulaEmptyState.tsx';
import { ServerIdentityDeck } from '../components/ServerIdentityDeck.tsx';
import { TelemetryMetricCell } from '../components/TelemetryMetricCell.tsx';
import { ExpandableUtilityMenu } from '../components/uiverse/ExpandableUtilityMenu.tsx';
import { InteractiveCalendarCard } from '../components/uiverse/InteractiveCalendarCard.tsx';
import { InteractiveThreeCards } from '../components/uiverse/InteractiveThreeCards.tsx';
import { clampPercentage } from '../utils/telemetryFormat.ts';

function activityIcon(category: ActivityCategory) {
  switch (category) {
    case 'snapshots':
      return <Archive size={14} className="text-[#69E5EA]" />;
    case 'network':
      return <Wifi size={14} className="text-[#69E5EA]" />;
    case 'worlds':
      return <Globe size={14} className="text-[#9BE6B0]" />;
    case 'deploy':
      return <Rocket size={14} className="text-[#FFB875]" />;
    case 'security':
      return <Shield size={14} className="text-[#A78BFA]" />;
    case 'lifecycle':
    default:
      return <Power size={14} className="text-[#9BE6B0]" />;
  }
}

export const OverviewView = memo(function OverviewView({ sim }: { sim: PanelSimulation }) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const [expandedActivityId, setExpandedActivityId] = useState<string | null>(null);

  const onlinePlayers = sim.players.filter((p) => p.online).length;
  const totalWorldStorage = sim.worlds.reduce((sum, w) => sum + w.sizeBytes, 0);
  const maxMemoryGiB = 8;
  const memoryRatio = sim.currentMemoryBytes !== null
    ? clampPercentage(sim.currentMemoryBytes, maxMemoryGiB * 1024 ** 3)
    : 0;
  const cpuRatio = sim.currentCpuPercent !== null ? clampPercentage(sim.currentCpuPercent, 100) : 0;
  const memThresholdRatio = clampPercentage(sim.monitoringSettings.highMemoryGiB, maxMemoryGiB);

  return (
    <div className="grid gap-8">
      {/* 1. Signature Server Identity Deck */}
      <ServerIdentityDeck sim={sim} />

      {/* 2. Signature Telemetry Strip */}
      <section aria-label="Simulated resource statistics" className="border-b border-white/[0.06] pb-6">
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 xl:grid-cols-5">
          <TelemetryMetricCell
            label="Players Online"
            value={sim.serverStatus === 'running' ? onlinePlayers : 0}
            unit={`/ ${sim.activeConfig.maxPlayers}`}
            accent="neutral"
            meterPercent={
              sim.serverStatus === 'running'
                ? clampPercentage(onlinePlayers, sim.activeConfig.maxPlayers)
                : 0
            }
            meta={sim.chatbotSnapshot.occupiesPlayerSlot ? '+1 AI slot active' : 'No bot slot reserved'}
          />

          <TelemetryMetricCell
            label="CPU Utilization"
            targetLabel={`< ${sim.monitoringSettings.highCpuPercent}%`}
            value={sim.currentCpuPercent !== null ? sim.currentCpuPercent.toFixed(1) : '—'}
            unit={sim.currentCpuPercent !== null ? '%' : undefined}
            accent="magma"
            meterPercent={cpuRatio}
            thresholdPercent={sim.monitoringSettings.highCpuPercent}
            meta={sim.serverStatus === 'running' ? 'Simulated BDS thread load' : 'Process idle'}
          />

          <TelemetryMetricCell
            label="Memory Usage"
            targetLabel={`< ${sim.monitoringSettings.highMemoryGiB} GiB`}
            value={sim.currentMemoryBytes !== null ? formatBytes(sim.currentMemoryBytes) : 'Idle'}
            accent="portal"
            meterPercent={memoryRatio}
            thresholdPercent={memThresholdRatio}
            meta={`Allocated cap ${maxMemoryGiB} GiB`}
          />

          <TelemetryMetricCell
            label="Network Activity"
            targetLabel="UDP 19132"
            value={sim.serverStatus === 'running' ? sim.networkMbps.outMbps.toFixed(1) : '0.0'}
            unit="Mbps"
            accent="soul"
            meta={`In ${sim.serverStatus === 'running' ? sim.networkMbps.inMbps.toFixed(1) : '0.0'} Mbps · ${sim.tunnel.provider}`}
          />

          <TelemetryMetricCell
            label="World Storage"
            targetLabel={`${sim.worlds.length} worlds`}
            value={formatBytes(totalWorldStorage)}
            accent="neutral"
            meta={`${sim.diskFreeGiB.toFixed(1)} GiB free`}
            className="col-span-2 sm:col-span-1"
          />
        </div>
      </section>

      {/* 2b. Interactive Three-Card Posture Spotlight */}
      <InteractiveThreeCards sim={sim} />

      {/* 3. Telemetry Chart + Server Info & Active World */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 items-stretch">
        <div className="xl:col-span-2">
          <BedrockMetricsChart
            samples={sim.metricHistory}
            serverStatus={sim.serverStatus}
            showSeconds={sim.preferences.showMetricSeconds}
          />
        </div>

        <section className="flex flex-col justify-between rounded-2xl bg-[#15111F] overflow-hidden">
          <div className="p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.06]">
              <div>
                <h2 className="nc-section-title">Server Information</h2>
                <p className="mt-0.5 nc-meta">Active world &amp; runtime profile</p>
              </div>
              <button
                type="button"
                onClick={() => sim.setActiveTab('worlds')}
                className="text-xs font-semibold text-[#A78BFA] hover:text-[#F3EEFC] transition-colors whitespace-nowrap"
              >
                Worlds &rarr;
              </button>
            </div>

            <dl className="mt-1 divide-y divide-white/[0.04] text-xs">
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">Active World</dt>
                <dd className="font-semibold text-[#F3EEFC] truncate">
                  {sim.activeWorld?.name ?? sim.activeConfig.levelName}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">Folder Path</dt>
                <dd className="font-mono text-[#B8AED0] truncate">worlds/{sim.activeConfig.levelName}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">Mode &amp; Difficulty</dt>
                <dd className="font-mono capitalize text-[#F3EEFC]">
                  {sim.activeConfig.gamemode} · {sim.activeConfig.difficulty}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">View / Sim Distance</dt>
                <dd className="font-mono tabular-nums text-[#F3EEFC]">
                  {sim.activeConfig.viewDistance} / {sim.activeConfig.advanced.simulationDistance} chunks
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">World Seed</dt>
                <dd className="font-mono text-[#F3EEFC] truncate">
                  {sim.capabilities.isViewer ? 'Redacted (viewer)' : sim.activeConfig.seed || 'Random'}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">Allow Cheats</dt>
                <dd className="font-mono text-[#F3EEFC]">{sim.activeConfig.allowCheats ? 'Enabled' : 'Disabled'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">Operator XUIDs</dt>
                <dd className="font-mono tabular-nums text-[#F3EEFC]">
                  {sim.capabilities.isViewer ? 'Redacted (viewer)' : `${sim.activeConfig.adminXuids.length} configured`}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="text-[#8D83A6]">UDP Ports (v4 / v6)</dt>
                <dd className="font-mono tabular-nums text-[#69E5EA]">19132 / 19133</dd>
              </div>
            </dl>
          </div>

          <button
            type="button"
            onClick={() => sim.setActiveTab('deploy')}
            className="flex w-full items-center justify-between gap-2 border-t border-white/[0.045] bg-[#1C1728]/80 px-5 py-3.5 text-xs font-semibold text-[#F3EEFC] hover:bg-[#241A35] transition-colors"
          >
            <span>Edit Configuration in Deploy</span>
            <HugeiconsIcon icon={ArrowRight01Icon} size={15} className="text-[#A78BFA]" />
          </button>
        </section>
      </div>

      {/* 4. Open Recent Activity + Quick Access */}
      <div className="border-t border-white/[0.06] pt-6 grid grid-cols-1 gap-8 lg:grid-cols-2 items-start">
        <section>
          <div className="flex items-center justify-between gap-3 pb-3">
            <div>
              <h2 className="nc-section-title">Recent Activity</h2>
              <p className="mt-0.5 nc-meta">Five latest simulated events</p>
            </div>
            <button
              type="button"
              onClick={() => sim.setActiveTab('operations')}
              className="text-xs font-semibold text-[#A78BFA] hover:text-[#F3EEFC] transition-colors whitespace-nowrap"
            >
              Full timeline &rarr;
            </button>
          </div>

          {sim.activityEvents.length === 0 ? (
            <NebulaEmptyState
              compact
              motif="checks"
              title="No activity recorded yet"
              description="Server starts, deployments, snapshots, and console commands will appear here."
            />
          ) : (
            <ul className="mt-1 grid gap-2">
              <AnimatePresence initial={false}>
                {sim.activityEvents.slice(0, 5).map((event) => {
                  const expanded = expandedActivityId === event.id;
                  const detailEntries = Object.entries(event.details);
                  return (
                    <motion.li
                      key={event.id}
                      {...getListItemPreset(reducedMotion)}
                    >
                      <ConnectedExpandable
                        tone="canvas"
                        expanded={expanded}
                        onToggle={(next) => setExpandedActivityId(next ? event.id : null)}
                        headerClassName="!px-3.5 !py-2.5"
                        bodyClassName="!px-4 !py-3 text-xs"
                        header={
                          <div className="flex items-start gap-3 min-w-0">
                            <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#120E1B] ring-1 ring-white/[0.05]">
                              {activityIcon(event.category)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-[#F3EEFC] truncate">{event.action}</p>
                              <p className="mt-0.5 text-xs text-[#B8AED0] line-clamp-1">{event.summary}</p>
                            </div>
                          </div>
                        }
                        headerMeta={
                          <div className="text-right">
                            <span className="block font-mono text-[11px] tabular-nums text-[#8D83A6]">
                              {formatTimestamp(event.timestamp)}
                            </span>
                            <span className="font-mono text-[11px] text-[#A78BFA]">{event.actor}</span>
                          </div>
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8D83A6]">
                          <span className="font-mono capitalize text-[#69E5EA]">{event.category}</span>
                          <span>Role: {event.role}</span>
                        </div>
                        {detailEntries.length > 0 && (
                          <dl className="mt-2 grid grid-cols-2 gap-2 border-t border-white/[0.05] pt-2">
                            {detailEntries.map(([key, val]) => (
                              <div key={key}>
                                <dt className="font-mono text-[10px] text-[#8D83A6]">{key}</dt>
                                <dd className="font-mono text-[11px] text-[#F3EEFC] truncate">{String(val)}</dd>
                              </div>
                            ))}
                          </dl>
                        )}
                      </ConnectedExpandable>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          )}
        </section>

        <section>
          <div className="pb-3">
            <h2 className="nc-section-title">Quick Access</h2>
            <p className="mt-0.5 nc-meta">Jump directly to any control workspace</p>
          </div>

          <div className="mt-1 grid gap-1">
            {[
              {
                tab: 'deploy' as const,
                icon: Rocket01Icon,
                title: 'Deploy',
                meta: `BDS ${sim.activeConfig.version} · ${sim.activeConfig.gamemode}`,
                accent: 'text-[#FFB875]',
              },
              {
                tab: 'worlds' as const,
                icon: Globe02Icon,
                title: 'Worlds',
                meta: `${sim.worlds.length} worlds · ${sim.packs.filter((p) => p.active).length} active packs`,
                accent: 'text-[#9BE6B0]',
              },
              {
                tab: 'diagnostics' as const,
                icon: Stethoscope02Icon,
                title: 'Diagnostics',
                meta: `${sim.diagnostics.filter((d) => d.status !== 'ok').length} attention check(s)`,
                accent: 'text-[#69E5EA]',
              },
              {
                tab: 'operations' as const,
                icon: Settings02Icon,
                title: 'Operations',
                meta: `${sim.snapshots.length} snapshots · ${sim.monitoringAlerts.length} alerts`,
                accent: 'text-[#A78BFA]',
              },
              {
                tab: 'console' as const,
                icon: CommandLineIcon,
                title: 'Console',
                meta: `${sim.consoleLogs.length} lines in terminal buffer`,
                accent: 'text-[#69E5EA]',
              },
            ].map((item) => (
              <motion.button
                key={item.tab}
                type="button"
                {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
                onClick={() => sim.setActiveTab(item.tab)}
                className="group flex w-full items-center gap-3.5 rounded-xl px-2.5 py-2.5 text-left hover:bg-[#15111F] transition-colors"
              >
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#15111F] ring-1 ring-white/[0.05] ${item.accent}`}>
                  <HugeiconsIcon icon={item.icon} size={17} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-[#F3EEFC]">{item.title}</div>
                  <div className="truncate font-mono text-[11px] text-[#8D83A6]">{item.meta}</div>
                </div>
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  size={15}
                  className="shrink-0 text-[#8D83A6] group-hover:text-[#F3EEFC] group-hover:translate-x-0.5 transition-[color,transform] duration-150"
                />
              </motion.button>
            ))}
          </div>
        </section>
      </div>

      {/* 5. Expandable Overview Utility Menu + Interactive Schedule Calendar */}
      <div className="border-t border-white/[0.06] pt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7">
          <ExpandableUtilityMenu sim={sim} />
        </div>
        <div className="lg:col-span-5">
          <InteractiveCalendarCard sim={sim} />
        </div>
      </div>
    </div>
  );
});
