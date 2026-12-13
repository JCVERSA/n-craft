import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import type { RecentActivity } from '../src/hooks/useRecentActivity.ts';
import type { DeployConfiguration, PersistentPanelState, SnapshotManagerSnapshot } from '../src/types/backend.ts';
import type { MonitoringSnapshot } from '../src/monitoring.ts';
import { parseAuditList } from '../src/api/contracts.ts';

register(`data:text/javascript,${encodeURIComponent(
  'export async function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", shortCircuit: true, source: "export default {};" }; return nextLoad(url, context); }',
)}`, import.meta.url);

const { currentBedrockMetrics, OverviewTelemetry } = await import('../src/components/OverviewTelemetry.tsx');
const { ServerIdentityDeck } = await import('../src/components/ServerIdentityDeck.tsx');
const { ConnectedExpandable } = await import('../src/components/ConnectedExpandable.tsx');
const { BedrockMetricsChart } = await import('../src/components/BedrockMetricsChart.tsx');
const { OverviewActivityCalendar, OverviewQuickAccess } = await import('../src/views/panel/OverviewReadOnly.tsx');
const { calendarLocalDateKey, calendarLocalTime } = await import('../src/components/uiverse/InteractiveCalendarCard.tsx');
const { getServerStatusPresentation } = await import('../src/utils/telemetryFormat.ts');
const noop = () => undefined;
const now = Date.now();
const server: PersistentPanelState['server'] = {
  status: 'running', pid: 123, startedAt: new Date(now - 100_000).toISOString(), desiredRunning: true,
  error: null, playersOnline: 3, cpuPercent: 21.5, memoryBytes: 1024 ** 3, metricsUpdatedAt: new Date(now).toISOString(),
};
const config: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Serveur réel', levelName: 'monde_reel', gamemode: 'survival', difficulty: 'normal',
  maxPlayers: 12, adminXuids: [], seed: '', viewDistance: 10, allowCheats: false, eulaAccepted: true,
};
const snapshots: SnapshotManagerSnapshot = {
  settings: { enabled: false, intervalHours: 24, retentionPerWorld: 3, maxStorageBytes: 1000, nextRunAt: null, lastRunAt: null, lastError: null },
  storageUsedBytes: 300, diskFreeBytes: 9000, diskWarning: false,
  snapshots: [
    { id: 'old', worldId: '1', worldName: 'Ancien monde', createdAt: '2026-10-01T00:00:00.000Z', reason: 'manual', sizeBytes: 100 },
    { id: 'new', worldId: '1', worldName: 'Monde récent', createdAt: '2026-10-02T00:00:00.000Z', reason: 'scheduled', sizeBytes: 200 },
  ],
};
const monitoring: MonitoringSnapshot = {
  settings: { lowDiskBytes: 100, highCpuPercent: 80, highMemoryBytes: 4 * 1024 ** 3 }, samples: [],
  alerts: [{ id: 'cpu', severity: 'warning', title: 'CPU élevé', detail: 'Observation réelle', since: '2026-10-02T00:00:00.000Z' }],
};

test('telemetry accepts only fresh, valid Bedrock process samples', () => {
  assert.deepEqual(currentBedrockMetrics(server, now), { cpuPercent: 21.5, memoryBytes: 1024 ** 3 });
  for (const value of [
    undefined,
    { ...server, status: 'stopped' as const },
    { ...server, metricsUpdatedAt: null },
    { ...server, metricsUpdatedAt: 'not-a-date' },
    { ...server, metricsUpdatedAt: new Date(now - 25_001).toISOString() },
    { ...server, metricsUpdatedAt: new Date(now + 30_001).toISOString() },
  ]) assert.deepEqual(currentBedrockMetrics(value, now), { cpuPercent: null, memoryBytes: null });
  assert.deepEqual(currentBedrockMetrics({ ...server, cpuPercent: null, memoryBytes: null }, now), { cpuPercent: null, memoryBytes: null });
  const html = renderToStaticMarkup(h(OverviewTelemetry, { server, config, worlds: [], worldsReady: false, monitoring, system: undefined }));
  assert.match(html, /21\.5/);
  assert.match(html, /1\.0 Go/);
  assert.match(html, /Débit réseau/);
  assert.match(html, /Non mesuré/);
  assert.match(html, /Limite système non détectée/);
  assert.doesNotMatch(html, /8 GiB|Allocated cap|Simulated/);
  const chart = renderToStaticMarkup(h(BedrockMetricsChart, { samples: [], serverStatus: undefined }));
  assert.match(chart, /État Bedrock et mesures actuelles indisponibles/);
  assert.doesNotMatch(chart, /prochain démarrage/);
});

