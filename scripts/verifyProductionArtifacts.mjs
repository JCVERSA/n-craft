import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Complements the live module-graph guard: check the emitted frontend too, so a
// second HTML entry or recognizable removed-feature bundle is not published.
// These signatures are a tripwire, not a proof against renamed/inline mocks.
const removedFeatureMarker = /pixel[-_ ]studio|pixelStudio|PIXEL_STUDIO|src\/demo\/|mockPanelData|panelSimulationCore|usePanelSimulation|DemoLoginView|Simulated Login/i;

export async function verifyProductionFrontend(directory) {
  const files = [];
  async function visit(relative = '') {
    for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.push(name.split(path.sep).join('/'));
      else throw new Error(`Unexpected non-file frontend artifact: ${name}`);
    }
  }
  await visit();
  const htmlFiles = files.filter((file) => file.endsWith('.html'));
  if (htmlFiles.length !== 1 || htmlFiles[0] !== 'index.html') {
    throw new Error(`Expected only the live index.html entry; found: ${htmlFiles.join(', ') || 'none'}`);
  }
  if (!files.some((file) => file.endsWith('.js'))) throw new Error('Production frontend has no JavaScript bundle.');

  for (const name of files) {
    if (/(?:^|\/)(?:demo(?:\.|\/)|pixel[-_]?studio)/i.test(name)) {
      throw new Error(`Removed feature artifact: ${name}`);
    }
    if (!/\.(?:html|[cm]?js|css|map)$/i.test(name)) continue;
    const contents = await readFile(path.join(directory, name), 'utf8');
    if (removedFeatureMarker.test(contents)) throw new Error(`Removed feature marker in frontend artifact: ${name}`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await verifyProductionFrontend(path.resolve('dist'));
  console.log('Production frontend artifact check passed.');
}
