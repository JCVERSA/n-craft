import assert from 'node:assert/strict';
import os from 'node:os';
import test, { type TestContext } from 'node:test';
import { ApiError, advanceSessionEpoch, apiPath, apiRequest, captureSessionGuard, isInterruptedRequest, onSessionUnauthorized } from '../src/api/client.ts';
import { createPanelUser, listPanelUsers, login, logout, parseAuthStatus, restoreSession } from '../src/api/auth.ts';
import { consoleWebSocketUrl, parseConsoleMessage } from '../src/api/console.ts';
import { parsePlayerList, parseRestartResult, parseResumePreflight, parseStatusResponse, parseWorldList, parseWorldSwitchRecoveryResult, parseWorldSwitchResult } from '../src/api/contracts.ts';
import { permissionsForSession } from '../src/api/permissions.ts';
import { StateStore } from '../src/state.ts';
import type { AuthStatus } from '../src/types/backend.ts';

function mockFetch(context: TestContext, handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler as typeof fetch;
  context.after(() => { globalThis.fetch = previous; });
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const kind = (expected: string) => (error: unknown) => error instanceof ApiError && error.kind === expected;

test('client confines requests to the same-origin API and validates successful JSON', async (context) => {
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  mockFetch(context, async (input, init) => { calls.push({ input, init }); return json({ value: 42 }); });
  assert.deepEqual(await apiRequest('/server/status?x=1', { parse: (value) => {
    assert.ok(value && typeof value === 'object' && 'value' in value);
    return value;
  } }), { value: 42 });
  assert.equal(calls[0]?.input, '/api/server/status?x=1');
  assert.equal(calls[0]?.init?.credentials, 'same-origin');
  assert.equal(calls[0]?.init?.cache, 'no-store');
  assert.equal(calls[0]?.init?.redirect, 'error');
  assert.equal(apiPath('/api/auth/status'), '/api/auth/status');
  for (const path of ['https://outside.invalid/api', '//outside.invalid/api', '/../outside', '/%2e%2e/outside', '/api/x#fragment', '/\\outside']) {
    assert.throws(() => apiPath(path), kind('invalid-request'));
  }
});

test('a final-operation request rejects 202 even when its JSON claims success', async (context) => {
  mockFetch(context, async () => json({ restarted: true }, 202));
  await assert.rejects(apiRequest('/server/restart', { method: 'POST', body: '{}', expectedStatus: 200 }), kind('invalid-response'));
});

test('restart and world-preflight contracts reject accepted, incomplete or contradictory results', () => {
  const state = new StateStore(os.tmpdir()).getSnapshot();
  state.server.status = 'running';
  state.server.pid = 123;
  assert.equal(parseRestartResult({ restarted: true, state }).state.server.pid, 123);
  for (const value of [{ accepted: true, state }, { restarted: true, state: { ...state, server: { ...state.server, status: 'starting' } } }, { restarted: true, state: { ...state, server: { ...state.server, pid: null } } }, { restarted: true, state: { ...state, server: { ...state.server, pid: 1.5 } } }]) {
    assert.throws(() => parseRestartResult(value));
  }
  const valid = { world: { id: '1', name: 'World', version: '1.21.1' }, validated: true, loaded: false, mode: 'validation-only' };
  assert.deepEqual(parseResumePreflight(valid), valid);
  assert.throws(() => parseResumePreflight({ ...valid, loaded: true }));
  assert.throws(() => parseResumePreflight({ ...valid, mode: 'switched' }));
  const switched = { world: valid.world, configurationApplied: true, startupConfirmed: true, worldIdentityVerified: false };
  assert.deepEqual(parseWorldSwitchResult(switched), { world: valid.world });
  for (const bad of [{ ...switched, startupConfirmed: false }, { ...switched, worldIdentityVerified: true }, { accepted: true, world: valid.world }]) {
    assert.throws(() => parseWorldSwitchResult(bad));
  }
  assert.deepEqual(parseWorldSwitchRecoveryResult({ recovered: true, serverStarted: false }), { recovered: true, serverStarted: false });
  assert.throws(() => parseWorldSwitchRecoveryResult({ recovered: true, serverStarted: true }));
});

test('client preserves binary upload bodies and does not invent a JSON content type', async (context) => {
  const body = new Blob([new Uint8Array([0, 255, 7])], { type: 'application/octet-stream' });
  let sent: RequestInit | undefined;
  mockFetch(context, async (_input, init) => { sent = init; return json({ imported: true }, 201); });
  await apiRequest('/server/worlds/import?fileName=test.zip', {
    method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: null,
  });
  assert.equal(sent?.body, body);
  assert.equal(new Headers(sent?.headers).get('content-type'), 'application/octet-stream');
  assert.equal(sent?.credentials, 'same-origin');
});

test('client distinguishes unauthorized, forbidden, HTTP, network and invalid JSON responses', async (context) => {
  let response: () => Promise<Response> = async () => json({ error: 'private internal detail' }, 401);
  mockFetch(context, async () => response());
  let expirations = 0;
  const unsubscribe = onSessionUnauthorized(() => { expirations += 1; });
  context.after(unsubscribe);

  await assert.rejects(apiRequest('/server/status'), kind('unauthorized'));
  assert.equal(expirations, 1);
  await assert.rejects(apiRequest('/auth/login', { suppressUnauthorized: true }), kind('unauthorized'));
  assert.equal(expirations, 1, 'failed login does not expire another session');
  response = async () => json({ error: 'internal permission detail' }, 403);
  await assert.rejects(apiRequest('/server/status'), (error: unknown) => kind('forbidden')(error) && !(error as Error).message.includes('internal permission'));
  assert.equal(expirations, 1, '403 is not an expired session');
  response = async () => json({ error: 'private /server/path' }, 500);
  await assert.rejects(apiRequest('/server/status'), (error: unknown) => kind('http')(error) && !(error as Error).message.includes('/server/path'));
  response = async () => { throw new Error('private network detail'); };
  await assert.rejects(apiRequest('/server/status'), (error: unknown) => kind('network')(error) && !(error as Error).message.includes('private'));
  response = async () => new Response('<html>not json</html>', { status: 200 });
  await assert.rejects(apiRequest('/server/status'), kind('invalid-response'));
  response = async () => new Response('', { status: 200 });
  await assert.rejects(apiRequest('/server/status'), kind('invalid-response'));
  response = async () => json({ unexpected: true });
  await assert.rejects(apiRequest('/auth/status', { parse: parseAuthStatus }), kind('invalid-response'));
  response = async () => new Response('{}', { status: 200, headers: { 'content-length': String(9 * 1024 * 1024) } });
  await assert.rejects(apiRequest('/server/status'), kind('invalid-response'));
  response = async () => new Response(null, { status: 204 });
  assert.equal(await apiRequest('/server/status'), undefined);
});

test('timeouts and caller cancellation are distinct; write timeouts warn about uncertain outcomes', async (context) => {
  mockFetch(context, async (_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) reject(new Error('aborted'));
    else signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  await assert.rejects(apiRequest('/server/status', { timeoutMs: 10 }), kind('timeout'));
  await assert.rejects(apiRequest('/server/start', { method: 'POST', body: '{}', timeoutMs: 10 }),
    (error: unknown) => kind('timeout')(error) && /peut encore être en cours/.test((error as Error).message));
  const controller = new AbortController();
  const pending = apiRequest('/server/status', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, kind('aborted'));
});

test('session guards invalidate delayed confirmations and classify interrupted requests', () => {
  const beforeRoleChange = captureSessionGuard();
  assert.equal(beforeRoleChange(), true);
  advanceSessionEpoch();
  assert.equal(beforeRoleChange(), false);
  assert.equal(captureSessionGuard()(), true);
  assert.equal(isInterruptedRequest(new ApiError('old', 0, 'aborted')), true);
  assert.equal(isInterruptedRequest(new ApiError('expired', 401)), true);
  assert.equal(isInterruptedRequest(new ApiError('forbidden', 403)), false);
  assert.equal(isInterruptedRequest(new Error('other failure')), false);
});

test('late responses from an earlier session cannot expire or populate a newer session', async (context) => {
  let finish!: (response: Response) => void;
  mockFetch(context, async () => new Promise<Response>((resolve) => { finish = resolve; }));
  let expirations = 0;
  const unsubscribe = onSessionUnauthorized(() => { expirations += 1; });
  context.after(unsubscribe);
  const pending = apiRequest('/server/status');
  advanceSessionEpoch();
  finish(json({ error: 'expired' }, 401));
  await assert.rejects(pending, kind('aborted'));
  assert.equal(expirations, 0);
});

test('late successes, network failures, and malformed bodies from an old role are all ignored', async (context) => {
  let resolveFetch!: (response: Response) => void;
  let rejectFetch!: (error: Error) => void;
  mockFetch(context, async () => new Promise<Response>((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; }));

  const oldSuccess = apiRequest('/server/status');
  advanceSessionEpoch();
  resolveFetch(json({ secret: 'old privileged response' }));
  await assert.rejects(oldSuccess, kind('aborted'));

  const oldNetworkFailure = apiRequest('/server/status');
  advanceSessionEpoch();
  rejectFetch(new Error('old network failure'));
  await assert.rejects(oldNetworkFailure, kind('aborted'));

  let bodyController!: ReadableStreamDefaultController<Uint8Array>;
  let markReading!: () => void;
  const reading = new Promise<void>((resolve) => { markReading = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { bodyController = controller; },
    pull() { markReading(); },
  });
  const oldMalformedBody = apiRequest('/server/status');
  resolveFetch(new Response(stream, { status: 200 }));
  await reading;
  advanceSessionEpoch();
  bodyController.enqueue(new TextEncoder().encode('{not-json'));
  bodyController.close();
  await assert.rejects(oldMalformedBody, kind('aborted'));
});

test('auth client posts credentials only, restores the server principal and confirms logout', async (context) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const statuses = [
    json({ authenticated: true, username: 'operator1', role: 'operator' }),
    json({ configured: true, authenticated: true, username: 'operator1', role: 'operator' }),
    json({ configured: true, authenticated: true, username: 'operator1', role: 'operator' }),
    json({ authenticated: false }),
  ];
  mockFetch(context, async (input, init) => { calls.push({ url: String(input), init }); return statuses.shift()!; });
  const result = await login({ kind: 'account', username: 'operator1', password: 'test-password-not-stored' });
  assert.equal(result.role, 'operator');
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { username: 'operator1', password: 'test-password-not-stored' });
  assert.equal(new Headers(calls[0]?.init?.headers).get('content-type'), 'application/json');
  assert.equal(calls[1]?.url, '/api/auth/status');
  assert.equal((await restoreSession()).authenticated, true);
  await logout();
  assert.equal(calls[3]?.url, '/api/auth/logout');
});