test('identity shows real values or neutral unavailable states; viewer controls remain disabled', () => {
  const base = {
    world: undefined, pipelineBusy: false, startDisabled: true, stopDisabled: true, restartDisabled: true, busyAction: null,
    scheduler: undefined, providerName: 'Portwarp', address: null, canOperate: false,
    onStart: noop, onStop: noop, onRestart: noop, onSwitchPanel: noop, onCopy: noop,
  };
  const missing = renderToStaticMarkup(h(ServerIdentityDeck, { ...base, server: undefined, config: undefined }));
  assert.match(missing, /data-tone="idle"/);
  assert.match(missing, /État du serveur indisponible/);
  assert.match(missing, /Indisponible/);
  assert.doesNotMatch(missing, /En ligne|BDS 1\./);
  const live = renderToStaticMarkup(h(ServerIdentityDeck, { ...base, server, config, address: 'example.test:19132' }));
  assert.match(live, /Serveur réel/);
  assert.match(live, /1\.21\.131\.1/);
  assert.match(live, /3 \/ 12 joueurs observés/);
  assert.match(live, /example\.test:19132/);
  assert.match(live, /disabled=""/);
  assert.equal(getServerStatusPresentation(undefined).tone, 'neutral');
  assert.equal(getServerStatusPresentation('running').label, 'En ligne');
});

test('alerts and snapshots distinguish unavailable, empty, and real data', () => {
  const missing = renderToStaticMarkup(h(OverviewQuickAccess, { monitoring: undefined, snapshots: undefined, onSelect: noop }));
  assert.match(missing, /Alertes indisponibles/);
  assert.match(missing, /Snapshots indisponibles/);
  assert.doesNotMatch(missing, /Aucune alerte active|Aucun snapshot enregistré/);
  const loaded = renderToStaticMarkup(h(OverviewQuickAccess, { monitoring, snapshots, onSelect: noop }));
  assert.match(loaded, /CPU élevé/);
  assert.match(loaded, /Observation réelle/);
  assert.ok(loaded.indexOf('Monde récent') < loaded.indexOf('Ancien monde'));
  const empty = renderToStaticMarkup(h(OverviewQuickAccess, { monitoring: { ...monitoring, alerts: [] }, snapshots: { ...snapshots, snapshots: [] }, onSelect: noop }));
  assert.match(empty, /Aucune alerte active signalée/);
  assert.match(empty, /Aucun snapshot enregistré/);
});

test('activity and calendar respect restricted and failed audit states', () => {
  const activity: RecentActivity = { state: 'ready', events: [{ id: '1', timestamp: new Date().toISOString(), actor: 'auditeur', role: 'admin', action: 'snapshot-created', detail: 'private-audit-detail' }] };
  const real = renderToStaticMarkup(h(OverviewActivityCalendar, { activity, snapshots, scheduler: undefined, onSelect: noop }));
  assert.match(real, /snapshot-created/);
  assert.match(real, /auditeur/);
  // A malformed restricted prop must not leak old events through the calendar either.
  const restricted = { state: 'restricted', events: activity.events } as unknown as RecentActivity;
  const hidden = renderToStaticMarkup(h(OverviewActivityCalendar, { activity: restricted, snapshots: undefined, scheduler: undefined, onSelect: noop }));
  assert.match(hidden, /Activité réservée/);
  assert.doesNotMatch(hidden, /private-audit-detail|auditeur|snapshot-created/);
  const failed = renderToStaticMarkup(h(OverviewActivityCalendar, { activity: { state: 'error', events: [] }, snapshots: undefined, scheduler: undefined, onSelect: noop }));
  assert.match(failed, /Journal d’activité indisponible/);
  assert.doesNotMatch(failed, /Aucune activité enregistrée/);
});

test('collapsed activity controls retain their accessible panel target without mounting private details', () => {
  const html = renderToStaticMarkup(h(ConnectedExpandable, { header: 'Journal', preserveState: false, children: 'Détail privé' }));
  const panelId = html.match(/aria-controls="([^"]+)"/)?.[1];
  assert.ok(panelId);
  assert.ok(html.includes(`id="${panelId}"`));
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-hidden="true"/);
  assert.doesNotMatch(html, /Détail privé/);
});

test('calendar uses the browser-local day and time for the reported restart instant', () => {
  const previousTimeZone = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(calendarLocalDateKey('2026-10-01T02:30:00.000Z'), '2026-09-30');
    assert.equal(calendarLocalTime('2026-10-01T02:30:00.000Z'), '19:30');
    assert.equal(calendarLocalDateKey('invalid'), null);
    assert.equal(calendarLocalTime('invalid'), null);
  } finally {
    if (previousTimeZone === undefined) delete process.env.TZ; else process.env.TZ = previousTimeZone;
  }
});

test('audit API contract accepts valid roles and rejects malformed records', () => {
  const event = { id: 'a', timestamp: new Date().toISOString(), actor: 'alice', role: 'admin', action: 'login', detail: '' };
  assert.deepEqual(parseAuditList({ events: [event] }), { events: [event] });
  for (const bad of [null, {}, { events: [null] }, { events: [{ ...event, role: 'superuser' }] }, { events: [{ ...event, timestamp: 'bad' }] }]) {
    assert.throws(() => parseAuditList(bad));
  }
});
