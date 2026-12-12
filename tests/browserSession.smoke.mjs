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
  for (const name of ['index.html', 'demo.html', 'vite.config.ts', 'package.json', 'src', 'public', 'scripts', 'node_modules']) {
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
    await page.locator('.live-sidebar-nav').getByRole('button', { name, exact: true }).click();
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
  await nav(owner, 'Opérations');
  await owner.getByLabel('Nom de compte', { exact: true }).waitFor({ state: 'visible' });
  await createUser('browser-operator', 'operator');
  await createUser('browser-admin', 'admin');
  console.log('PASS owner login and named-account creation');

  const operator = await newPage();
  await login(operator, 'browser-operator', PASSWORD);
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
  await owner.getByLabel('Rôle de browser-operator').selectOption('operator');
  await operator.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await operator.locator('.live-profile small').getByText('operator', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  console.log('PASS a cancelled post-save refresh does not leak an old-session error into the new role');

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
