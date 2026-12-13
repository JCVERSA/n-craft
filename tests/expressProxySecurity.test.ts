import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import os from 'node:os';
import test from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import { PanelAuthService } from '../src/auth.ts';
import { attachConsoleWebSocket, type BedrockConsole } from '../src/bedrock/console.ts';
import { createAuthRouter } from '../src/routes/auth.routes.ts';
import { StateStore } from '../src/state.ts';
import { requireHttpsInProduction, requireSameOrigin } from '../src/security.ts';

test('external HTTPS needs no proxy settings and retains authentication, origin and WebSocket checks', async (context) => {
  const oldEnv = process.env.NODE_ENV;
  const oldOrigin = process.env.PANEL_ORIGIN;
  const oldTrust = process.env.PANEL_TRUST_PROXY;
  process.env.NODE_ENV = 'production';
  delete process.env.PANEL_ORIGIN;
  process.env.PANEL_TRUST_PROXY = 'invalid-legacy-value';
  context.after(() => {
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    if (oldOrigin === undefined) delete process.env.PANEL_ORIGIN; else process.env.PANEL_ORIGIN = oldOrigin;
    if (oldTrust === undefined) delete process.env.PANEL_TRUST_PROXY; else process.env.PANEL_TRUST_PROXY = oldTrust;
  });

  const token = 'express-https-proxy-security-owner-token-at-least-thirty-two-bytes';
  const auth = new PanelAuthService(token);
  const app = express();
  assert.equal(app.get('trust proxy'), false, 'forwarded client IPs do not become Express client IPs');
  app.use(requireHttpsInProduction);
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(auth));
  app.post('/protected', auth.requireAuthentication(), requireSameOrigin, (_request, response) => response.json({ ok: true }));
  const server = createServer(app);
  class Stub extends EventEmitter { getRecentLines() { return []; } }
  const gateway = attachConsoleWebSocket(server, auth, new Stub() as unknown as BedrockConsole, new StateStore(os.tmpdir()), () => false);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await gateway.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const port = address.port;
  const good = { host: 'panel.example.test', origin: 'https://panel.example.test', 'x-forwarded-proto': 'https' };
  const post = (route: string, headers: Record<string, string>, body: unknown = {}) => new Promise<{ status: number; cookie?: string }>((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1', port, path: route, method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    }, (response) => {
      response.resume();
      response.once('end', () => resolve({ status: response.statusCode ?? 0, cookie: response.headers['set-cookie']?.[0] }));
    });
    request.once('error', reject);
    request.end(JSON.stringify(body));
  });

  assert.equal((await post('/api/auth/login', { host: good.host, origin: good.origin }, { token })).status, 400);
  assert.equal((await post('/api/auth/login', { ...good, 'x-forwarded-proto': 'https,http' }, { token })).status, 400);
  assert.equal((await post('/api/auth/login', { ...good, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example' }, { token })).status, 403);
  const login = await post('/api/auth/login', good, { token });
  assert.equal(login.status, 200);
  assert.match(login.cookie ?? '', /; HttpOnly; SameSite=Strict;.*; Secure$/);
  const cookie = login.cookie!.split(';', 1)[0]!;
  assert.equal((await post('/protected', good)).status, 401);
  assert.equal((await post('/protected', { ...good, cookie })).status, 200);
  assert.equal((await post('/protected', { ...good, cookie, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example' })).status, 403);
  assert.equal((await post('/protected', { ...good, cookie, 'x-forwarded-host': 'attacker.example' })).status, 200);

  const url = `ws://127.0.0.1:${port}/api/server/console`;
  const rejected = async (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    socket.once('open', () => { socket.close(); reject(new Error('Unexpected WebSocket upgrade.')); });
    socket.once('error', reject);
  });
  assert.equal(await rejected(good), 401);
  assert.equal(await rejected({ ...good, cookie, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example' }), 403);
  assert.equal(await rejected({ ...good, cookie, 'x-forwarded-proto': 'https,http' }), 403);
  const accepted = new WebSocket(url, { headers: { ...good, cookie } });
  const snapshot = once(accepted, 'message');
  await once(accepted, 'open');
  assert.equal(JSON.parse((await snapshot)[0].toString()).type, 'snapshot');
  const closed = once(accepted, 'close');
  accepted.close(); await closed;

  // X-Forwarded-For is not trusted for rate-limit identity, even if varied by a client.
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    assert.equal((await post('/api/auth/login', { ...good, 'x-forwarded-for': `198.51.100.${attempt}` }, { token: 'wrong' })).status, 401);
  }
  assert.equal((await post('/api/auth/login', { ...good, 'x-forwarded-for': '198.51.100.200' }, { token: 'wrong' })).status, 429);
});
