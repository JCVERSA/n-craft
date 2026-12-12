import { useEffect, useState } from 'react';
import type { MonitoringSnapshot } from '../monitoring.ts';
import type { DeployConfiguration, ManagedWorld, PersistentPanelState, SystemPreflight } from '../types/backend.ts';
import { clampPercentage } from '../utils/telemetryFormat.ts';
import { formatBytes } from '../views/panel/panelHelpers.ts';
import { TelemetryMetricCell } from './TelemetryMetricCell.tsx';

/** Only show a current process sample as live if the backend timestamp is recent. */
export function currentBedrockMetrics(server: PersistentPanelState['server'] | undefined, now: number): {
  cpuPercent: number | null; memoryBytes: number | null;
} {
  const time = server?.metricsUpdatedAt ? Date.parse(server.metricsUpdatedAt) : Number.NaN;
  if (server?.status !== 'running' || !Number.isFinite(time) || now - time > 25_000 || time - now > 30_000) {
    return { cpuPercent: null, memoryBytes: null };
  }
  return { cpuPercent: server.cpuPercent, memoryBytes: server.memoryBytes };
}

export function OverviewTelemetry({ server, config, worlds, worldsReady, monitoring, system }: {
  server: PersistentPanelState['server'] | undefined;
  config: DeployConfiguration | null | undefined;
  worlds: ManagedWorld[];
  worldsReady: boolean;
  monitoring: MonitoringSnapshot | undefined;
  system: SystemPreflight | undefined;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.visibilityState !== 'visible') return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 5_000);
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') start();
      else if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    };
    start();
    document.addEventListener('visibilitychange', visibility);
    return () => { if (timer !== undefined) window.clearInterval(timer); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  const { cpuPercent, memoryBytes } = currentBedrockMetrics(server, now);
  const players = server?.status === 'running' || server?.status === 'stopped' ? server.playersOnline : null;
  const memoryLimit = system?.memoryLimitBytes && system.memoryLimitBytes > 0 ? system.memoryLimitBytes : null;
  const worldBytes = worldsReady && worlds.every((world) => world.sizeBytes !== null)
    ? worlds.reduce((sum, world) => sum + (world.sizeBytes ?? 0), 0) : null;
  return (
    <section aria-label="Statistiques du serveur" className="border-b border-white/[0.06] pb-6">
      <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 xl:grid-cols-5">
        <TelemetryMetricCell label="Joueurs observés" value={players ?? '—'} unit={config ? `/ ${config.maxPlayers}` : undefined} accent="neutral"
          meterPercent={players !== null && config?.maxPlayers ? clampPercentage(players, config.maxPlayers) : undefined}
          meta={server?.status === 'running' ? 'Connexions détectées dans les journaux' : server?.status === 'stopped' ? 'Serveur arrêté' : 'État indisponible ou en transition'} />
        <TelemetryMetricCell label="Utilisation CPU" value={cpuPercent === null ? '—' : cpuPercent.toFixed(1)} unit={cpuPercent === null ? undefined : '%'} accent="magma"
          meterPercent={cpuPercent === null ? undefined : clampPercentage(cpuPercent)}
          thresholdPercent={cpuPercent !== null ? monitoring?.settings.highCpuPercent : undefined}
          targetLabel={monitoring ? `Alerte ${monitoring.settings.highCpuPercent} %` : undefined}
          meta={cpuPercent === null ? 'Mesure actuelle indisponible' : 'Processus Bedrock · mesure récente'} />
        <TelemetryMetricCell label="Mémoire Bedrock" value={memoryBytes === null ? '—' : formatBytes(memoryBytes)} accent="portal"
          meterPercent={memoryBytes !== null && memoryLimit ? clampPercentage(memoryBytes, memoryLimit) : undefined}
          meta={memoryLimit ? `Limite système détectée : ${formatBytes(memoryLimit)}` : 'Limite système non détectée'} />
        <TelemetryMetricCell label="Débit réseau" value="—" accent="soul" meta="Non mesuré · test UDP dans Opérations" />
        <TelemetryMetricCell label="Stockage des mondes" value={worldBytes === null ? '—' : formatBytes(worldBytes)} accent="neutral"
          meta={worldsReady ? system?.serverDiskFreeBytes === null || system?.serverDiskFreeBytes === undefined ? 'Espace libre indisponible' : `${formatBytes(system.serverDiskFreeBytes)} libres sur serveur` : 'Liste des mondes indisponible'}
          className="col-span-2 sm:col-span-1" />
      </div>
    </section>
  );
}
