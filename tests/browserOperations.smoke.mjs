import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Optional isolated end-to-end test. The compiled ELF is a tiny fixture, not BDS.
const executable = process.env.NCRAFT_BROWSER_EXECUTABLE;
if (!executable) throw new Error('Set NCRAFT_BROWSER_EXECUTABLE to a local Chromium executable.');
const { chromium } = await import(process.env.NCRAFT_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-browser-operations-'));
const data = path.join(directory, 'data');
const bedrock = path.join(directory, 'bedrock', 'server');
const token = randomBytes(32).toString('hex');
const password = randomBytes(24).toString('hex');
const xuid = '2535412894129841';
const config = { version: '1.21.131.1', serverName: 'Operational Fixture', levelName: 'fixture_active', gamemode: 'survival', difficulty: 'normal', maxPlayers: 10, adminXuids: [xuid], seed: 'fixture-seed', viewDistance: 10, allowCheats: false, eulaAccepted: true };
const properties = 'server-name=Operational Fixture\nlevel-name=fixture_active\nonline-mode=true\ncustom=preserved\n';
const errors = [];
let server; let browser; let logs = '';
try {
  await mkdir(data, { recursive: true });
  for (const folder of [config.levelName, 'fixture_target']) {
    const world = path.join(bedrock, 'worlds', folder);
    await mkdir(path.join(world, 'db'), { recursive: true });
    await writeFile(path.join(world, 'level.dat'), `${folder} level bytes\n`);
    await writeFile(path.join(world, 'db', 'CURRENT'), `${folder} database bytes\n`);
  }
  // Isolate dotenv, configuration and all runtime data from the checkout.
  for (const name of ['index.html', 'demo.html', 'vite.config.ts', 'package.json', 'src', 'public', 'scripts', 'node_modules']) {
    await symlink(path.join(root, name), path.join(directory, name));
  }
  const fixtureSource = path.join(directory, 'fixture.c');
  await writeFile(fixtureSource, String.raw`
#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(void) {
  char mode[32] = "normal", line[1024];
  FILE *f = fopen("fixture-mode", "r");
  if (f) { if (!fgets(mode, sizeof(mode), f)) strcpy(mode, "normal"); fclose(f); }
  FILE *starts = fopen("fixture-starts", "a");
  if (starts) { fputs("start\n", starts); fclose(starts); }
  mode[strcspn(mode, "\r\n")] = 0;
  if (!strcmp(mode, "slow")) usleep(1200000);
  if (!strcmp(mode, "hang")) puts("IPv4 supported, port: 19132: Used for gameplay");
  else puts("[2026-10-29 10:05:57:718 INFO] Server started.");
  fflush(stdout);
  while (fgets(line, sizeof(line), stdin)) {
    if (!strcmp(line, "stop\n")) { if (!strcmp(mode, "ignore-stop")) continue; return 0; }
    if (!strcmp(line, "save query\n")) {
      usleep(1400000);
      puts("Data saved. Files are now ready to be copied.");
      puts("worlds/fixture_active/level.dat: 27, worlds/fixture_active/db/CURRENT: 30");
    }
    if (!strcmp(line, "say join-one\n")) puts("[INFO] Player connected: FixtureOne, xuid: 1111111111111111");
    if (!strcmp(line, "say join-two\n")) puts("[INFO] Player connected: FixtureTwo, xuid: 2222222222222222");
    if (!strcmp(line, "say join-three\n")) puts("[INFO] Player connected: FixtureThree, xuid: 3333333333333333");
    fflush(stdout);
  }
  return 0;
}
`);
  const compiled = spawnSync('cc', ['-O0', '-o', path.join(bedrock, 'bedrock_server'), fixtureSource], { encoding: 'utf8' });
  if (compiled.status !== 0) throw new Error(`Fixture compiler failed: ${compiled.stderr || compiled.error?.message}`);
  await writeFile(path.join(bedrock, 'server.properties'), properties);
  await writeFile(path.join(data, 'state.json'), JSON.stringify({ activeConfig: config }));
  const now = new Date().toISOString();
  const records = [
    { id: randomUUID(), name: 'Active fixture', folder: config.levelName, version: config.version, seed: config.seed, configuration: config, source: 'legacy', createdAt: now, updatedAt: now, lastUsedAt: null },
    { id: randomUUID(), name: 'Target fixture', folder: 'fixture_target', version: config.version, seed: config.seed, configuration: { ...config, levelName: 'fixture_target' }, source: 'imported', createdAt: now, updatedAt: now, lastUsedAt: null },
  ];
  await writeFile(path.join(data, 'worlds.json'), JSON.stringify({ schemaVersion: 1, worlds: records }));
  await copyFile(path.join(root, 'data', 'versions.json'), path.join(data, 'versions.json'));
  const listener = net.createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const address = listener.address(); const port = address.port; await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'server.ts')], {
    cwd: directory, env: { PATH: process.env.PATH, HOME: directory, NODE_ENV: 'development', NCRAFT_PORT: String(port), DATA_DIR: data,
      BEDROCK_SERVER_DIR: bedrock, PANEL_TOKEN: token, PANEL_TRUST_PROXY: '0', TUNNEL_PROVIDER: 'portwarp', PORTWARP_BIN: path.join(directory, 'absent'),
      BDS_RESTART_ENABLED: 'false', BDS_START_TIMEOUT_MS: '1800', BDS_STOP_TIMEOUT_MS: '10000', TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; }); server.stderr.on('data', chunk => { logs += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error(`Fixture panel exited: ${logs}`);
    try { if ((await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(400) })).ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.ok(ready, `Fixture panel not ready: ${logs}`);
  browser = await chromium.launch({ executablePath: executable, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote'],
    env: { PATH: process.env.PATH, HOME: directory, ...(process.env.NCRAFT_BROWSER_LIB_PATH ? { LD_LIBRARY_PATH: process.env.NCRAFT_BROWSER_LIB_PATH } : {}) } });
  const makePage = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => { errors.push(error.message); console.error('PAGEERROR', error.stack || error.message); });
    return page;
  };
  const owner = await makePage();
  async function login(page, username = '', pass = token) {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#panel-token').waitFor({ state: 'visible', timeout: 30_000 });
    if (username) await page.locator('#panel-username').fill(username);
    await page.locator('#panel-token').fill(pass);
    await page.getByRole('button', { name: 'Ouvrir le panneau' }).click();
    await page.locator('.live-profile').waitFor({ state: 'visible', timeout: 30_000 });
  }
  async function nav(page, label) { await page.locator('[data-sidebar-nav]').getByRole('button', { name: label, exact: true }).click(); }
  async function currentStatus(page) { return page.evaluate(async () => (await fetch('/api/server/status', { cache: 'no-store' })).json()); }
  async function waitForStatus(page, status) {
    const deadline = Date.now() + 20_000;
    let latest;
    while (Date.now() < deadline) {
      latest = await currentStatus(page);
      const serverState = latest?.state?.server;
      if (serverState?.status === status && (status !== 'running' || Number.isSafeInteger(serverState.pid) && serverState.pid > 0)) return latest;
      await delay(150);
    }
    throw new Error(`Timed out waiting for ${status}: ${JSON.stringify(latest?.state?.server)}`);
  }
  await login(owner);
  await owner.locator('.nc-identity-deck h1').getByText('Operational Fixture', { exact: true }).waitFor({ timeout: 30_000 });

  // Browser-local utility must not touch Pixel Studio or send a request.
  await owner.evaluate(() => localStorage.setItem('ncraft.pixel-studio.project.v1', 'fixture-pixel-project'));
  await owner.getByLabel('Note locale').fill('Isolated browser note');
  await owner.getByRole('button', { name: 'Enregistrer la note locale' }).click();
  await owner.getByText('Note enregistrée dans ce navigateur uniquement.').waitFor();
  assert.equal(await owner.evaluate(() => localStorage.getItem('ncraft.pixel-studio.project.v1')), 'fixture-pixel-project');
  await owner.reload({ waitUntil: 'domcontentloaded' });
  await owner.getByLabel('Note locale').waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await owner.getByLabel('Note locale').inputValue(), 'Isolated browser note');
  await owner.evaluate(() => {
    window.fixtureOriginalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new DOMException('blocked', 'QuotaExceededError'); };
  });
  await owner.getByLabel('Note locale').fill('Unsaved edit');
  await owner.getByRole('button', { name: 'Enregistrer la note locale' }).click();
  await owner.getByText('Enregistrement impossible : la note modifiée reste seulement dans cette page.').waitFor();
  assert.equal(await owner.getByLabel('Note locale').inputValue(), 'Unsaved edit');
  await owner.evaluate(() => { Storage.prototype.setItem = window.fixtureOriginalSetItem; delete window.fixtureOriginalSetItem; });
  console.log('PASS browser-only note persistence, storage failure, and Pixel Studio separation');

  // Preflight validates only and leaves current configuration and both worlds untouched.
  await nav(owner, 'Mondes');
  const targetCard = owner.locator('.managed-world').filter({ hasText: 'Target fixture' });
  await targetCard.waitFor({ state: 'visible', timeout: 20_000 });
  const validation = owner.waitForResponse(response => response.url().includes('/resume-preflight'));
  await targetCard.getByRole('button', { name: 'Vérifier la reprise' }).click();
  assert.equal((await validation).status(), 200);
  await owner.getByText('Aucun monde n’a été sélectionné ni chargé', { exact: false }).waitFor();
  assert.equal((await currentStatus(owner)).state.activeConfig.levelName, config.levelName);
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', 'fixture_target', 'level.dat'), 'utf8'), 'fixture_target level bytes\n');
  console.log('PASS stopped-only world preflight makes no world selection or file changes');

  // An identical refresh must not clear a result; a changed world list must
  // invalidate both an older successful response and an older error response.
  const refreshWorldList = owner.locator('.world-manager-toolbar').getByRole('button', { name: 'Actualiser' });
  let refreshedWorlds = owner.waitForResponse(response => response.url().endsWith('/api/server/worlds'));
  await refreshWorldList.click();
  await refreshedWorlds;
  await owner.getByText('Aucun monde n’a été sélectionné ni chargé', { exact: false }).waitFor();
  for (const status of [200, 409]) {
    let release; let markHeld;
    const gate = new Promise(resolve => { release = resolve; });
    const held = new Promise(resolve => { markHeld = resolve; });
    await owner.route('**/api/server/worlds/*/resume-preflight', async route => {
      markHeld();
      await gate;
      const payload = status === 200
        ? { world: { id: records[1].id, name: records[1].name, version: records[1].version }, validated: true, loaded: false, mode: 'validation-only' }
        : { error: 'stale preflight fixture error' };
      await route.fulfill({ status, json: payload }).catch(() => undefined);
    });
    await targetCard.getByRole('button', { name: 'Vérifier la reprise' }).click();
    await held;
    await owner.route('**/api/server/worlds', async route => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.worlds = payload.worlds.map(world => world.id === records[1].id ? { ...world, name: 'Changed target fixture' } : world);
      await route.fulfill({ response, json: payload });
    });
    refreshedWorlds = owner.waitForResponse(response => response.url().endsWith('/api/server/worlds'));
    await refreshWorldList.click();
    await refreshedWorlds;
    const changedCard = owner.locator('.managed-world').filter({ hasText: 'Changed target fixture' });
    await changedCard.waitFor({ state: 'visible' });
    await delay(100); // allow the committed list-change effect to invalidate the old request
    const finishedPreflight = owner.waitForResponse(response => response.url().includes('/resume-preflight'));
    release();
    await finishedPreflight;
    await owner.waitForFunction(() => {
      const card = [...document.querySelectorAll('.managed-world')].find(item => item.textContent.includes('Changed target fixture'));
      const button = card && [...card.querySelectorAll('button')].find(item => item.textContent.includes('Vérifier la reprise'));
      return button && !button.disabled;
    });
    assert.equal(await owner.getByText('Aucun monde n’a été sélectionné ni chargé', { exact: false }).count(), 0);
    assert.equal(await owner.getByText('stale preflight fixture error').count(), 0);
    await owner.unroute('**/api/server/worlds/*/resume-preflight');
    await owner.unroute('**/api/server/worlds');
    refreshedWorlds = owner.waitForResponse(response => response.url().endsWith('/api/server/worlds'));
    await refreshWorldList.click();
    await refreshedWorlds;
    await targetCard.waitFor({ state: 'visible' });
  }
  console.log('PASS world-list changes discard delayed preflight successes and errors');

  const createdViewer = await owner.evaluate(async ({ password }) => {
    const response = await fetch('/api/auth/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ops-viewer', password, role: 'viewer' }) });
    return response.status;
  }, { password });
  assert.equal(createdViewer, 201);
  const viewer = await makePage();
  await login(viewer, 'ops-viewer', password);
  await nav(viewer, 'Mondes');
  const viewerTarget = viewer.locator('.managed-world').filter({ hasText: 'Target fixture' });
  await viewerTarget.waitFor();
  assert.equal(await viewerTarget.getByRole('button', { name: 'Vérifier la reprise' }).isDisabled(), true);
  assert.equal(await viewerTarget.getByRole('button', { name: 'Changer de monde' }).isDisabled(), true);
  const viewerPreflight = await viewer.evaluate(async id => (await fetch(`/api/server/worlds/${id}/resume-preflight`)).status, records[1].id);
  assert.equal(viewerPreflight, 403);
  await nav(viewer, 'Vue générale');

  // Launch the isolated ELF fixture through the real endpoint, then exercise UI restart.
  await nav(owner, 'Vue générale');
  const startButton = owner.locator('.nc-identity-deck').getByRole('button', { name: 'Démarrer Bedrock' });
  await startButton.waitFor({ state: 'visible' });
  await owner.waitForFunction(() => {
    const button = [...document.querySelectorAll('.nc-identity-deck button')].find(item => item.textContent.includes('Démarrer Bedrock'));
    return button && !button.disabled;
  }, null, { timeout: 20_000 });
  const startResponse = owner.waitForResponse(response => response.url().endsWith('/api/server/start') && response.request().method() === 'POST');
  await startButton.click();
  assert.equal((await startResponse).status(), 202);
  await waitForStatus(owner, 'running');
  const initialPid = (await currentStatus(owner)).state.server.pid;
  const restartButton = owner.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrer', exact: true });
  await restartButton.waitFor({ state: 'visible', timeout: 15_000 });
  await viewer.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrer', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await viewer.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrer', exact: true }).isDisabled(), true);
  let restartRequests = 0;
  owner.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/server/restart')) restartRequests++; });
  await restartButton.click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Annuler' }).click();
  await owner.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.equal(restartRequests, 0, 'cancelled confirmation must not send a request');
  await writeFile(path.join(bedrock, 'fixture-mode'), 'slow');
  await restartButton.evaluate(button => { button.click(); button.click(); });
  assert.equal(await owner.getByRole('alertdialog').count(), 1, 'rapid clicks open only one confirmation');
  const completed = owner.waitForResponse(response => response.url().endsWith('/api/server/restart') && response.request().method() === 'POST');
  void completed.catch(() => undefined);
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Redémarrer Bedrock' }).click();
  const inProgress = owner.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrage…' });
  await inProgress.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await inProgress.isDisabled(), true);
  assert.equal((await completed).status(), 200);
  await owner.getByText('Bedrock a signalé son démarrage à la fin du redémarrage', { exact: false }).waitFor();
  await waitForStatus(owner, 'running');
  assert.notEqual((await currentStatus(owner)).state.server.pid, initialPid);
  assert.equal(restartRequests, 1);
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', config.levelName, 'level.dat'), 'utf8'), 'fixture_active level bytes\n');
  console.log('PASS viewer gating, confirmation cancellation, single-flight restart and real fixture readiness');

  // A response that claims acceptance is not treated as completed success.
  await owner.route('**/api/server/restart', route => route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ restarted: true }) }));
  await restartButton.waitFor({ state: 'visible', timeout: 15_000 });
  await restartButton.click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Redémarrer Bedrock' }).click();
  await owner.getByRole('alert').getByText('Résultat du redémarrage non confirmé', { exact: false }).waitFor();
  assert.equal(await owner.getByText('Bedrock a signalé son démarrage à la fin du redémarrage', { exact: false }).count(), 0);
  await owner.unroute('**/api/server/restart');
  await owner.getByRole('button', { name: 'Fermer le message' }).click();
  console.log('PASS an HTTP 202 cannot produce a completed-restart message');

  // Console input must require a live socket and be explicit about execution.
  await nav(owner, 'Console');
  await owner.getByText('CONNECTÉE', { exact: true }).waitFor({ timeout: 15_000 });
  const input = owner.getByLabel('Commande Bedrock');
  assert.equal(await input.isEnabled(), true);
  await owner.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await owner.waitForFunction(() => document.querySelector('[aria-label="Commande Bedrock"]')?.disabled === true);
  await owner.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
  });
  await owner.getByText('CONNECTÉE', { exact: true }).waitFor({ timeout: 15_000 });

  // A real in-flight online snapshot reserves the world before save hold.
  // Even an admin's raw stop must be rejected by the WebSocket until it ends.
  const snapshotPid = (await currentStatus(owner)).state.server.pid;
  await owner.evaluate(id => {
    window.fixtureSnapshot = fetch(`/api/server/worlds/${id}/snapshots`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).then(response => response.status);
  }, records[0].id);
  await owner.getByText('> save hold', { exact: true }).waitFor({ timeout: 15_000 });
  await input.fill('stop');
  await owner.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await owner.getByText('commandes console temporairement suspendues', { exact: false }).waitFor({ timeout: 15_000 });
  assert.equal(await owner.evaluate(() => window.fixtureSnapshot), 201);
  await owner.getByText('> save resume', { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal((await currentStatus(owner)).state.server.pid, snapshotPid, 'the rejected stop must not kill the fixture child');
  assert.equal(await readFile(path.join(bedrock, 'worlds', config.levelName, 'level.dat'), 'utf8'), 'fixture_active level bytes\n');
  console.log('PASS real online snapshot blocks raw console stop until save resume');

  await input.fill('say join-one');
  await owner.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await owner.getByText('Player connected: FixtureOne', { exact: false }).waitFor({ timeout: 15_000 });
  await owner.getByText('ne confirme pas l’exécution', { exact: false }).waitFor();
  console.log('PASS console disables disconnected sends and does not claim command execution');

  // Trigger two observed player events while one roster read is delayed. The
  // older response must not replace the newer roster or an unsaved admin draft.
  await nav(owner, 'Opérations');
  await owner.getByText('FixtureOne', { exact: true }).waitFor({ timeout: 15_000 });
  const draft = owner.getByLabel('XUID administrateur (1 à 3 valeurs, une par ligne)');
  await draft.fill('9999999999999999');
  let releaseOld; let markHeld;
  const held = new Promise(resolve => { markHeld = resolve; });
  const resume = new Promise(resolve => { releaseOld = resolve; });
  let holdFirst = true;
  await owner.route('**/api/server/players', async route => {
    if (!holdFirst) return route.continue();
    holdFirst = false;
    try {
      const response = await route.fetch(); const body = await response.text();
      markHeld(); await resume; await route.fulfill({ response, body }).catch(() => undefined);
    } catch (error) { markHeld(error); }
  });
  await owner.evaluate(() => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/server/console`);
    window.fixtureSocket = ws; ws.onopen = resolve; ws.onerror = reject;
  }));
  await owner.evaluate(() => window.fixtureSocket.send(JSON.stringify({ type: 'command', command: 'say join-two' })));
  const heldResult = await Promise.race([held, delay(15_000).then(() => new Error('Timed out waiting for held roster'))]);
  if (heldResult instanceof Error) throw heldResult;
  await owner.evaluate(() => window.fixtureSocket.send(JSON.stringify({ type: 'command', command: 'say join-three' })));
  await owner.getByText('FixtureThree', { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await draft.inputValue(), '9999999999999999');
  releaseOld();
  await delay(500);
  assert.equal(await owner.getByText('FixtureThree', { exact: true }).count(), 1, 'late older roster must be ignored');
  assert.equal(await draft.inputValue(), '9999999999999999', 'automatic refresh must not replace an unsaved draft');
  await owner.unroute('**/api/server/players');
  const manual = owner.waitForResponse(response => response.url().endsWith('/api/server/players'));
  await owner.locator('.operations-view > header').getByRole('button', { name: 'Actualiser' }).click();
  assert.equal((await manual).status(), 200);
  assert.equal(await draft.inputValue(), '9999999999999999', 'manual refresh must also preserve the draft');
  await owner.evaluate(() => window.fixtureSocket.close());
  console.log('PASS observed player refresh ordering and admin draft preservation');

  // Real backend timeout from the fixture's unready replacement must be shown as failure.
  await nav(owner, 'Vue générale');
  await writeFile(path.join(bedrock, 'fixture-mode'), 'hang');
  const timeoutResponse = owner.waitForResponse(response => response.url().endsWith('/api/server/restart') && response.request().method() === 'POST');
  await owner.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrer', exact: true }).click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Redémarrer Bedrock' }).click();
  assert.equal((await timeoutResponse).status(), 504);
  await owner.getByRole('alert').getByText('Délai dépassé pendant l’arrêt ou le démarrage', { exact: false }).waitFor();
  await waitForStatus(owner, 'failed');
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', config.levelName, 'db', 'CURRENT'), 'utf8'), 'fixture_active database bytes\n');
  console.log('PASS actual fixture startup timeout is reported as unconfirmed, with files preserved');

  // A newer edit made while a real permissions write is in flight must not
  // be replaced by its older response or the ensuing status refresh.
  await nav(owner, 'Opérations');
  const adminDraft = owner.getByLabel('XUID administrateur (1 à 3 valeurs, une par ligne)');
  const saveAdmins = owner.getByRole('button', { name: 'Enregistrer permissions.json' });
  await adminDraft.waitFor({ state: 'visible', timeout: 15_000 });
  await owner.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Enregistrer permissions.json') && !button.disabled), null, { timeout: 15_000 });
  async function holdAdminSave(page) {
    let release; let markHeld;
    const held = new Promise(resolve => { markHeld = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    await page.route('**/api/server/access/admins', async route => {
      try {
        const response = await route.fetch(); const body = await response.text();
        if (response.status() !== 200) throw new Error(`Fixture admin save failed: ${response.status()} ${body}`);
        markHeld(); await resume; await route.fulfill({ response, body }).catch(() => undefined);
      } catch (error) { markHeld(error); }
    });
    return { held, release };
  }
  async function waitHeld(held) {
    const result = await Promise.race([held, delay(15_000).then(() => new Error('Timed out waiting for admin save'))]);
    if (result instanceof Error) throw result;
  }
  await adminDraft.fill('9999999999999999');
  const firstSave = await holdAdminSave(owner);
  await saveAdmins.click();
  await waitHeld(firstSave.held);
  await adminDraft.fill('8888888888888888');
  firstSave.release();
  await owner.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Enregistrer permissions.json') && !button.disabled), null, { timeout: 15_000 });
  assert.equal(await adminDraft.inputValue(), '8888888888888888');
  assert.deepEqual(JSON.parse(await readFile(path.join(data, 'state.json'), 'utf8')).activeConfig.adminXuids, ['9999999999999999']);
  await owner.unroute('**/api/server/access/admins');
  console.log('PASS saving a draft does not overwrite a newer edit made during the real write');

  // Emulate a status update for another world while the previous world's
  // response is delayed. This is a UI race fixture, not a real world switch.
  await adminDraft.fill('7777777777777777');
  const worldSave = await holdAdminSave(owner);
  await saveAdmins.click();
  await waitHeld(worldSave.held);
  await owner.route('**/api/server/status', async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.state.activeConfig.levelName = 'fixture_target';
    payload.state.activeConfig.adminXuids = ['2222222222222222'];
    await route.fulfill({ response, json: payload }).catch(() => undefined);
  });
  await owner.waitForFunction(() => document.querySelector('#bedrock-admin-xuids')?.value === '2222222222222222', null, { timeout: 15_000 });
  await adminDraft.fill('5555555555555555');
  worldSave.release();
  await owner.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Enregistrer permissions.json') && !button.disabled), null, { timeout: 15_000 });
  await delay(500);
  assert.equal(await adminDraft.inputValue(), '5555555555555555', 'the old world response must not touch the new world draft');
  await owner.unroute('**/api/server/access/admins');
  await owner.unroute('**/api/server/status');
  await owner.waitForFunction(() => document.querySelector('#bedrock-admin-xuids')?.value === '7777777777777777', null, { timeout: 15_000 });
  console.log('PASS world changes invalidate in-flight admin draft responses');

  // The server may finish an admitted mutation; its delayed privileged reply
  // must not repopulate a session that has since been demoted.
  const createdAdmin = await owner.evaluate(async ({ password }) => {
    const response = await fetch('/api/auth/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ops-admin', password, role: 'admin' }) });
    return { status: response.status, body: await response.json() };
  }, { password });
  assert.equal(createdAdmin.status, 201);
  const admin = await makePage();
  await login(admin, 'ops-admin', password);
  await nav(admin, 'Opérations');
  const otherDraft = admin.getByLabel('XUID administrateur (1 à 3 valeurs, une par ligne)');
  await otherDraft.waitFor({ timeout: 15_000 });
  await admin.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Enregistrer permissions.json') && !button.disabled), null, { timeout: 15_000 });
  await otherDraft.fill('6666666666666666');
  const roleSave = await holdAdminSave(admin);
  await admin.getByRole('button', { name: 'Enregistrer permissions.json' }).click();
  await waitHeld(roleSave.held);
  const demotion = await owner.evaluate(async id => (await fetch(`/api/auth/users/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }) })).status, createdAdmin.body.user.id);
  assert.equal(demotion, 200);
  await admin.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await admin.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ timeout: 15_000 });
  roleSave.release();
  await delay(700);
  if (await otherDraft.count()) {
    console.error('Unexpected privileged field after demotion:', await admin.evaluate(() => ({
      profile: document.querySelector('.live-profile')?.textContent,
      field: document.querySelector('#bedrock-admin-xuids')?.outerHTML,
      forms: document.querySelectorAll('.operations-view').length,
    })));
  }
  assert.equal(await otherDraft.count(), 0);
  assert.ok(!(await admin.content()).includes('6666666666666666'), 'a delayed privileged save response must not leak into a viewer session');
  await admin.unroute('**/api/server/access/admins');
  await admin.close();
  console.log('PASS an in-flight privileged save response is discarded after role demotion');

  // Use the real fixture server for stopped and running world switches. The
  // response confirms configuration/startup, never actual loaded identity.
  await writeFile(path.join(bedrock, 'fixture-mode'), 'normal');
  await nav(owner, 'Mondes');
  async function waitSwitchEnabled(name) {
    await owner.waitForFunction(worldName => [...document.querySelectorAll('.managed-world')].some(card =>
      card.textContent.includes(worldName) && [...card.querySelectorAll('button')].some(button => button.textContent.includes('Changer de monde') && !button.disabled)), name, { timeout: 20_000 });
  }
  const targetSwitch = owner.locator('.managed-world').filter({ hasText: 'Target fixture' }).getByRole('button', { name: 'Changer de monde' });
  await waitSwitchEnabled('Target fixture');
  let switchRequests = 0;
  owner.on('request', request => { if (request.method() === 'POST' && /\/worlds\/[^/]+\/switch$/.test(request.url())) switchRequests++; });
  await targetSwitch.click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Annuler' }).click();
  await owner.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.equal(switchRequests, 0, 'cancelled switch must not be sent');
  await targetSwitch.evaluate(button => { button.click(); button.click(); });
  await owner.getByRole('alertdialog').waitFor({ state: 'visible' });
  assert.equal(await owner.getByRole('alertdialog').count(), 1, 'switch confirmation is single-flight');
  const selectedResponse = owner.waitForResponse(response => response.url().endsWith(`/worlds/${records[1].id}/switch`) && response.request().method() === 'POST');
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  const selected = await selectedResponse;
  assert.equal(selected.status(), 200);
  assert.equal((await selected.json()).worldIdentityVerified, false);
  await owner.getByText('Le monde effectivement chargé reste non vérifiable', { exact: false }).waitFor({ timeout: 15_000 });
  assert.equal((await waitForStatus(owner, 'running')).state.activeConfig.levelName, 'fixture_target');
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties.replace('level-name=fixture_active', 'level-name=fixture_target'));
  assert.equal(switchRequests, 1);

  await waitSwitchEnabled('Active fixture');
  const backResponse = owner.waitForResponse(response => response.url().endsWith(`/worlds/${records[0].id}/switch`) && response.request().method() === 'POST');
  await owner.locator('.managed-world').filter({ hasText: 'Active fixture' }).getByRole('button', { name: 'Changer de monde' }).click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  assert.equal((await backResponse).status(), 200);
  assert.equal((await waitForStatus(owner, 'running')).state.activeConfig.levelName, config.levelName);
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', 'fixture_target', 'db', 'CURRENT'), 'utf8'), 'fixture_target database bytes\n');
  assert.equal(await readFile(path.join(bedrock, 'worlds', config.levelName, 'db', 'CURRENT'), 'utf8'), 'fixture_active database bytes\n');
  console.log('PASS confirmed stopped/running switches, cancellation, single-flight, and unverified world identity');

  await waitSwitchEnabled('Target fixture');
  await owner.route('**/api/server/worlds/*/switch', route => route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({
    configurationApplied: true, startupConfirmed: true, worldIdentityVerified: false, world: { id: records[1].id, name: records[1].name, version: config.version },
  }) }));
  await targetSwitch.click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  await owner.getByRole('alert').getByText('Résultat du changement non confirmé', { exact: false }).waitFor({ timeout: 15_000 });
  assert.equal((await currentStatus(owner)).state.activeConfig.levelName, config.levelName);
  await owner.unroute('**/api/server/worlds/*/switch');
  await owner.getByRole('button', { name: 'Fermer le message' }).click();
  console.log('PASS an accepted-only switch response cannot produce a completed-switch message');

  // An already-admitted switch may finish after demotion; its delayed response
  // must not repopulate the new viewer session with a success notice.
  const createdOperator = await owner.evaluate(async ({ password }) => {
    const response = await fetch('/api/auth/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'switch-operator', password, role: 'operator' }) });
    return { status: response.status, body: await response.json() };
  }, { password });
  assert.equal(createdOperator.status, 201);
  const operator = await makePage();
  await login(operator, 'switch-operator', password);
  await nav(operator, 'Mondes');
  const operatorSwitch = operator.locator('.managed-world').filter({ hasText: 'Target fixture' }).getByRole('button', { name: 'Changer de monde' });
  await operator.waitForFunction(() => [...document.querySelectorAll('.managed-world')].some(card => card.textContent.includes('Target fixture')
    && [...card.querySelectorAll('button')].some(button => button.textContent.includes('Changer de monde') && !button.disabled)), null, { timeout: 20_000 });
  let releaseSwitch; let markSwitchHeld;
  const switchHeld = new Promise(resolve => { markSwitchHeld = resolve; });
  const resumeSwitch = new Promise(resolve => { releaseSwitch = resolve; });
  await operator.route('**/api/server/worlds/*/switch', async route => {
    try {
      const response = await route.fetch();
      const body = await response.text();
      if (response.status() !== 200) throw new Error(`Fixture switch failed: ${response.status()} ${body}`);
      markSwitchHeld();
      await resumeSwitch;
      await route.fulfill({ response, body }).catch(() => undefined);
    } catch (error) { markSwitchHeld(error); }
  });
  await operatorSwitch.click();
  await operator.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  const heldSwitchResult = await Promise.race([switchHeld, delay(15_000).then(() => new Error('Timed out waiting for switch response'))]);
  if (heldSwitchResult instanceof Error) throw heldSwitchResult;
  const demotedOperator = await owner.evaluate(async id => (await fetch(`/api/auth/users/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }) })).status, createdOperator.body.user.id);
  assert.equal(demotedOperator, 200);
  await operator.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await operator.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ timeout: 15_000 });
  releaseSwitch();
  await delay(700);
  assert.equal(await operator.getByText('Sélection enregistrée et démarrage signalé', { exact: false }).count(), 0);
  await operator.unroute('**/api/server/worlds/*/switch');
  await operator.close();
  await waitSwitchEnabled('Active fixture');
  const afterDemotion = owner.waitForResponse(response => response.url().endsWith(`/worlds/${records[0].id}/switch`) && response.request().method() === 'POST');
  await owner.locator('.managed-world').filter({ hasText: 'Active fixture' }).getByRole('button', { name: 'Changer de monde' }).click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  assert.equal((await afterDemotion).status(), 200);
  assert.equal((await waitForStatus(owner, 'running')).state.activeConfig.levelName, config.levelName);
  console.log('PASS a completed switch response is discarded after operator demotion');

  // A fixture that never signals readiness leaves the marker in place. The UI
  // must allow a manual stop, require admin confirmation of external processes,
  // and never claim recovery on a cancelled confirmation.
  await writeFile(path.join(bedrock, 'fixture-mode'), 'hang');
  await waitSwitchEnabled('Target fixture');
  const unreadyResponse = owner.waitForResponse(response => response.url().endsWith(`/worlds/${records[1].id}/switch`) && response.request().method() === 'POST');
  await targetSwitch.click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Changer de monde' }).click();
  const unready = await unreadyResponse;
  assert.equal(unready.status(), 409);
  assert.equal((await unready.json()).recoveryRequired, true);
  await owner.getByText('Changement interrompu ou non confirmé', { exact: false }).waitFor({ timeout: 15_000 });
  const recoverButton = owner.getByRole('button', { name: 'Restaurer la configuration précédente' });
  assert.equal(await recoverButton.isDisabled(), true, 'the panel-owned child must be stopped first');
  await nav(owner, 'Vue générale');
  await owner.waitForFunction(() => [...document.querySelectorAll('.nc-identity-deck button')].some(button => button.textContent.trim() === 'Arrêter' && !button.disabled), null, { timeout: 15_000 });
  const manualStop = owner.waitForResponse(response => response.url().endsWith('/api/server/stop') && response.request().method() === 'POST');
  await owner.locator('.nc-identity-deck').getByRole('button', { name: 'Arrêter', exact: true }).click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Arrêter Bedrock' }).click();
  assert.equal((await manualStop).status(), 200);
  await waitForStatus(owner, 'stopped');
  await nav(owner, 'Mondes');
  await owner.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Restaurer la configuration précédente') && !button.disabled), null, { timeout: 15_000 });
  let recoverRequests = 0;
  owner.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/world-switch/recover')) recoverRequests++; });
  await recoverButton.click();
  await owner.getByRole('alertdialog').getByText('processus externes ou orphelins', { exact: false }).waitFor();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Annuler' }).click();
  await owner.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.equal(recoverRequests, 0);
  await recoverButton.click();
  const recoveredResponse = owner.waitForResponse(response => response.url().endsWith('/world-switch/recover') && response.request().method() === 'POST');
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Tous les processus sont arrêtés · restaurer' }).click();
  assert.equal((await recoveredResponse).status(), 200);
  await owner.getByText('Configuration précédente restaurée ; Bedrock reste arrêté', { exact: false }).waitFor({ timeout: 15_000 });
  assert.equal((await currentStatus(owner)).worldSwitchRecoveryRequired, false);
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), properties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', 'fixture_target', 'db', 'CURRENT'), 'utf8'), 'fixture_target database bytes\n');
  console.log('PASS interrupted switch requires manual stop and explicit external-process recovery confirmation');

  // Exercise the actual server.ts SIGTERM ordering while a real HTTP restart
  // is blocked waiting for the fixture child. Cancellation must release it
  // before the 10-second deadline; shutdown may then terminate the old child.
  await nav(owner, 'Vue générale');
  await writeFile(path.join(bedrock, 'fixture-mode'), 'ignore-stop');
  await owner.waitForFunction(() => [...document.querySelectorAll('.nc-identity-deck button')].some(button => button.textContent.includes('Démarrer Bedrock') && !button.disabled), null, { timeout: 20_000 });
  const nextStart = owner.waitForResponse(response => response.url().endsWith('/api/server/start') && response.request().method() === 'POST');
  await owner.locator('.nc-identity-deck').getByRole('button', { name: 'Démarrer Bedrock' }).click();
  assert.equal((await nextStart).status(), 202);
  const runningBeforeShutdown = await waitForStatus(owner, 'running');
  const oldPid = runningBeforeShutdown.state.server.pid;
  const beforeStarts = await readFile(path.join(bedrock, 'fixture-starts'), 'utf8');
  const beforeProperties = await readFile(path.join(bedrock, 'server.properties'), 'utf8');
  const previousStops = await owner.evaluate(async () => (await (await fetch('/api/server/logs')).json()).lines.filter(line => line.tag === 'CONSOLE' && line.message === '> stop').length);
  await owner.locator('.nc-identity-deck').getByRole('button', { name: 'Redémarrer', exact: true }).click();
  await owner.getByRole('alertdialog').getByRole('button', { name: 'Redémarrer Bedrock' }).click();
  const stopDeadline = Date.now() + 6000;
  let stoppedCommandObserved = false;
  while (Date.now() < stopDeadline) {
    const observation = await owner.evaluate(async () => {
      const [logsResponse, statusResponse] = await Promise.all([fetch('/api/server/logs'), fetch('/api/server/status')]);
      const lines = (await logsResponse.json()).lines;
      const status = (await statusResponse.json()).state.server.status;
      return { status, stops: lines.filter(line => line.tag === 'CONSOLE' && line.message === '> stop').length };
    });
    if (observation.status === 'stopping' && observation.stops > previousStops) { stoppedCommandObserved = true; break; }
    await delay(100);
  }
  assert.equal(stoppedCommandObserved, true, 'the actual fixture must be waiting for a graceful stop');
  const exit = once(server, 'exit');
  const shutdownStarted = Date.now();
  server.kill('SIGTERM');
  // Drop Chromium's development-server connections as a real client may
  // disconnect during shutdown; they must not determine the process deadline.
  await browser.close();
  browser = null;
  const result = await Promise.race([exit, delay(5000).then(() => { throw new Error('Panel shutdown waited for the restart deadline'); })]);
  assert.deepEqual(result, [0, null], `panel shutdown did not finish cleanly: ${logs.slice(-2000)}`);
  assert.ok(Date.now() - shutdownStarted < 5000);
  assert.equal(await readFile(path.join(bedrock, 'fixture-starts'), 'utf8'), beforeStarts, 'shutdown must not launch a replacement');
  assert.throws(() => process.kill(oldPid, 0), error => error.code === 'ESRCH');
  assert.equal(await readFile(path.join(bedrock, 'server.properties'), 'utf8'), beforeProperties);
  assert.equal(await readFile(path.join(bedrock, 'worlds', config.levelName, 'db', 'CURRENT'), 'utf8'), 'fixture_active database bytes\n');
  console.log('PASS real panel shutdown cancels an in-flight restart before final child cleanup');

  assert.deepEqual(errors, [], 'no uncaught browser exceptions');
} catch (error) {
  console.error(error); console.error('FIXTURE LOG TAIL:', logs.slice(-6000)); process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit').catch(() => undefined);
    server.kill('SIGTERM');
    await Promise.race([exited, delay(8000)]);
    if (server.exitCode === null && server.signalCode === null) { server.kill('SIGKILL'); await exited; }
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
