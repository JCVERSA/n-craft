import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { ChatbotAuthCacheStore, CHATBOT_AUTHFLOW_USERNAME } from '../src/bedrock/chatbot/authCache.ts';

const require = createRequire(import.meta.url);

// These overrides cross upstream-declared major ranges. Exercise the actual
// interfaces N-Craft loads on both supported Node versions, without a provider.
test('MSAL CommonJS and ESM both generate v4 GUIDs with the scoped UUID override', async () => {
  const commonJs = require('@azure/msal-node') as typeof import('@azure/msal-node');
  const esm = await import('@azure/msal-node');
  for (const msal of [commonJs, esm]) {
    const guid = new msal.CryptoProvider().createNewGuid();
    assert.match(guid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    const app = new msal.PublicClientApplication({ auth: { clientId: 'offline-test-client' } });
    const serialized = app.getTokenCache().serialize();
    assert.doesNotThrow(() => app.getTokenCache().deserialize(serialized));
  }
});

test('actual Prismarine live device-code and refresh flow uses the private chatbot cache offline', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-dependency-auth-'));
  const store = new ChatbotAuthCacheStore(root);
  const previousFetch = globalThis.fetch;
  const requests: string[] = [];
  try {
    await store.initialize();
    store.setWritesAllowed(true);
    const { Authflow, Titles } = require('prismarine-auth') as {
      Authflow: new(username: string, cache: typeof store.factory, options: Record<string, unknown>) => {
        msa: {
          authDeviceCode(callback: (response: { user_code: string }) => void): Promise<{ accessToken: string }>;
          refreshTokens(): Promise<unknown>;
          verifyTokens(): Promise<boolean>;
          getAccessToken(): Promise<{ token: string } | undefined>;
        };
      };
      Titles: { MinecraftNintendoSwitch: string };
    };
    const flow = new Authflow(CHATBOT_AUTHFLOW_USERNAME, store.factory, {
      flow: 'live', authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo',
    });
    const endpoints = (require('prismarine-auth/src/common/Constants') as {
      Endpoints: { live: { deviceCodeRequest: string; tokenRequest: string } };
    }).Endpoints.live;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = new URLSearchParams(String(init?.body ?? ''));
      if (url === endpoints.deviceCodeRequest) {
        requests.push('device');
        return Response.json({ user_code: 'FIXTURE', verification_uri: 'https://www.microsoft.com/link', device_code: 'fixture-device', expires_in: 600, interval: 0 });
      }
      if (url.startsWith(`${endpoints.tokenRequest}?`) && body.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        requests.push('device-token');
        return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 600_000 });
      }
      if (url === endpoints.tokenRequest && body.get('grant_type') === 'refresh_token') {
        requests.push('refresh');
        return Response.json({ access_token: 'fixture-refreshed', refresh_token: 'fixture-refresh-2', expires_in: 600_000 });
      }
      throw new Error(`Unexpected offline authentication request: ${url}`);
    }) as typeof fetch;

    let code = '';
    const token = await flow.msa.authDeviceCode((response) => { code = response.user_code; });
    assert.equal(code, 'FIXTURE');
    assert.equal(token.accessToken, 'fixture-access');
    // Prismarine's live manager does not await its cache update.
    const deadline = Date.now() + 3_000;
    while (!(await flow.msa.getAccessToken())?.token) {
      if (Date.now() >= deadline) throw new Error('Fixture token was not cached.');
      await delay(10);
    }
    assert.equal(await flow.msa.verifyTokens(), true);
    await flow.msa.refreshTokens();
    while ((await flow.msa.getAccessToken())?.token !== 'fixture-refreshed') {
      if (Date.now() >= deadline) throw new Error('Refreshed fixture token was not cached.');
      await delay(10);
    }
    assert.deepEqual(requests, ['device', 'device-token', 'refresh']);
  } finally {
    globalThis.fetch = previousFetch;
    store.setWritesAllowed(false);
    await rm(root, { recursive: true, force: true });
  }
});

test('native build-tool override can verify and extract a benign fixture archive offline', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-dependency-cmake-'));
  const previousFetch = globalThis.fetch;
  try {
    const source = path.join(root, 'source');
    const destination = path.join(root, 'destination');
    const rejected = path.join(root, 'rejected');
    await Promise.all([mkdir(source), mkdir(destination), mkdir(rejected)]);
    await writeFile(path.join(source, 'node.h'), '/* isolated fixture */\n');
    const archivePath = path.join(root, 'fixture.tgz');
    const tar = require('tar') as { c(options: Record<string, unknown>, paths: string[]): Promise<void> };
    await tar.c({ cwd: source, gzip: true, file: archivePath }, ['node.h']);
    const archive = await readFile(archivePath);
    const digest = createHash('sha256').update(archive).digest('hex');
    const Downloader = require('cmake-js/lib/downloader') as new() => {
      downloadTgz(url: string, options: Record<string, unknown>): Promise<string>;
    };
    const downloader = new Downloader();
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(String(input), 'https://fixture.invalid/headers.tgz');
      return new Response(archive, { status: 200 });
    }) as typeof fetch;
    const url = 'https://fixture.invalid/headers.tgz';
    assert.equal(await downloader.downloadTgz(url, { cwd: destination, hash: 'sha256', sum: digest }), digest);
    assert.equal(await readFile(path.join(destination, 'node.h'), 'utf8'), '/* isolated fixture */\n');
    await assert.rejects(downloader.downloadTgz(url, { cwd: rejected, hash: 'sha256', sum: 'incorrect' }), /mismatch/);
    await assert.rejects(readFile(path.join(rejected, 'node.h')), { code: 'ENOENT' });
  } finally {
    globalThis.fetch = previousFetch;
    await rm(root, { recursive: true, force: true });
  }
});
