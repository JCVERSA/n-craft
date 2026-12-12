import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';

register(`data:text/javascript,${encodeURIComponent('export async function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", shortCircuit: true, source: "export default {};" }; return nextLoad(url, context); }')}`, import.meta.url);
const { LiveDashboardShell } = await import('../src/components/LiveDashboardShell.tsx');
const { RuntimeSettingsControls, AdvancedBedrockControls } = await import('../src/views/panel/ServerSettingsControls.tsx');

test('live navigation shows the actual account, available sections, Pixel Studio and a clearly separate demo', () => {
  const html = renderToStaticMarkup(h(LiveDashboardShell, {
    activeTab: 'overview', onSelectTab: () => undefined, status: 'stopped', worldName: undefined, version: undefined,
    username: 'lecteur-test', role: 'viewer', worlds: [], alerts: null,
    preferences: { autoScrollConsole: true, showMetricSeconds: true, sidebarCollapsed: false, ambientGlow: true, compactDensity: false },
    setPreferences: () => undefined, startDisabled: true, stopDisabled: true, stopActionVisible: false, logoutBusy: false,
    onStart: () => undefined, onStop: () => undefined, onLogout: () => undefined,
    onUpdate: () => undefined, onAbout: () => undefined, children: h('div', null, 'Contenu réel'),
  }));
  for (const text of ['lecteur-test', 'viewer', 'Pixel Studio', 'Déploiement', 'Mondes', 'Diagnostics', 'Opérations', 'Console', 'Démo isolée']) assert.ok(html.includes(text), text);
  assert.match(html, /href="\/demo\.html"/);
  assert.match(html, /Alertes indisponibles/);
  assert.doesNotMatch(html, /switchDemoRole|Simulated Login|simulation preview/);
  assert.match(html, /disabled=""[^>]*>.*Démarrer/s);
});

test('a failed but still-running process exposes stop, not a misleading start action', () => {
  const html = renderToStaticMarkup(h(LiveDashboardShell, {
    activeTab: 'overview', onSelectTab: () => undefined, status: 'failed', worldName: undefined, version: undefined,
    username: 'admin-test', role: 'admin', worlds: [], alerts: null,
    preferences: { autoScrollConsole: true, showMetricSeconds: true, sidebarCollapsed: false, ambientGlow: true, compactDensity: false },
    setPreferences: () => undefined, startDisabled: true, stopDisabled: false, stopActionVisible: true, logoutBusy: false,
    onStart: () => undefined, onStop: () => undefined, onLogout: () => undefined,
    onUpdate: () => undefined, onAbout: () => undefined, children: null,
  }));
  assert.match(html, /live-quick-action is-stop[^>]*>.*Arrêter/s);
  assert.doesNotMatch(html, /live-quick-action"[^>]*>.*Démarrer/s);
});

test('settings components do not present mock values and reserve panel runtime controls for admins', () => {
  const runtime = renderToStaticMarkup(h(RuntimeSettingsControls, { canAdmin: false }));
  assert.match(runtime, /Réservé aux comptes admin et owner/);
  assert.doesNotMatch(runtime, /runtime-provider/);
  const advanced = renderToStaticMarkup(h(AdvancedBedrockControls, { canOperate: false, locked: true, version: null, world: null }));
  assert.match(advanced, /simulation-distance et level-type ne sont pas proposées/);
  assert.match(advanced, /Arrête Bedrock/);
  assert.doesNotMatch(advanced, /value="(?:4|30|256)"/);
});
