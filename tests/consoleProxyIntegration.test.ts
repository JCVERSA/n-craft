import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import os from 'node:os';
import test from 'node:test';
import type { Request, Response } from 'express';
import { WebSocket } from 'ws';
import { PanelAuthService } from '../src/auth.ts';
import { attachConsoleWebSocket, type BedrockConsole } from '../src/bedrock/console.ts';
import { StateStore } from '../src/state.ts';

test('production WebSocket accepts forwarded HTTPS only from its configured peer', async (context) => {
  const previousEnv = process.env.NODE_ENV;
  const previousOrigin = process.env.PANEL_ORIGIN;
  process.env.NODE_ENV = 'production';
  process.env.PANEL_ORIGIN = 'https://panel.example.test';
  context.after(() => {
    if (previousEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousEnv;
    if (previousOrigin === undefined) delete process.env.PANEL_ORIGIN; else process.env.PANEL_ORIGIN = previousOrigin;
  });
  const auth = new PanelAuthService('isolated-websocket-proxy-token-at-least-32-bytes');
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request);
  class Stub extends EventEmitter { getRecentLines() { return []; } }
  const server = createServer();
  const gateway = attachConsoleWebSocket(server, auth, new Stub() as unknown as BedrockConsole, new StateStore(os.tmpdir()), () => false, undefined,
    (address, hop) => address === '127.0.0.1' && hop === 0);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  context.after(async () => {
    await gateway.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `ws://127.0.0.1:${address.port}/api/server/console`;
  const headers = { cookie, origin: 'https://panel.example.test', 'x-forwarded-host': 'panel.example.test', 'x-forwarded-proto': 'https' };
  const socket = new WebSocket(url, { headers });
  const snapshot = once(socket, 'message');
  await once(socket, 'open');
  assert.equal(JSON.parse((await snapshot)[0].toString()).type, 'snapshot');
  socket.close();
  await once(socket, 'close');

  const ambiguous = new WebSocket(url, { headers: { ...headers, 'x-forwarded-proto': 'https,http' } });
  const status = await new Promise<number>((resolve, reject) => {
    ambiguous.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    ambiguous.once('open', () => reject(new Error('Ambiguous forwarded protocol was accepted.')));
    ambiguous.once('error', reject);
  });
  assert.equal(status, 403);
});
