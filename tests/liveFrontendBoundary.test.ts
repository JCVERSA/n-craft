import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { build, resolveConfig } from 'vite';
import { liveFrontendBoundary } from '../scripts/liveFrontendBoundary.ts';

async function makeFixture(t: TestContext, overrides: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-frontend-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    'index.html': '<!doctype html><html><body><script type="module" src="/src/main.js"></script></body></html>',
    'demo.html': '<!doctype html><html><body><script type="module" src="/src/demo/main.js"></script></body></html>',
    'src/main.js': "import { value } from './live.js'; document.body.textContent = value;",
    'src/live.js': "export const value = 'live';",
    'src/demo/main.js': "import '../data/mockPanelData.js'; document.body.dataset.demo = 'true';",
    'src/data/mockPanelData.js': "globalThis.demoData = 'simulated';",
    ...overrides,
  };
  await Promise.all(Object.entries(files).map(async ([name, content]) => {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }));
  return root;
}

async function buildFixture(root: string, includeLiveEntry = true) {
  const input: Record<string, string> = { demo: path.join(root, 'demo.html') };
  if (includeLiveEntry) input.panel = path.join(root, 'index.html');
  return build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [liveFrontendBoundary(root, path.join(root, 'index.html'))],
    build: { write: false, minify: false, rollupOptions: { input } },
  });
}

test('the production Vite configuration registers the live frontend boundary', async () => {
  const config = await resolveConfig({ configFile: path.resolve('vite.config.ts') }, 'build', 'production');
  assert.ok(config.plugins.some((plugin) => plugin.name === 'ncraft-live-frontend-boundary'));
  const input = config.build.rollupOptions.input;
  assert.ok(input && typeof input === 'object' && !Array.isArray(input));
  assert.equal(input.panel, path.resolve('index.html'));
  assert.deepEqual(Object.keys(input), ['panel'], 'only the authenticated panel is a production entry');
});

test('live build allows an independent demo and handles a cyclic live module graph', async (t) => {
  const root = await makeFixture(t, {
    'src/live.js': "import './cycle.js'; export const value = 'live';",
    'src/cycle.js': "import './live.js';",
  });
  await assert.doesNotReject(buildFixture(root));
});

test('live build rejects a direct demo import even if the demo is also an entry', async (t) => {
  const root = await makeFixture(t, {
    'src/main.js': "import './demo/unsafe.js';",
    'src/demo/unsafe.js': 'globalThis.unsafe = true;',
  });
  await assert.rejects(buildFixture(root), /live frontend must not import demo or reference simulation modules:[\s\S]*src\/demo\/unsafe\.js/);
});

test('live build rejects transitive and dynamically imported demo modules', async (t) => {
  const root = await makeFixture(t, {
    'src/main.js': "import './feature.js';",
    'src/feature.js': "void import('./demo/lazy.js');",
    'src/demo/lazy.js': 'globalThis.unsafe = true;',
  });
  await assert.rejects(buildFixture(root), /src\/demo\/lazy\.js/);
});

test('live build rejects demo resources with Vite query suffixes', async (t) => {
  const root = await makeFixture(t, {
    'src/main.js': "import text from './demo/data.txt?raw'; document.body.textContent = text;",
    'src/demo/data.txt': 'simulated',
  });
  await assert.rejects(buildFixture(root), /src\/demo\/data\.txt/);
});

test('live build rejects the known reference simulator modules outside the demo directory', async (t) => {
  for (const name of ['mockPanelData', 'panelSimulationCore', 'usePanelSimulation', 'DemoLoginView']) {
    await t.test(name, async (subtest) => {
      const root = await makeFixture(subtest, {
        'src/main.js': "import './features/adapter.js';",
        'src/features/adapter.js': `import './${name}.js';`,
        [`src/features/${name}.js`]: 'globalThis.unsafe = true;',
      });
      await assert.rejects(buildFixture(root), new RegExp(`src/features/${name}\\.js`));
    });
  }
});

test('build fails closed if its configured live HTML entry is missing', async (t) => {
  const root = await makeFixture(t);
  await assert.rejects(buildFixture(root, false), /Cannot verify the live frontend boundary: the configured HTML entry was not built/);
});