test('auth status and account response validation reject forged principals or password hashes', async (context) => {
  for (const invalid of [
    { configured: true, authenticated: true, role: 'superuser', username: 'someone' },
    { configured: false, authenticated: true, role: 'owner', username: 'owner' },
    { configured: true, authenticated: false, role: 'owner', username: 'owner' },
    { authenticated: true, role: 'owner', username: 'owner' },
  ]) assert.throws(() => parseAuthStatus(invalid));
  let payload: unknown = { users: [{ id: '1', username: 'alice', role: 'viewer', createdAt: '2026-01-01T00:00:00.000Z', passwordHash: 'must-not-appear' }] };
  mockFetch(context, async () => json(payload));
  await assert.rejects(listPanelUsers(), kind('invalid-response'));
  payload = { user: { id: '1', username: 'alice', role: 'owner', createdAt: '2026-01-01T00:00:00.000Z' } };
  await assert.rejects(createPanelUser({ username: 'alice', password: 'test-long-password', role: 'viewer' }), kind('invalid-response'));
});

test('presentation permissions use only an authenticated server-derived role', () => {
  assert.equal(permissionsForSession(null).canRead, false);
  assert.equal(permissionsForSession({ configured: true, authenticated: false, role: 'owner', username: 'owner' }).canAdmin, false);
  assert.equal(permissionsForSession({ configured: true, authenticated: true, role: 'viewer', username: 'v' }).canOperate, false);
  assert.equal(permissionsForSession({ configured: true, authenticated: true, role: 'operator', username: 'o' }).canViewRawConsole, false);
  assert.equal(permissionsForSession({ configured: true, authenticated: true, role: 'admin', username: 'a' }).canManageAccounts, false);
  assert.equal(permissionsForSession({ configured: true, authenticated: true, role: 'owner', username: 'owner' }).canManageAccounts, true);
  assert.equal(permissionsForSession({ configured: true, authenticated: true, role: 'superuser', username: 'x' } as unknown as AuthStatus).canAdmin, false);
});

