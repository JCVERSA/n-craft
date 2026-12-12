import path from 'node:path';
import type { Plugin } from 'vite';

// These are the simulation entry points in the pinned ncrafto source. The
// existing demo is allowed to use them, but the live application is not.
const referenceSimulationNames = new Set([
  'mockpaneldata',
  'panelsimulationcore',
  'usepanelsimulation',
  'demologinview',
]);

function forbiddenLiveModule(moduleId: string, projectDirectory: string): string | null {
  // Vite adds queries to some resolved module IDs (for example, ?raw).
  const fileName = moduleId.split('?')[0];
  if (!path.isAbsolute(fileName)) return null;

  const relativeToSource = path.relative(path.join(projectDirectory, 'src'), fileName);
  if (
    relativeToSource === '..' ||
    relativeToSource.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToSource)
  ) return null;

  const parts = relativeToSource.split(path.sep);
  const baseName = path.basename(fileName).replace(/\.[cm]?[jt]sx?$/i, '').toLowerCase();
  if (parts[0]?.toLowerCase() !== 'demo' && !referenceSimulationNames.has(baseName)) return null;
  return path.relative(projectDirectory, fileName).split(path.sep).join('/');
}

/**
 * Check the resolved production module graph, including lazy imports, from the
 * live HTML entry. A separately built demo may exist temporarily, but none of
 * its modules or the reference's known simulator entry points may be reached
 * by the live entry. This is a tripwire, not a substitute for reviewing copied
 * components for inline or renamed mock behavior.
 */
export function liveFrontendBoundary(projectDirectory: string, liveHtmlEntry: string): Plugin {
  const root = path.resolve(projectDirectory);
  const entry = path.resolve(liveHtmlEntry);

  return {
    name: 'ncraft-live-frontend-boundary',
    apply: 'build',
    generateBundle() {
      const entryInfo = this.getModuleInfo(entry);
      if (!entryInfo?.isEntry) {
        this.error('Cannot verify the live frontend boundary: the configured HTML entry was not built.');
      }

      const pending = [entry];
      const visited = new Set<string>();
      const forbidden = new Set<string>();
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (visited.has(id)) continue;
        visited.add(id);

        const blocked = forbiddenLiveModule(id, root);
        if (blocked) forbidden.add(blocked);

        const info = this.getModuleInfo(id);
        if (info) pending.push(...info.importedIds, ...info.dynamicallyImportedIds);
      }

      if (forbidden.size > 0) {
        this.error(`The live frontend must not import demo or reference simulation modules:\n${[...forbidden].sort().join('\n')}`);
      }
    },
  };
}
