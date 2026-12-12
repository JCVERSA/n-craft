import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { PanelAuthService } from '../src/auth.ts';
import { createAuthRouter } from '../src/routes/auth.routes.ts';

const TOKEN = 'isolated-auth-api-owner-token-at-least-32-bytes';

test('real auth routes enforce CSRF, owner-only accounts, live roles, logout and revocation', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-auth-api-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const auth = new PanelAuthService(TOKEN, directory);
  await auth.initialize();
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(auth));
  app.get('/api/secure-admin', auth.requireRole('admin'), (_request, response) => response.json({ allowed: true }));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (route: string, method = 'GET', body?: unknown, cookie?: string, requestOrigin: string | null = origin) => {
    const headers: Record<string, string> = {};
    if (requestOrigin !== null) headers.origin = requestOrigin;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${origin}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const readStatus = async (cookie?: string) => {
    const response = await request('/api/auth/status', 'GET', undefined, cookie);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return response.json() as Promise<Record<string, unknown>>;
  };
  const signIn = async (credentials: unknown) => {
    const response = await request('/api/auth/login', 'POST', credentials);
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie'); assert.ok(cookie);
    return { cookie: cookie.split(';', 1)[0]!, setCookie: cookie, principal: await response.json() as Record<string, unknown> };
  };

  assert.deepEqual(await readStatus(), { configured: true, authenticated: false, role: null, username: null });
  assert.equal((await request('/api/secure-admin')).status, 401);
  assert.equal((await request('/api/auth/login', 'POST', { token: TOKEN }, undefined, null)).status, 403);
  assert.equal((await request('/api/auth/login', 'POST', { token: TOKEN }, undefined, 'https://attacker.invalid')).status, 403);
  const forged = await request('/api/auth/login', 'POST', { token: 'wrong', role: 'owner' });
  assert.equal(forged.status, 401);
  assert.deepEqual(await forged.json(), { error: 'Identifiants invalides.' });

  const owner = await signIn({ token: TOKEN, role: 'viewer' });
  assert.equal(owner.principal.role, 'owner');
  assert.match(owner.setCookie, /HttpOnly/);
  assert.match(owner.setCookie, /SameSite=Strict/);
  assert.match(owner.setCookie, /Max-Age=43200/);
  assert.equal((await readStatus(owner.cookie)).role, 'owner');
  const create = (body: unknown, cookie = owner.cookie, requestOrigin: string | null = origin) => request('/api/auth/users', 'POST', body, cookie, requestOrigin);
  assert.equal((await create({ username: 'alice', password: 'too-short', role: 'viewer' })).status, 400);
  assert.equal((await create({ username: 'alice', password: 'long-test-password', role: 'owner' })).status, 400);
  assert.equal((await create({ username: 'alice', password: 'long-test-password', role: 'viewer' }, owner.cookie, 'https://attacker.invalid')).status, 403);
  const createdResponse = await create({ username: 'alice', password: 'long-test-password', role: 'viewer' });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json() as { user: { id: string; role: string; passwordHash?: string; salt?: string } };
  assert.equal(created.user.role, 'viewer');
  assert.equal(created.user.passwordHash, undefined);
  assert.equal(created.user.salt, undefined);
  const persisted = await readFile(path.join(directory, 'panel-users.json'), 'utf8');
  assert.equal(persisted.includes('long-test-password'), false);

  const viewer = await signIn({ username: 'alice', password: 'long-test-password', role: 'admin' });
  assert.equal(viewer.principal.role, 'viewer', 'the login body cannot select its own role');
  assert.equal((await request('/api/secure-admin', 'GET', undefined, viewer.cookie)).status, 403);
  assert.equal((await request('/api/auth/users', 'GET', undefined, viewer.cookie)).status, 403);
  assert.equal((await create({ username: 'evil', password: 'long-test-password', role: 'admin' }, viewer.cookie)).status, 403);

  const userRoute = `/api/auth/users/${encodeURIComponent(created.user.id)}`;
  assert.equal((await request(userRoute, 'PATCH', { role: 'owner' }, owner.cookie)).status, 400);
  assert.equal((await request(userRoute, 'PATCH', { role: 'admin' }, owner.cookie, 'https://attacker.invalid')).status, 403);
  assert.equal((await request(userRoute, 'PATCH', { role: 'admin' }, owner.cookie)).status, 200);
  assert.equal((await readStatus(viewer.cookie)).role, 'admin', 'server role changes apply to active sessions');
  assert.equal((await request('/api/secure-admin', 'GET', undefined, viewer.cookie)).status, 200);
  assert.equal((await request(userRoute, 'DELETE', {}, owner.cookie)).status, 200);
  assert.deepEqual(await readStatus(viewer.cookie), { configured: true, authenticated: false, role: null, username: null });
  assert.equal((await request('/api/secure-admin', 'GET', undefined, viewer.cookie)).status, 401);

  assert.equal((await request('/api/auth/logout', 'POST', {}, owner.cookie, null)).status, 403);
  const logoutResponse = await request('/api/auth/logout', 'POST', {}, owner.cookie);
  assert.equal(logoutResponse.status, 200);
  assert.match(logoutResponse.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal((await readStatus(owner.cookie)).authenticated, false);
});

test('authentication errors are generic and login attempts are rate limited', async (context) => {
  const auth = new PanelAuthService(TOKEN); // Intentionally has no account storage.
  const app = express(); app.use(express.json()); app.use('/api/auth', createAuthRouter(auth));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (route: string, body: unknown, cookie?: string) => fetch(`${origin}${route}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  const loginResponse = await post('/api/auth/login', { token: TOKEN });
  const cookie = loginResponse.headers.get('set-cookie')?.split(';', 1)[0]; assert.ok(cookie);
  const storageFailure = await post('/api/auth/users', { username: 'alice', password: 'long-test-password', role: 'viewer' }, cookie);
  assert.equal(storageFailure.status, 500);
  assert.deepEqual(await storageFailure.json(), { error: 'Impossible de modifier les comptes du panneau.' });

  for (let index = 0; index < 10; index += 1) {
    const response = await post('/api/auth/login', { token: 'wrong' });
    assert.equal(response.status, 401);
  }
  assert.equal((await post('/api/auth/login', { token: 'wrong' })).status, 429);
});
