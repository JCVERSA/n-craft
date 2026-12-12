import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { PanelAuthService, type PanelPrincipal } from '../src/auth.ts';
import { DeployPipeline } from '../src/bedrock/deployPipeline.ts';
import { writeBedrockConfiguration } from '../src/bedrock/configWriter.ts';
import { WorldManager } from '../src/bedrock/worldManager.ts';
import { createServerRouter, type ServerRouteDependencies } from '../src/routes/server.routes.ts';
import { StateStore } from '../src/state.ts';
import type { DeployConfiguration, SystemPreflight } from '../src/types/backend.ts';

const config: DeployConfiguration = {
  version: '1.21.131.1', serverName: 'Background test', levelName: 'active_world', gamemode: 'survival', difficulty: 'normal',
  maxPlayers: 10, adminXuids: ['2535412894129841'], seed: '123', viewDistance: 10, allowCheats: false, eulaAccepted: true,
};

function cookieFor(auth: PanelAuthService, principal: PanelPrincipal): string {
  let cookie = '';
  auth.createSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';', 1)[0]!; } } as unknown as Response,
    { headers: {} } as Request, principal);
  return cookie;
}

test('a real background deployment prevents HTTP configuration or world metadata races', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncraft-background-config-'));
  const dataDirectory = path.join(directory, 'data');
  const serverDirectory = path.join(directory, 'bedrock', 'server');
  let releasePreflight!: (value: SystemPreflight) => void;
  let markPreflightStarted!: () => void;
  const preflightStarted = new Promise<void>((resolve) => { markPreflightStarted = resolve; });
  const preflight = new Promise<SystemPreflight>((resolve) => { releasePreflight = resolve; });
  let pipeline: DeployPipeline | null = null;
  let server: ReturnType<ReturnType<typeof express>['listen']> | null = null;
  try {
    await mkdir(serverDirectory, { recursive: true });
    await writeFile(path.join(serverDirectory, 'bedrock_server'), 'isolated fixture; never executed');
    await writeBedrockConfiguration(serverDirectory, config);
    const state = new StateStore(dataDirectory); await state.initialize(); await state.setActiveConfig(config);
    const worlds = new WorldManager(dataDirectory, serverDirectory);
    await worlds.initialize(config); await worlds.ensureActiveWorld(config);
    const activeWorld = worlds.findByVersionAndFolder(config.version, config.levelName); assert.ok(activeWorld);
    const fakeConsole = Object.assign(new EventEmitter(), {
      isRunning: false, isReady: false, pid: null,
      stop: async () => undefined,
      start: async () => { throw new Error('The fixture must never execute a Bedrock binary.'); },
    }) as unknown as ConstructorParameters<typeof DeployPipeline>[1];
    const inspector = { async inspect() { markPreflightStarted(); return preflight; } } as unknown as ConstructorParameters<typeof DeployPipeline>[2];
    pipeline = new DeployPipeline(state, fakeConsole, inspector, dataDirectory, serverDirectory, () => undefined, undefined, worlds);
    const auth = new PanelAuthService('background-config-owner-token-at-least-thirty-two-bytes', dataDirectory);
    await auth.initialize();
    await auth.createUser('background-operator', 'background-operator-password', 'operator');
    await auth.createUser('background-admin', 'background-administrator-password', 'admin');
    const operator = (await auth.authenticate({ username: 'background-operator', password: 'background-operator-password' }))!;
    const admin = (await auth.authenticate({ username: 'background-admin', password: 'background-administrator-password' }))!;
    const dependencies = {
      auth, state, worldManager: worlds, pipeline, bedrockConsole: fakeConsole,
      catalog: { allowedVersionIds: () => new Set([config.version]) },
      audit: { async record() {}, list: () => [] },
    } as unknown as ServerRouteDependencies;
    const app = express(); app.use(express.json()); app.use('/api/server', createServerRouter(dependencies));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const send = (endpoint: string, method: string, body: unknown, cookie: string) => fetch(`${origin}/api/server/${endpoint}`, {
      method, headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const operatorCookie = cookieFor(auth, operator), adminCookie = cookieFor(auth, admin);
    const manifestBefore = await readFile(worlds.manifestPath, 'utf8');
    const permissionsBefore = await readFile(path.join(serverDirectory, 'permissions.json'), 'utf8');

    pipeline.start(config);
    await preflightStarted;
    assert.equal(pipeline.isRunning, true);
    const hidden = { ...config, adminXuids: [], maxPlayers: 20 };
    assert.equal((await send('deploy', 'POST', { config: hidden, world: { mode: 'new', name: 'Must not be created' } }, operatorCookie)).status, 409);
    assert.equal((await send('configuration', 'POST', { config: hidden }, operatorCookie)).status, 409);
    assert.equal((await send(`worlds/${activeWorld.id}`, 'PATCH', { configuration: hidden }, operatorCookie)).status, 409);
    assert.equal((await send(`worlds/${activeWorld.id}`, 'DELETE', { confirmName: activeWorld.name }, adminCookie)).status, 409);
    assert.equal((await send('access/admins', 'PUT', { adminXuids: ['2535412894129863'] }, adminCookie)).status, 409);
    assert.equal(await readFile(worlds.manifestPath, 'utf8'), manifestBefore, 'rejected requests must not modify the world manifest');
    assert.equal(await readFile(path.join(serverDirectory, 'permissions.json'), 'utf8'), permissionsBefore);
    assert.deepEqual(state.getSnapshot().activeConfig?.adminXuids, config.adminXuids);
  } finally {
    // Aborting before resolving preflight ensures the real pipeline cannot
    // download artifacts or execute the fixture binary.
    const shuttingDown = pipeline?.shutdown();
    releasePreflight({} as SystemPreflight);
    if (shuttingDown) await shuttingDown;
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
