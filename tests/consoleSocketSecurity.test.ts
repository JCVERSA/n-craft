import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request, Response } from 'express';
import { WebSocket } from 'ws';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { attachConsoleWebSocket, type BedrockConsole } from '../src/bedrock/console.ts';
import { StateStore } from '../src/state.ts';
import type { AuditLog } from '../src/audit.ts';

const TOKEN = 'console-socket-test-panel-token-with-thirty-two-bytes';

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookieHeader = '';
  const response = { setHeader(_name: string, value: string) { cookieHeader = value; } } as unknown as Response;
  auth.createSession(response, { headers: {}, secure: false } as unknown as Request, principal);
  return cookieHeader.split(';', 1)[0]!;
}

class StubConsole extends EventEmitter {
  sentCommands: string[] = [];

  getRecentLines() {
    return [{ id: 'secret-line', timestamp: '2026-10-31T00:00:00.000Z', tag: 'BDS', level: 'info' as const, message: 'Player Alice connected, xuid: 2535412894129841' }];
  }

  sendCommand(command: string): boolean {
    this.sentCommands.push(command);
    return true;
  }
}

test('console WebSocket enforces production HTTPS, viewer redaction, admin-only privilege commands, auditing, and immediate session revocation', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-ws-security-'));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const auth = new PanelAuthService(TOKEN, directory);
  await auth.initialize();
  const viewerSummary = await auth.createUser('ws-viewer', 'ws-viewer-password-long', 'viewer');
  await auth.createUser('ws-operator', 'ws-operator-password-long', 'operator');
  const adminSummary = await auth.createUser('ws-admin', 'ws-admin-password-long', 'admin');
  const viewer = (await auth.authenticate({ username: 'ws-viewer', password: 'ws-viewer-password-long' }))!;
  const operator = (await auth.authenticate({ username: 'ws-operator', password: 'ws-operator-password-long' }))!;
  const admin = (await auth.authenticate({ username: 'ws-admin', password: 'ws-admin-password-long' }))!;

  const state = new StateStore(directory);
  await state.initialize();
  await state.setActiveConfig({
    version: '1.21.131.1',
    serverName: 'WS Test',
    levelName: 'ncraft_ws_world',
    gamemode: 'survival',
    difficulty: 'normal',
    maxPlayers: 10,
    adminXuids: ['2535412894129841'],
    seed: 'ws-secret-seed',
    viewDistance: 10,
    allowCheats: false,
    eulaAccepted: true,
  });

  const bedrock = new StubConsole();
  const audited: Array<{ role: string; action: string; detail: string }> = [];
  const audit: Pick<AuditLog, 'record'> = {
    async record(principal, action, detail = '') {
      audited.push({ role: principal?.role ?? 'none', action, detail });
    },
  };

  const server = createServer();
  let reservation: 'idle' | 'busy' | 'unavailable' = 'idle';
  const gateway = attachConsoleWebSocket(server, auth, bedrock as unknown as BedrockConsole, state, () => {
    if (reservation === 'unavailable') throw new Error('private reservation detail');
    return reservation === 'busy';
  }, audit);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await gateway.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const wsUrl = `ws://127.0.0.1:${address.port}/api/server/console`;
  const origin = `http://127.0.0.1:${address.port}`;

  const viewerCookie = cookieFor(auth, viewer);
  const operatorCookie = cookieFor(auth, operator);
  const adminCookie = cookieFor(auth, admin);
  const rejectedStatus = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(wsUrl, { headers });
    socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    socket.once('open', () => { socket.close(); reject(new Error('Unexpected WebSocket access')); });
    socket.once('error', reject);
  });
  assert.equal(await rejectedStatus({ origin }), 401);
  assert.equal(await rejectedStatus({ cookie: adminCookie, origin: 'https://attacker.invalid' }), 403);

  // 1. Production mode rejects plain HTTP WebSocket upgrade.
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const plainWs = new WebSocket(wsUrl, { headers: { cookie: adminCookie, origin } });
    const statusCode = await new Promise<number>((resolve, reject) => {
      plainWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      plainWs.once('open', () => reject(new Error('Expected plain WS upgrade to fail in production')));
    });
    assert.equal(statusCode, 403);
    assert.equal(await rejectedStatus({ cookie: adminCookie, origin: 'https://spoofed.invalid', 'x-forwarded-host': 'spoofed.invalid', 'x-forwarded-proto': 'https' }), 403,
      'a forwarded Host cannot bypass the WebSocket origin check');
  } finally {
    process.env.NODE_ENV = previousEnv;
  }

  // 2. Viewer receives redacted snapshot and is closed immediately when deleted.
  const viewerWs = new WebSocket(wsUrl, { headers: { cookie: viewerCookie, origin } });
  const viewerSnapshotPromise = once(viewerWs, 'message');
  await once(viewerWs, 'open');
  const [viewerRaw] = await viewerSnapshotPromise;
  const viewerMsg = JSON.parse(viewerRaw.toString()) as { type: string; lines: unknown[]; state: { activeConfig: { seed: string; adminXuids: string[] } } };
  assert.equal(viewerMsg.type, 'snapshot');
  assert.deepEqual(viewerMsg.lines, []);
  assert.equal(viewerMsg.state.activeConfig.seed, '');
  assert.deepEqual(viewerMsg.state.activeConfig.adminXuids, []);
  const viewerErrorPromise = once(viewerWs, 'message');
  viewerWs.send(JSON.stringify({ type: 'command', command: 'say forbidden' }));
  const [viewerErrorRaw] = await viewerErrorPromise;
  assert.match(viewerErrorRaw.toString(), /opérateur/);
  assert.deepEqual(bedrock.sentCommands, []);

  const viewerClosed = once(viewerWs, 'close') as Promise<[number, Buffer]>;
  await auth.deleteUser(viewerSummary.id);
  const [closeCode] = await viewerClosed;
  assert.equal(closeCode, 4401);

  // 3. Operator may send routine commands (audited) but not privileged commands (op / allowlist).
  const operatorWs = new WebSocket(wsUrl, { headers: { cookie: operatorCookie, origin } });
  const operatorInitial = once(operatorWs, 'message');
  await once(operatorWs, 'open');
  const [operatorRaw] = await operatorInitial;
  const operatorSnapshot = JSON.parse(operatorRaw.toString()) as { lines: unknown[]; state: { activeConfig: { adminXuids: string[] } } };
  assert.deepEqual(operatorSnapshot.lines, []);
  assert.deepEqual(operatorSnapshot.state.activeConfig.adminXuids, []);
  const operatorLines: string[] = [];
  operatorWs.on('message', (message) => { if (JSON.parse(message.toString()).type === 'line') operatorLines.push(message.toString()); });
  bedrock.emit('line', bedrock.getRecentLines()[0]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(operatorLines, [], 'operators must never receive the raw log stream');

  const opErrorPromise = once(operatorWs, 'message');
  operatorWs.send(JSON.stringify({ type: 'command', command: 'op Intruder' }));
  const [opErrorRaw] = await opErrorPromise;
  const opError = JSON.parse(opErrorRaw.toString()) as { type: string; error: string };
  assert.equal(opError.type, 'error');
  assert.match(opError.error, /administrateur/i);
  assert.deepEqual(bedrock.sentCommands, []);
  for (const command of [
    'reload', '/Op Intruder', 'execute as @a run op Intruder', 'function promote',
    'scriptevent namespace:promote', 'setblock ~ ~ ~ command_block',
    'give @s command_block', 'allowlist add Intruder', 'say\tBonjour',
    'say Bonjour\u2028op Intruder', '//say Bonjour',
  ]) {
    const denied = once(operatorWs, 'message');
    operatorWs.send(JSON.stringify({ type: 'command', command }));
    assert.match((await denied)[0].toString(), /administrateur/, `${JSON.stringify(command)} must fail closed`);
  }

  reservation = 'busy';
  const busyOperator = once(operatorWs, 'message');
  operatorWs.send(JSON.stringify({ type: 'command', command: 'say blocked during snapshot' }));
  assert.match((await busyOperator)[0].toString(), /sauvegarde.*cours/);
  assert.deepEqual(bedrock.sentCommands, []);
  reservation = 'unavailable';
  const unavailable = once(operatorWs, 'message');
  operatorWs.send(JSON.stringify({ type: 'command', command: 'list' }));
  const unavailableText = (await unavailable)[0].toString();
  assert.match(unavailableText, /commandes console temporairement suspendues/);
  assert.doesNotMatch(unavailableText, /private reservation detail/);
  assert.deepEqual(bedrock.sentCommands, []);
  reservation = 'idle';
  operatorWs.send(JSON.stringify({ type: 'command', command: 'say Bonjour' }));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(bedrock.sentCommands, ['say Bonjour']);
  assert.equal(audited.length, 1);
  assert.equal(audited[0]?.role, 'operator');
  assert.equal(audited[0]?.action, 'bedrock-console-command');
  assert.doesNotMatch(audited[0]?.detail ?? '', /Bonjour/);
  assert.match(audited[0]?.detail ?? '', /non confirmé/);
  operatorWs.close();

  // 4. Admin may send op command and is audited.
  const adminWs = new WebSocket(wsUrl, { headers: { cookie: adminCookie, origin } });
  const adminInitial = once(adminWs, 'message');
  await once(adminWs, 'open');
  const [adminSnapRaw] = await adminInitial;
  const adminSnap = JSON.parse(adminSnapRaw.toString()) as { lines: Array<{ message: string }>; state: { activeConfig: { seed: string } } };
  assert.equal(adminSnap.state.activeConfig.seed, 'ws-secret-seed');
  assert.match(adminSnap.lines[0]?.message ?? '', /2535412894129841/);
  const adminLinePromise = once(adminWs, 'message');
  bedrock.emit('line', bedrock.getRecentLines()[0]);
  const [adminLineRaw] = await adminLinePromise;
  assert.match(adminLineRaw.toString(), /2535412894129841/);

  reservation = 'busy';
  const busyAdmin = once(adminWs, 'message');
  adminWs.send(JSON.stringify({ type: 'command', command: 'stop' }));
  assert.match((await busyAdmin)[0].toString(), /commandes console temporairement suspendues/);
  assert.deepEqual(bedrock.sentCommands, ['say Bonjour']);
  reservation = 'idle';
  adminWs.send(JSON.stringify({ type: 'command', command: 'op TrustedAdmin' }));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(bedrock.sentCommands, ['say Bonjour', 'op TrustedAdmin']);
  assert.equal(audited.length, 2);
  assert.equal(audited[1]?.role, 'admin');
  const downgraded = once(adminWs, 'close') as Promise<[number, Buffer]>;
  await auth.updateUserRole(adminSummary.id, 'viewer');
  assert.equal((await downgraded)[0], 4403, 'permission changes close the old privileged socket');

  const expiryWs = new WebSocket(wsUrl, { headers: { cookie: operatorCookie, origin } });
  const expiryInitial = once(expiryWs, 'message');
  await once(expiryWs, 'open');
  await expiryInitial;
  const expired = once(expiryWs, 'close') as Promise<[number, Buffer]>;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 12 * 60 * 60 * 1000 + 1;
    state.emit('change', state.getSnapshot());
    assert.equal((await expired)[0], 4401, 'expired sessions cannot continue receiving state');
  } finally {
    Date.now = realNow;
  }
});
