import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import os from 'node:os';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { WebSocket } from 'ws';
import { PanelAuthService } from '../src/auth.ts';
import { attachConsoleWebSocket, type BedrockConsole } from '../src/bedrock/console.ts';
import { StateStore } from '../src/state.ts';
import {
  explicitProxyPeerTrust, parseProxyTrust, requireHttpsInProduction, requireSameOrigin, type ProxyTrustFunction,
} from '../src/security.ts';

test('Express HTTP and WebSocket use the actual trusted peer, not spoofed forwarding headers', async (context) => {
  const oldEnv = process.env.NODE_ENV;
  const oldOrigin = process.env.PANEL_ORIGIN;
  process.env.NODE_ENV = 'production';
  process.env.PANEL_ORIGIN = 'https://panel.example.test';
  context.after(() => {
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    if (oldOrigin === undefined) delete process.env.PANEL_ORIGIN; else process.env.PANEL_ORIGIN = oldOrigin;
  });

  const app = express();
  app.set('trust proxy', explicitProxyPeerTrust(parseProxyTrust('127.0.0.1/32')));
  const trust = app.get('trust proxy fn') as ProxyTrustFunction;
  assert.equal(trust('127.0.0.1', 0), true);
  assert.equal(trust('127.0.0.2', 0), false);
  const hopApp = express();
  hopApp.set('trust proxy', explicitProxyPeerTrust(parseProxyTrust('1')));
  assert.equal((hopApp.get('trust proxy fn') as ProxyTrustFunction)('127.0.0.1', 0), false,
    'legacy hop counts do not trust even a loopback peer');

  const auth = new PanelAuthService('express-proxy-security-owner-token-at-least-thirty-two-bytes');
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request);
  app.use(requireHttpsInProduction);
  app.post('/protected', requireSameOrigin, (_request, response) => response.json({ ok: true }));
  const server = createServer(app);
  class Stub extends EventEmitter { getRecentLines() { return []; } }
  const gateway = attachConsoleWebSocket(server, auth, new Stub() as unknown as BedrockConsole, new StateStore(os.tmpdir()), () => false, undefined, trust);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await gateway.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const port = address.port;
  const expectedHeaders = { origin: 'https://panel.example.test', 'x-forwarded-host': 'panel.example.test', 'x-forwarded-proto': 'https' };
  const post = (localAddress: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path: '/protected', method: 'POST', localAddress, headers }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode ?? 0));
    });
    request.once('error', reject);
    request.end();
  });

  assert.equal(await post('127.0.0.1', expectedHeaders), 200, 'explicitly trusted loopback proxy works');
  assert.equal(await post('127.0.0.2', expectedHeaders), 400, 'an untrusted peer cannot claim HTTPS');
  assert.equal(await post('127.0.0.1', { ...expectedHeaders, origin: 'https://attacker.example' }), 403);
  assert.equal(await post('127.0.0.1', { ...expectedHeaders, 'x-forwarded-proto': 'https,http' }), 400);
  assert.equal(await post('127.0.0.1', { ...expectedHeaders, 'x-forwarded-host': 'attacker.example,panel.example.test' }), 403);

  const url = `ws://127.0.0.1:${port}/api/server/console`;
  const connect = (localAddress: string, headers: Record<string, string>) => new WebSocket(url, { localAddress, headers: { ...headers, cookie } });
  const accepted = connect('127.0.0.1', expectedHeaders);
  const snapshot = once(accepted, 'message');
  await once(accepted, 'open');
  assert.equal(JSON.parse((await snapshot)[0].toString()).type, 'snapshot');
  const closed = once(accepted, 'close');
  accepted.close(); await closed;
  const rejected = async (localAddress: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const socket = connect(localAddress, headers);
    socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    socket.once('open', () => { socket.close(); reject(new Error('Unexpected WebSocket upgrade.')); });
    socket.once('error', reject);
  });
  assert.equal(await rejected('127.0.0.2', expectedHeaders), 403);
  assert.equal(await rejected('127.0.0.1', { ...expectedHeaders, 'x-forwarded-proto': 'https,http' }), 403);
  assert.equal(await rejected('127.0.0.1', { ...expectedHeaders, origin: 'https://attacker.example' }), 403);

  // In development, a direct untrusted HTTP peer still cannot forge the
  // expected origin through forwarded headers, and a real direct origin works.
  process.env.NODE_ENV = 'development';
  delete process.env.PANEL_ORIGIN;
  assert.equal(await post('127.0.0.2', { ...expectedHeaders, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example' }), 403);
  assert.equal(await post('127.0.0.2', { ...expectedHeaders, origin: `http://127.0.0.1:${port}` }), 200);
});
