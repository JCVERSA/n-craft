import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Optional, isolated browser coverage. See docs/FRONTEND_INTEGRATION.md for prerequisites.
const browserExecutable = process.env.NCRAFT_BROWSER_EXECUTABLE;
if (!browserExecutable) throw new Error('Set NCRAFT_BROWSER_EXECUTABLE to a local Chromium executable.');
const { chromium } = await import(process.env.NCRAFT_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-browser-fixture-'));
const data = path.join(directory, 'data');
const bedrock = path.join(directory, 'bedrock', 'server');
const XUID = '2535412894129841';
const TOKEN = randomBytes(32).toString('hex');
const PASSWORD = randomBytes(24).toString('hex');
const config = { version: '1.21.131.1', serverName: 'Browser Fixture', levelName: 'world_fixture', gamemode: 'survival', difficulty: 'normal', maxPlayers: 10, adminXuids: [XUID], seed: 'fixture-seed', viewDistance: 10, allowCheats: false, eulaAccepted: true };
const errors = [];
let server; let browser;
try {
  await mkdir(path.join(bedrock, 'worlds', config.levelName, 'db'), { recursive: true });
  await mkdir(data, { recursive: true });
  // Use a separate project directory as well as separate data: dotenv and
  // runtime settings must never inspect a developer's real .env or locks.
  for (const name of ['index.html', 'vite.config.ts', 'package.json', 'src', 'public', 'scripts', 'node_modules']) {
    await symlink(path.join(root, name), path.join(directory, name));
  }
  await writeFile(path.join(bedrock, 'bedrock_server'), 'isolated browser fixture; not executable\n', { mode: 0o600 });
  await writeFile(path.join(bedrock, 'worlds', config.levelName, 'level.dat'), 'fixture world data\n');
  await writeFile(path.join(data, 'state.json'), JSON.stringify({ activeConfig: config }));
  await copyFile(path.join(root, 'data', 'versions.json'), path.join(data, 'versions.json'));
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const address = socket.address(); const port = address.port; await new Promise((resolve) => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let logs = '';
  server = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'server.ts')], {
    cwd: directory, env: { PATH: process.env.PATH, HOME: directory, NODE_ENV: 'development', NCRAFT_PORT: String(port), DATA_DIR: data,
      BEDROCK_SERVER_DIR: bedrock, PANEL_TOKEN: TOKEN, PANEL_TRUST_PROXY: '0', TUNNEL_PROVIDER: 'portwarp', PORTWARP_BIN: path.join(directory, 'not-installed'),
      BDS_RESTART_ENABLED: 'false', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => { logs += chunk; }); server.stderr.on('data', (chunk) => { logs += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error(`Isolated panel exited: ${logs}`);
    try { if ((await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(400) })).ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.ok(ready, `Isolated panel not ready: ${logs}`);
  browser = await chromium.launch({ executablePath: browserExecutable, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote'], headless: true,
    env: { PATH: process.env.PATH, HOME: directory, ...(process.env.NCRAFT_BROWSER_LIB_PATH ? { LD_LIBRARY_PATH: process.env.NCRAFT_BROWSER_LIB_PATH } : {}) } });
  const newPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => { errors.push(error.message); console.error('PAGEERROR', error.message); });
    return page;
  };
  const owner = await newPage();
  async function login(page, username = '', password = TOKEN) {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#panel-token').waitFor({ state: 'visible', timeout: 30_000 });
    if (username) await page.locator('#panel-username').fill(username);
    await page.locator('#panel-token').fill(password);
    await page.getByRole('button', { name: 'Ouvrir le panneau' }).click();
    await page.locator('.live-profile').waitFor({ state: 'visible', timeout: 30_000 });
  }
  async function nav(page, name) {
    await page.locator('[data-sidebar-nav]').getByRole('button', { name, exact: true }).click();
  }
  async function createUser(name, role) {
    await owner.getByLabel('Nom de compte', { exact: true }).fill(name);
    await owner.getByLabel('Mot de passe (12 caractères min.)', { exact: true }).fill(PASSWORD);
    await owner.locator('.operations-user-form select').selectOption(role);
    const responsePromise = owner.waitForResponse(response => response.url().endsWith('/api/auth/users') && response.request().method() === 'POST');
    await owner.getByRole('button', { name: 'Créer le compte' }).click();
    const response = await responsePromise;
    assert.equal(response.status(), 201, await response.text());
    await owner.getByLabel(`Rôle de ${name}`).waitFor({ state: 'visible' });
  }
  await login(owner);
  // The overview reads the real isolated server, not the separate demo entry.
  await owner.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor({ timeout: 30_000 });
  const realStatus = await owner.evaluate(async () => (await fetch('/api/server/status', { cache: 'no-store' })).json());
  assert.equal(realStatus.state.activeConfig.serverName, 'Browser Fixture');
  assert.equal(realStatus.state.server.status, 'stopped');
  await owner.getByLabel('Alertes et snapshots récents').getByText('Aucun snapshot enregistré.').waitFor();
  await owner.getByLabel('Activité récente').getByText('panel-login', { exact: true }).first().waitFor();
  await owner.getByLabel('Statistiques du serveur').getByText('Non mesuré · test UDP dans Opérations').waitFor();
  assert.ok(!(await owner.locator('#panel-overview').innerText()).match(/Online \(Sim|Simulated|simulé|simulation/i));
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'desktop must not overflow horizontally');
  console.log('PASS overview shows real status, audit, snapshots and explicit unavailable throughput');

  // Seed a representative pre-removal project once, before login. Never re-seed
  // on navigation: byte-for-byte checks would otherwise hide an accidental clear.
  const pixels = Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (_, x) => x === y ? '#123456' : ''));
  const legacyProject = ` ${JSON.stringify({
    schemaVersion: 1, name: 'Projet été ✨', gridSize: 16, paletteId: 'minecraft',
    paletteColors: ['#123456', '#ABCDEF'], selectedColor: '#123456', fps: 4, activeFrameIndex: 0,
    frames: [{ id: 'frame-1', pixels, durationMs: 250 }], updatedAt: 1_700_000_000_000,
  })}\n`;
  const preservedDownloads = {
    'legacy.ncraft-pixel.json': Buffer.from(legacyProject),
    'legacy.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64'),
    'legacy.gif': Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  };
  const downloadsDirectory = path.join(directory, 'existing-downloads');
  await mkdir(downloadsDirectory);
  for (const [name, bytes] of Object.entries(preservedDownloads)) await writeFile(path.join(downloadsDirectory, name), bytes);
  const preservation = await newPage();
  let unexpectedDownloads = 0;
  const pixelRequests = [];
  preservation.on('download', () => { unexpectedDownloads++; });
  preservation.on('request', request => { if (request.url().includes('/api/pixel-studio')) pixelRequests.push(request.url()); });
  await preservation.goto(origin, { waitUntil: 'domcontentloaded' });
  await preservation.evaluate((value) => localStorage.setItem('ncraft.pixel-studio.project.v1', value), legacyProject);
  const assertProjectPreserved = async () => assert.equal(
    await preservation.evaluate(() => localStorage.getItem('ncraft.pixel-studio.project.v1')), legacyProject,
    'legacy project bytes must never be cleared or rewritten',
  );
  await login(preservation);
  await preservation.locator('#panel-overview').waitFor({ state: 'visible' });
  await assertProjectPreserved();
  assert.equal(await preservation.locator('#panel-pixel-studio, a[href^="/demo.html"]').count(), 0);
  assert.equal(await preservation.getByRole('button', { name: /Pixel Studio/i }).count(), 0);

  await preservation.getByRole('button', { name: 'Préférences d’interface' }).click();
  const preferences = preservation.getByRole('dialog', { name: 'Préférences d’interface' });
  assert.equal(await preferences.getByText(/démo|Pixel Studio/i).count(), 0);
  const ambient = preferences.getByLabel('Ambiance lumineuse');
  assert.equal(await ambient.isChecked(), true);
  await ambient.uncheck();
  await preservation.waitForFunction(() => JSON.parse(localStorage.getItem('ncraft-live-preferences')).ambientGlow === false);
  assert.equal(await preservation.locator('.ncraft-rune-field').count(), 0, 'normal ambient preference still disables the live backdrop');
  await ambient.check();
  await preservation.waitForFunction(() => JSON.parse(localStorage.getItem('ncraft-live-preferences')).ambientGlow === true);
  assert.equal(await preservation.locator('.ncraft-rune-field').count(), 1, 'normal ambient preference still restores the live backdrop');
  await preferences.getByRole('button', { name: 'Terminé' }).click();
  await assertProjectPreserved();

  await preservation.getByRole('button', { name: /Rechercher une section ou un monde/ }).click();
  const search = preservation.getByRole('dialog', { name: 'Rechercher dans le panneau' });
  await search.getByLabel('Rechercher une section ou un monde').fill('Pixel Studio');
  await search.getByText('Aucune section correspondante.').waitFor();
  await preservation.keyboard.press('Escape');
  await nav(preservation, 'Mondes');
  await preservation.locator('#panel-worlds').waitFor({ state: 'visible' });
  await assertProjectPreserved();
  await preservation.goto(`${origin}/#pixel-studio`, { waitUntil: 'domcontentloaded' });
  await preservation.locator('#panel-worlds').waitFor({ state: 'visible' }); // Unknown same-document hashes retain the current section.
  assert.equal(await preservation.locator('#panel-pixel-studio').count(), 0);
  await assertProjectPreserved();
  await preservation.reload({ waitUntil: 'domcontentloaded' });
  await preservation.locator('#panel-overview').waitFor({ state: 'visible', timeout: 30_000 });
  await assertProjectPreserved();
  await preservation.getByRole('button', { name: 'Déconnexion', exact: true }).click();
  await preservation.locator('#panel-token').waitFor({ state: 'visible' });
  await assertProjectPreserved();
  await login(preservation);
  await assertProjectPreserved();
  for (const [name, bytes] of Object.entries(preservedDownloads)) assert.deepEqual(await readFile(path.join(downloadsDirectory, name)), bytes);
  assert.equal(unexpectedDownloads, 0);
  assert.deepEqual(pixelRequests, []);
  await preservation.context().close();
  console.log('PASS removed navigation/search/hash and legacy browser data/download preservation across preferences, reload and sessions');

  // Exercise actual recovery/error states without changing any server data.
  const degraded = await newPage();
  await login(degraded);
  await degraded.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor();
  await degraded.route('**/api/server/status', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) }));
  await degraded.locator('.nc-identity-deck h1').getByText('État du serveur indisponible', { exact: true }).waitFor({ timeout: 12_000 });
  await degraded.getByLabel('Alertes et snapshots récents').getByText('Alertes indisponibles.').waitFor();
  await degraded.getByLabel('Alertes et snapshots récents').getByText('Snapshots indisponibles.').waitFor();
  await degraded.unroute('**/api/server/status');
  await degraded.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor({ timeout: 12_000 });
  await degraded.route('**/api/server/worlds', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) }));
  await nav(degraded, 'Mondes');
  await degraded.locator('.world-manager-card').getByRole('button', { name: 'Actualiser' }).click();
  await degraded.getByText('Liste des mondes indisponible', { exact: true }).waitFor();
  assert.ok(!(await degraded.locator('.world-manager-card').first().innerText()).includes('Aucune sauvegarde enregistrée'));
  await degraded.unroute('**/api/server/worlds');
  await degraded.locator('.world-manager-card').getByRole('button', { name: 'Actualiser' }).click();
  await degraded.locator('.managed-world').first().waitFor({ timeout: 15_000 });
  await degraded.close();
  console.log('PASS unavailable status/world reads recover independently without invented empty values');

  const catalog = await newPage();
  await catalog.route('**/api/server/versions', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) }));
  await login(catalog);
  await catalog.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor();
  await catalog.getByText('Catalogue des versions indisponible.', { exact: true }).waitFor();
  await catalog.unroute('**/api/server/versions');
  const recoveredCatalog = catalog.waitForResponse(response => response.url().endsWith('/api/server/versions') && response.status() === 200);
  await catalog.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
  });
  await recoveredCatalog;
  await catalog.getByText('Catalogue des versions indisponible.', { exact: true }).waitFor({ state: 'hidden' });
  await catalog.close();
  console.log('PASS version catalog errors recover without hiding real server status');

  // A delayed periodic status must not replace a newer explicit refresh.
  // Names are altered only in this isolated browser fixture, never on the server.
  const race = await newPage();
  await login(race);
  await race.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor();
  let releaseStatus; let markStatusHeld; let markStatusDelivered;
  const statusHeld = new Promise(resolve => { markStatusHeld = resolve; });
  const statusDelivered = new Promise(resolve => { markStatusDelivered = resolve; });
  const resumeStatus = new Promise(resolve => { releaseStatus = resolve; });
  let firstStatus = true;
  await race.route('**/api/server/status', async route => {
    const old = firstStatus;
    firstStatus = false;
    try {
      const response = await route.fetch();
      const payload = await response.json();
      assert.equal(response.status(), 200);
      payload.state.activeConfig.serverName = old ? 'Ancien état du test' : 'État récent du test';
      if (old) { markStatusHeld(); await resumeStatus; }
      await route.fulfill({ response, body: JSON.stringify(payload) });
      if (old) markStatusDelivered();
    } catch (error) {
      if (old) { markStatusHeld(error); markStatusDelivered(error); }
      else throw error;
    }
  });
  const heldStatus = await Promise.race([statusHeld, delay(12_000).then(() => new Error('Timed out waiting for old status'))]);
  if (heldStatus instanceof Error) throw heldStatus;
  await nav(race, 'Opérations');
  await race.locator('.operations-view').getByRole('button', { name: 'Actualiser', exact: true }).first().click();
  await nav(race, 'Vue générale');
  await race.locator('.nc-identity-deck h1').getByText('État récent du test', { exact: true }).waitFor({ timeout: 12_000 });
  await race.evaluate(() => {
    window.oldStatusObserved = false;
    new MutationObserver(() => {
      if (document.querySelector('.nc-identity-deck h1')?.textContent?.includes('Ancien état du test')) window.oldStatusObserved = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  releaseStatus();
  const deliveredStatus = await Promise.race([statusDelivered, delay(5_000).then(() => new Error('Timed out delivering old status'))]);
  if (deliveredStatus instanceof Error) throw deliveredStatus;
  await delay(500);
  assert.equal(await race.evaluate(() => window.oldStatusObserved), false, 'an old status must never overwrite a newer response');
  assert.equal(await race.locator('.nc-identity-deck h1').innerText(), 'État récent du test');
  await race.close();
  console.log('PASS delayed status polling cannot overwrite a newer manual refresh');

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
  const mobile = await mobileContext.newPage();
  mobile.on('pageerror', error => { errors.push(error.message); console.error('PAGEERROR', error.message); });
  await mobile.goto(origin, { waitUntil: 'domcontentloaded' });
  await mobile.locator('#panel-token').fill(TOKEN);
  await mobile.getByRole('button', { name: 'Ouvrir le panneau' }).click();
  await mobile.locator('.nc-identity-deck h1').getByText('Browser Fixture', { exact: true }).waitFor({ timeout: 30_000 });
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'mobile overview must not overflow horizontally');
  const mobileMenu = mobile.getByRole('button', { name: 'Ouvrir la navigation' });
  await mobileMenu.click();
  const mobileDialog = mobile.getByRole('dialog', { name: 'Navigation' });
  assert.equal(await mobileDialog.getByText(/Pixel Studio|Démo isolée/i).count(), 0);
  assert.equal(await mobileDialog.locator('a[href^="/demo.html"]').count(), 0);
  await mobile.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'));
  await mobile.keyboard.press('Tab');
  assert.ok(await mobile.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), 'dialog keeps keyboard focus inside');
  await mobile.keyboard.press('Escape');
  await mobileDialog.waitFor({ state: 'hidden' });
  await mobile.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Ouvrir la navigation');
  await mobileMenu.click();
  await mobileDialog.getByRole('button', { name: 'Mondes', exact: true }).click();
  await mobile.locator('#panel-worlds').waitFor({ state: 'visible' });
  assert.equal(await mobile.evaluate(() => location.hash), '#worlds');
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'mobile worlds must not overflow horizontally');
  await mobile.getByRole('tab', { name: 'Mondes', exact: true }).focus();
  await mobile.keyboard.press('ArrowRight');
  await mobile.locator('#panel-diagnostics').waitFor({ state: 'visible' });
  assert.equal(await mobile.evaluate(() => location.hash), '#diagnostics');
  assert.equal(await mobile.getByRole('tab', { name: 'Diagnostics', exact: true }).getAttribute('aria-selected'), 'true');
  await mobileContext.close();
  console.log('PASS responsive reference navigation, focus dialog and hash routing on mobile');

  await nav(owner, 'Opérations');
  await owner.getByLabel('Nom de compte', { exact: true }).waitFor({ state: 'visible' });
  await createUser('browser-operator', 'operator');
  await createUser('browser-admin', 'admin');
  console.log('PASS owner login and named-account creation');

  const operator = await newPage();
  let operatorAuditRequests = 0;
  operator.on('request', request => { if (request.url().includes('/api/server/audit')) operatorAuditRequests++; });
  await login(operator, 'browser-operator', PASSWORD);
  await operator.getByText('Activité réservée', { exact: true }).waitFor();
  assert.equal(operatorAuditRequests, 0, 'operator overview must not request the admin-only audit API');
  await nav(operator, 'Déploiement');
  await operator.getByLabel('Nom du serveur', { exact: true }).waitFor({ state: 'visible' });
  await operator.waitForFunction(() => document.querySelector('input') && [...document.querySelectorAll('input')].some(x => x.value === 'Browser Fixture'), null, { timeout: 30_000 });
  assert.equal(await operator.getByLabel('XUID administrateur 1').count(), 0);
  await operator.getByText('Seuls les comptes admin ou propriétaire peuvent définir ou modifier les XUID').waitFor();
  assert.ok(!(await operator.content()).includes(XUID), 'operator DOM must not contain hidden admin XUID');
  await operator.getByLabel('Nom du serveur', { exact: true }).fill('Browser Fixture updated');
  const savePromise = operator.waitForResponse(response => response.url().endsWith('/api/server/configuration') && response.request().method() === 'POST');
  await operator.getByRole('button', { name: 'Enregistrer les réglages', exact: true }).click();
  const saveResponse = await savePromise;
  assert.equal(saveResponse.status(), 200, await saveResponse.text());
  const submitted = saveResponse.request().postDataJSON();
  assert.deepEqual(submitted.config.adminXuids, []);
  const state = JSON.parse(await readFile(path.join(data, 'state.json'), 'utf8'));
  assert.deepEqual(state.activeConfig.adminXuids, [XUID]);
  assert.equal(state.activeConfig.serverName, 'Browser Fixture updated');
  const permissions = JSON.parse(await readFile(path.join(bedrock, 'permissions.json'), 'utf8'));
  assert.equal(permissions[0].xuid, XUID);
  console.log('PASS operator real form submission preserves server-side XUID and hides it in UI');

  await operator.getByRole('button', { name: 'Aucun changement', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  let releaseWorlds; let worldsHeld;
  const waitingWorlds = new Promise(resolve => { worldsHeld = resolve; });
  const resumeWorlds = new Promise(resolve => { releaseWorlds = resolve; });
  let holdOneWorlds = true;
  await operator.route('**/api/server/worlds', async route => {
    if (!holdOneWorlds) return route.continue();
    holdOneWorlds = false;
    try {
      const response = await route.fetch(); const body = await response.text();
      assert.equal(response.status(), 200); worldsHeld(); await resumeWorlds; await route.fulfill({ response, body });
    } catch (error) { worldsHeld(error); }
  });
  await operator.getByLabel('Nom du serveur', { exact: true }).fill('Browser Fixture second update');
  const nextSave = operator.waitForResponse(response => response.url().endsWith('/api/server/configuration') && response.request().method() === 'POST');
  await operator.getByRole('button', { name: 'Enregistrer les réglages', exact: true }).click();
  assert.equal((await nextSave).status(), 200);
  const pendingWorlds = await Promise.race([waitingWorlds, delay(12_000).then(() => new Error('Timed out waiting for post-save worlds refresh'))]);
  if (pendingWorlds instanceof Error) throw pendingWorlds;
  await owner.getByLabel('Rôle de browser-operator').selectOption('viewer');
  await operator.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await operator.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  releaseWorlds();
  await delay(1000);
  assert.ok(!(await operator.content()).includes('Réponse d’une session précédente ignorée.'), 'a cancelled post-save refresh must not surface as a new-role form error');
  await nav(operator, 'Mondes');
  const viewerRefresh = operator.locator('.world-manager-card').getByRole('button', { name: 'Actualiser' });
  await viewerRefresh.waitFor();
  assert.equal(await viewerRefresh.isEnabled(), true, 'a viewer can refresh a read-only world list');
  await viewerRefresh.click();
  assert.ok(!(await operator.content()).includes(XUID), 'viewer must not receive or render XUIDs');
  await owner.getByLabel('Rôle de browser-operator').selectOption('operator');
  await operator.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await operator.locator('.live-profile small').getByText('operator', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  console.log('PASS a cancelled post-save refresh does not leak an old-session error into the new role');

  // An admin's in-flight overview audit must never reappear after demotion.
  const auditPage = await newPage();
  let releaseAudit; let markAuditHeld;
  const auditHeld = new Promise(resolve => { markAuditHeld = resolve; });
  const resumeAudit = new Promise(resolve => { releaseAudit = resolve; });
  await auditPage.route('**/api/server/audit?limit=20', async route => {
    try {
      const response = await route.fetch(); const body = await response.text();
      assert.equal(response.status(), 200); assert.ok(body.includes('panel-login'));
      markAuditHeld(); await resumeAudit;
      await route.fulfill({ response, body }).catch(() => undefined);
    } catch (error) { markAuditHeld(error); }
  });
  await login(auditPage, 'browser-admin', PASSWORD);
  const heldAudit = await Promise.race([auditHeld, delay(12_000).then(() => new Error('Timed out waiting for admin audit'))]);
  if (heldAudit instanceof Error) throw heldAudit;
  await owner.getByLabel('Rôle de browser-admin').selectOption('viewer');
  await auditPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await auditPage.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  releaseAudit();
  await auditPage.getByText('Activité réservée', { exact: true }).waitFor();
  await delay(500);
  assert.ok(!(await auditPage.content()).includes('panel-login'), 'late privileged audit must not populate a viewer overview or calendar');
  await owner.getByLabel('Rôle de browser-admin').selectOption('admin');
  await auditPage.close();
  console.log('PASS late overview audit data is discarded on role demotion');

  // A 4403 role refresh may overlap a periodic/visibility refresh. If the
  // visibility response wins, the older socket refresh is intentionally
  // aborted and must not report an error in the new role.
  const overlapping = await newPage();
  await login(overlapping, 'browser-admin', PASSWORD);
  await nav(overlapping, 'Console');
  await overlapping.getByText('CONNECTÉE', { exact: true }).waitFor({ state: 'visible' });
  let releaseAuth; let markAuthHeld;
  const authHeld = new Promise(resolve => { markAuthHeld = resolve; });
  const resumeAuth = new Promise(resolve => { releaseAuth = resolve; });
  let firstAuth = true;
  await overlapping.route('**/api/auth/status', async route => {
    if (!firstAuth) return route.continue();
    firstAuth = false;
    try {
      const response = await route.fetch(); const body = await response.text();
      assert.equal(response.status(), 200);
      markAuthHeld(); await resumeAuth;
      // A correct client may cancel this response before it can be delivered.
      await route.fulfill({ response, body }).catch(() => undefined);
    } catch (error) { markAuthHeld(error); }
  });
  await owner.getByLabel('Rôle de browser-admin').selectOption('viewer');
  const heldAuth = await Promise.race([authHeld, delay(12_000).then(() => new Error('Timed out waiting for the socket role refresh'))]);
  if (heldAuth instanceof Error) throw heldAuth;
  await overlapping.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await overlapping.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  releaseAuth();
  await delay(500);
  assert.ok(!(await overlapping.content()).includes('Permissions de session invérifiables.'), 'obsolete socket refresh must not surface an error');
  await owner.getByLabel('Rôle de browser-admin').selectOption('admin');
  await overlapping.close();
  console.log('PASS overlapping socket and visibility role refreshes ignore obsolete responses');

  const admin = await newPage();
  await login(admin, 'browser-admin', PASSWORD);
  await nav(admin, 'Déploiement');
  await admin.getByLabel('XUID administrateur 1').waitFor({ state: 'visible' });
  await admin.waitForFunction((xuid) => document.querySelector('[aria-label="XUID administrateur 1"]')?.value === xuid, XUID);
  await nav(admin, 'Console');
  await admin.getByText('CONNECTÉE', { exact: true }).waitFor({ state: 'visible' });

  let releaseHeld; let markHeld;
  const held = new Promise(resolve => { markHeld = resolve; });
  const resume = new Promise(resolve => { releaseHeld = resolve; });
  let first = true;
  await admin.route('**/api/server/status', async route => {
    if (!first) return route.continue();
    first = false;
    try {
      const response = await route.fetch(); const body = await response.text();
      assert.equal(response.status(), 200); assert.ok(body.includes(XUID), 'held response should contain admin-only field');
      markHeld(); await resume; await route.fulfill({ response, body });
    } catch (error) { markHeld(error); }
  });
  const heldResult = await Promise.race([held, delay(12_000).then(() => new Error('Timed out waiting for held status'))]);
  if (heldResult instanceof Error) throw heldResult;
  await owner.getByLabel('Rôle de browser-admin').selectOption('viewer');
  await admin.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  await admin.getByText('Le journal brut est réservé aux administrateurs.', { exact: false }).waitFor();
  releaseHeld();
  await delay(1000);
  await nav(admin, 'Déploiement');
  await admin.getByLabel('Nom du serveur', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await admin.getByLabel('XUID administrateur 1').count(), 0);
  assert.ok(!(await admin.content()).includes(XUID), 'late privileged status must not restore hidden XUID');
  assert.equal(await admin.getByLabel('Nom du serveur', { exact: true }).isDisabled(), true);
  console.log('PASS WebSocket role demotion invalidates a delayed privileged response in the browser');

  await owner.getByLabel('Rôle de browser-admin').selectOption('admin');
  await admin.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await admin.locator('.live-profile small').getByText('admin', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  await nav(admin, 'Mondes');
  await admin.locator('.managed-world button.nether-btn--danger').first().waitFor({ state: 'visible', timeout: 15_000 });
  let worldDeleteRequests = 0;
  admin.on('request', request => { if (request.method() === 'DELETE' && request.url().includes('/api/server/worlds/')) worldDeleteRequests++; });
  await admin.locator('.managed-world button.nether-btn--danger').first().click();
  await admin.getByRole('alertdialog').waitFor({ state: 'visible' });
  await owner.getByLabel('Rôle de browser-admin').selectOption('viewer');
  await admin.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await admin.locator('.live-profile small').getByText('viewer', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  await admin.getByRole('alertdialog').waitFor({ state: 'hidden', timeout: 10_000 });
  assert.equal(worldDeleteRequests, 0, 'a confirmation from the previous role must not submit');
  assert.ok((await readFile(path.join(bedrock, 'worlds', config.levelName, 'level.dat'), 'utf8')).includes('fixture'));
  console.log('PASS role change dismisses an open destructive confirmation without sending a mutation');

  await nav(operator, 'Console');
  await operator.getByText('CONNECTÉE', { exact: true }).waitFor({ state: 'visible' });
  await owner.getByLabel('Supprimer browser-operator').click();
  await owner.getByRole('button', { name: 'Supprimer et révoquer' }).click();
  await operator.locator('#panel-token').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await operator.locator('.live-profile').count(), 0);
  console.log('PASS live account revocation returns operator to login');
  assert.deepEqual(errors, [], 'no uncaught browser exceptions');
} catch (error) {
  console.error(error); process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit').catch(() => undefined);
    server.kill('SIGTERM');
    await Promise.race([exited, delay(5000)]);
    if (server.exitCode === null && server.signalCode === null) { server.kill('SIGKILL'); await exited; }
  }
  await rm(directory, { recursive: true, force: true });
}
