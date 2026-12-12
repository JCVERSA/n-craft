import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import { RuntimeSettingsCommittedError } from '../src/runtimeSettings.ts';

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let header = '';
  auth.createSession({ setHeader(_name: string, value: string) { header = value; } } as unknown as Response,
    { headers: {}, secure: false } as unknown as Request, principal);
  return header.split(';', 1)[0];
}

test('settings routes enforce RBAC and same origin before any writer runs', async (context) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ncraft-settings-rbac-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new PanelAuthService('settings-route-test-token-with-more-than-32-bytes', dir);
  await auth.initialize();
  for (const role of ['viewer', 'operator', 'admin'] as const) await auth.createUser(`settings-${role}`, `settings-${role}-password-long`, role);
  const principals = await Promise.all((['viewer', 'operator', 'admin'] as const).map(async (role) =>
    (await auth.authenticate({ username: `settings-${role}`, password: `settings-${role}-password-long` }))!));
  const [viewer, operator, admin] = principals.map((principal) => cookieFor(auth, principal));
  let runtimeWrites = 0; let advancedWrites = 0; let failAudit = false;
  let changed = true; let failReadback = false; let failCleanupAfterCommit = false;
  const serverDirectory = path.join(dir, 'server');
  await mkdir(serverDirectory);
  await writeFile(path.join(serverDirectory, 'server.properties'), 'tick-distance=4\n');
  const auditEvents: string[] = [];
  const dependencies = {
    auth,
    state: { getSnapshot: () => { if (failReadback) throw new Error('state unavailable'); return { activeConfig: { version: '1.21.130.4' } }; } },
    scheduler: { getSnapshot: () => ({ enabled: true, time: '04:00', timeZone: 'Africa/Douala', warningMinutes: 5 }) },
    tunnelProvider: 'portwarp',
    pipeline: { serverDirectoryPath: serverDirectory, async saveAdvancedSettings() { advancedWrites += 1; return { changed, backupName: changed ? 'server.properties.ncraft-backup-fixture' : null }; } },
    runtimeSettings: {
      async getSnapshot() { if (failReadback) throw new Error('store unavailable'); return { active: {}, stored: {}, externallyConfigured: [], conflicts: [], editable: true, error: null }; },
      async update() { runtimeWrites += 1; if (failCleanupAfterCommit) throw new RuntimeSettingsCommittedError(); return changed; },
    },
    audit: { async record(_principal: unknown, action: string) { if (failAudit) throw new Error('audit unavailable'); auditEvents.push(action); } },
  } as unknown as ServerRouteDependencies;
  const app = express(); app.use(express.json()); app.use('/api/server', createServerRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (route: string, cookie: string) => fetch(`${origin}/api/server/settings/${route}`, { headers: { cookie } });
  const put = (route: string, cookie: string, requestOrigin = origin) => fetch(`${origin}/api/server/settings/${route}`, {
    method: 'PUT', headers: { cookie, origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify(route === 'runtime' ? { provider: 'playit' } : { tickDistance: 6 }),
  });
  assert.equal((await get('runtime', viewer)).status, 403);
  assert.equal((await get('runtime', operator)).status, 403);
  assert.equal((await get('runtime', admin)).status, 200);
  assert.equal((await get('bedrock-advanced', viewer)).status, 200);
  assert.equal((await put('runtime', viewer)).status, 403);
  assert.equal((await put('runtime', operator)).status, 403);
  assert.equal((await put('runtime', admin, 'https://wrong.invalid')).status, 403);
  assert.equal(runtimeWrites, 0);
  const saved = await put('runtime', admin); assert.equal(saved.status, 200);
  assert.equal((await saved.json() as { restartRequired: boolean }).restartRequired, true);
  assert.equal(runtimeWrites, 1);
  assert.equal((await put('bedrock-advanced', viewer)).status, 403);
  assert.equal((await put('bedrock-advanced', operator, 'https://wrong.invalid')).status, 403);
  assert.equal(advancedWrites, 0);
  const advancedSaved = await put('bedrock-advanced', operator);
  assert.equal(advancedSaved.status, 200);
  const advancedResult = await advancedSaved.json() as { changed: boolean; backupName: string | null; auditRecorded: boolean | null; readbackWarning: string | null };
  assert.equal(advancedResult.changed, true);
  assert.equal(advancedResult.backupName, 'server.properties.ncraft-backup-fixture');
  assert.equal(advancedResult.auditRecorded, true);
  assert.equal(advancedResult.readbackWarning, null);
  assert.equal(advancedWrites, 1);
  assert.deepEqual(auditEvents.sort(), ['bedrock-advanced-settings-updated', 'runtime-settings-updated']);
  failAudit = true;
  const runtimeWithoutAudit = await put('runtime', admin);
  assert.equal(runtimeWithoutAudit.status, 200);
  assert.equal((await runtimeWithoutAudit.json() as { auditRecorded: boolean }).auditRecorded, false);
  const advancedWithoutAudit = await put('bedrock-advanced', operator);
  assert.equal(advancedWithoutAudit.status, 200);
  assert.equal((await advancedWithoutAudit.json() as { auditRecorded: boolean }).auditRecorded, false);
  assert.equal(runtimeWrites, 2); assert.equal(advancedWrites, 2);

  failAudit = false; changed = false;
  for (const [route, cookie] of [['runtime', admin], ['bedrock-advanced', operator]]) {
    const noChange = await put(route, cookie);
    assert.equal(noChange.status, 200);
    const body = await noChange.json() as { changed: boolean; auditRecorded: boolean | null; backupName?: string | null };
    assert.equal(body.changed, false); assert.equal(body.auditRecorded, null);
    if (route === 'bedrock-advanced') assert.equal(body.backupName, null);
  }
  assert.equal(auditEvents.length, 2, 'no-op does not claim or write an audit event');

  changed = true; failReadback = true;
  for (const [route, cookie] of [['runtime', admin], ['bedrock-advanced', operator]]) {
    const readbackFailed = await put(route, cookie);
    assert.equal(readbackFailed.status, 200, 'persisted writes are not reported as failures');
    const body = await readbackFailed.json() as { changed: boolean; auditRecorded: boolean; settings: unknown; readbackWarning: string | null; backupName?: string | null };
    assert.equal(body.changed, true); assert.equal(body.auditRecorded, true); assert.equal(body.settings, null);
    assert.match(body.readbackWarning ?? '', /relecture est indisponible/);
    if (route === 'bedrock-advanced') assert.equal(body.backupName, 'server.properties.ncraft-backup-fixture');
  }
  failReadback = false; failCleanupAfterCommit = true;
  const cleanupFailed = await put('runtime', admin);
  assert.equal(cleanupFailed.status, 200);
  const cleanupBody = await cleanupFailed.json() as { changed: boolean; auditRecorded: boolean; persistenceWarning: string | null };
  assert.equal(cleanupBody.changed, true); assert.equal(cleanupBody.auditRecorded, true);
  assert.match(cleanupBody.persistenceWarning ?? '', /enregistrés.*nettoyage/i);

  await rm(path.join(serverDirectory, 'server.properties'));
  const unavailable = await put('bedrock-advanced', operator);
  const unavailableBody = await unavailable.json() as { changed: boolean; settings: { available: boolean }; readbackWarning: string | null };
  assert.equal(unavailable.status, 200); assert.equal(unavailableBody.changed, true);
  assert.equal(unavailableBody.settings.available, false);
  assert.match(unavailableBody.readbackWarning ?? '', /relecture est indisponible/);
});