test('socket URL and messages are same-origin and reject malformed or simulated state', () => {
  assert.equal(consoleWebSocketUrl({ protocol: 'https:', host: 'panel.example:8443' }), 'wss://panel.example:8443/api/server/console');
  assert.equal(consoleWebSocketUrl({ protocol: 'http:', host: 'localhost:3000' }), 'ws://localhost:3000/api/server/console');
  assert.throws(() => consoleWebSocketUrl({ protocol: 'file:', host: 'host' }));
  assert.throws(() => consoleWebSocketUrl({ protocol: 'https:', host: 'user@host' }));
  const state = new StateStore(os.tmpdir()).getSnapshot();
  assert.equal(parseConsoleMessage({ type: 'snapshot', lines: [], state }).type, 'snapshot');
  assert.equal(parseConsoleMessage({ type: 'error', error: 'Not ready.' }).type, 'error');
  assert.throws(() => parseConsoleMessage({ type: 'snapshot', lines: [], state: { server: { status: 'running' } } }));
  assert.throws(() => parseConsoleMessage({ type: 'line', line: { id: '1', message: 'missing fields' } }));
  assert.throws(() => parseConsoleMessage({ type: 'command-executed', success: true }));
  assert.throws(() => parseStatusResponse({ state: {} }));
  assert.throws(() => parseWorldList({ worlds: [null] }));
  assert.throws(() => parsePlayerList({ players: [], admins: ['valid', 10] }));
});
