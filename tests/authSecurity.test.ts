import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { PanelAuthService } from '../src/auth.ts';
import { isHttpsRequest, isSameOriginRequest, requireHttpsInProduction } from '../src/security.ts';

const validToken = 'a-long-random-panel-token-for-tests-2026';

test('rejects the shipped PANEL_TOKEN placeholder and compares a configured token', () => {
  assert.throws(() => new PanelAuthService('replace-with-a-long-random-token'), /placeholder/);
  const auth = new PanelAuthService(validToken);
  assert.equal(auth.configured, true);
  assert.equal(auth.verifyPanelToken(validToken), true);
  assert.equal(auth.verifyPanelToken('wrong-token'), false);
});

test('HTTPS termination uses Host for origin checks without proxy configuration', () => {
  const previousOrigin = process.env.PANEL_ORIGIN;
  const previousTrust = process.env.PANEL_TRUST_PROXY;
  try {
    delete process.env.PANEL_ORIGIN;
    process.env.PANEL_TRUST_PROXY = 'invalid-old-value';
    const request = {
      headers: {
        host: 'panel.example.test',
        origin: 'https://panel.example.test',
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
      },
      socket: { encrypted: false },
    };
    assert.equal(isHttpsRequest(request), true);
    assert.equal(isSameOriginRequest(request), true, 'a forwarded Host is ignored');
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, origin: 'https://attacker.example' } }), false);
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, host: 'internal.local' } }), false);
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, 'x-forwarded-proto': 'https,http' } }), false);
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, 'x-forwarded-proto': 'invalid' } }), false);
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, origin: 'null', referer: 'https://panel.example.test/path' } }), false);
    assert.equal(isSameOriginRequest({ ...request, headers: { ...request.headers, origin: 'https://panel.example.test/path' } }), false);
    const { origin: _origin, ...headersWithoutOrigin } = request.headers;
    assert.equal(isSameOriginRequest({ ...request, headers: { ...headersWithoutOrigin, referer: 'https://panel.example.test/path' } }), true);
    assert.equal(isSameOriginRequest({ ...request, headers: headersWithoutOrigin }), false);
  } finally {
    if (previousOrigin === undefined) delete process.env.PANEL_ORIGIN; else process.env.PANEL_ORIGIN = previousOrigin;
    if (previousTrust === undefined) delete process.env.PANEL_TRUST_PROXY; else process.env.PANEL_TRUST_PROXY = previousTrust;
  }
});

test('valid legacy PANEL_ORIGIN remains supported; malformed or mismatched values fail closed', () => {
  const previousOrigin = process.env.PANEL_ORIGIN;
  try {
    const request = {
      headers: { host: 'internal.local', origin: 'https://panel.example.test', 'x-forwarded-proto': 'https' },
      socket: { encrypted: false },
    };
    process.env.PANEL_ORIGIN = 'https://panel.example.test';
    assert.equal(isSameOriginRequest(request), true);
    process.env.PANEL_ORIGIN = 'https://other.example';
    assert.equal(isSameOriginRequest(request), false);
    process.env.PANEL_ORIGIN = 'not-an-origin';
    assert.equal(isSameOriginRequest(request), false);
    process.env.PANEL_ORIGIN = 'http://panel.example.test';
    assert.equal(isSameOriginRequest(request), false, 'a legacy origin cannot downgrade the scheme');
  } finally {
    if (previousOrigin === undefined) delete process.env.PANEL_ORIGIN; else process.env.PANEL_ORIGIN = previousOrigin;
  }
});

test('bounds in-memory sessions by evicting the oldest active session', () => {
  const auth = new PanelAuthService(validToken);
  let firstCookie = '';
  let latestCookie = '';
  const response = {
    setHeader: (_name: string, value: string) => { latestCookie = value; },
  } as unknown as Response;
  const request = { secure: false } as Request;
  for (let index = 0; index < 4097; index += 1) {
    auth.createSession(response, request);
    if (index === 0) firstCookie = latestCookie.split(';', 1)[0] ?? '';
  }
  assert.equal(auth.isAuthenticated({ headers: { cookie: firstCookie } } as Request), false);
  assert.equal(auth.isAuthenticated({ headers: { cookie: latestCookie.split(';', 1)[0] } } as Request), true);
});

test('production rejects plain HTTP but accepts a request recognized as HTTPS', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    let status = 0;
    let body = '';
    let nextCalled = false;
    const response = {
      status(code: number) { status = code; return this; },
      type() { return this; },
      send(value: string) { body = value; return this; },
    } as unknown as Response;
    requireHttpsInProduction({ secure: false } as Request, response, () => { nextCalled = true; });
    assert.equal(status, 400);
    assert.match(body, /HTTPS requis/);
    assert.equal(nextCalled, false);

    requireHttpsInProduction({ headers: {}, socket: { encrypted: true } } as unknown as Request, response, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    nextCalled = false;
    requireHttpsInProduction({ headers: { 'x-forwarded-proto': 'https' }, socket: { encrypted: false } } as unknown as Request, response, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    nextCalled = false;
    requireHttpsInProduction({ headers: { 'x-forwarded-proto': 'https,http' } } as unknown as Request, response, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test('sessions expire after twelve hours even if a cookie is still presented', () => {
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    const auth = new PanelAuthService(validToken);
    let cookie = '';
    const response = { setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response;
    const request = { headers: {}, secure: false } as unknown as Request;
    auth.createSession(response, request);
    const withCookie = { headers: { cookie } } as unknown as Request;
    clock += 12 * 60 * 60 * 1000 - 1;
    assert.equal(auth.isAuthenticated(withCookie), true);
    clock += 1;
    assert.equal(auth.isAuthenticated(withCookie), false);
  } finally {
    Date.now = realNow;
  }
});

test('production session cookies are Secure even when created behind HTTP internally', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const auth = new PanelAuthService(validToken);
    let cookie = '';
    const response = {
      setHeader: (_name: string, value: string) => { cookie = value; },
    } as unknown as Response;
    const request = {
      secure: false,
      headers: {},
      get: () => undefined,
    } as unknown as Request;
    auth.createSession(response, request);
    assert.match(cookie, /; Secure$/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
