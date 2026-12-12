import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  Download,
  Edit3,
  FolderArchive,
  Package,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PanelSimulation } from '../state/usePanelSimulation.ts';
import { canToggleBedrockPack, formatBytes, formatTimestamp } from '../state/panelSimulationCore.ts';
import type { Difficulty, GameMode, ManagedWorld } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import {
  getDrawerPreset,
  getFadePreset,
  getInteractiveButtonProps,
} from '../motion/motionPresets.ts';
import { NEBULA_LAYOUT_IDS } from '../motion/motionTokens.ts';
import { BdsVersionBadge } from '../components/BdsVersionBadge.tsx';
import { ConnectedTabs } from '../components/ConnectedTabs.tsx';
import { CopyableEndpoint } from '../components/CopyableEndpoint.tsx';
import { useDialogs } from '../components/DialogProvider.tsx';
import { GlideSelect } from '../components/GlideSelect.tsx';
import { NebulaEmptyState } from '../components/NebulaEmptyState.tsx';
import { PageHeader } from '../components/PageHeader.tsx';
import { RubberSegment } from '../components/RubberSegment.tsx';
import { NebulaStatus } from '../components/StatusPill.tsx';
import SwipeRow from '../components/SwipeRow.jsx';

type InspectorTab = 'overview' | 'properties' | 'packs' | 'technical';
type WorldSort = 'lastModified' | 'name' | 'size' | 'recentlyAdded';
type ActivityFilter = 'all' | 'active' | 'inactive';
type PackFilter = 'all' | 'resource' | 'behavior';

export const WorldsView = memo(function WorldsView({ sim }: { sim: PanelSimulation }) {
  const dialogs = useDialogs();
  const { reducedMotion, isTouch } = useNebulaMotion();

  const [search, setSearch] = useState('');
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [gamemodeFilter, setGamemodeFilter] = useState<'all' | GameMode>('all');
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | Difficulty>('all');
  const [packFilter, setPackFilter] = useState<PackFilter>('all');
  const [sortBy, setSortBy] = useState<WorldSort>('lastModified');

  const [selectedWorldId, setSelectedWorldId] = useState<string>(() => sim.worlds[0]?.id ?? '');
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('overview');
  const [assignVersion, setAssignVersion] = useState<string>(sim.activeConfig.version);
  const [importWorldOpen, setImportWorldOpen] = useState(false);
  const [importWorldName, setImportWorldName] = useState('');
  const [importWorldVersion, setImportWorldVersion] = useState(sim.activeConfig.version);
  const [newResourcePackName, setNewResourcePackName] = useState('');
  const [newBehaviorPackName, setNewBehaviorPackName] = useState('');

  const filteredWorlds = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sim.worlds
      .filter((world) => {
        const isActive = sim.activeWorld?.id === world.id;
        if (activityFilter === 'active' && !isActive) return false;
        if (activityFilter === 'inactive' && isActive) return false;

        const mode = world.configuration?.gamemode ?? 'survival';
        if (gamemodeFilter !== 'all' && mode !== gamemodeFilter) return false;

        const diff = world.configuration?.difficulty ?? 'normal';
        if (difficultyFilter !== 'all' && diff !== difficultyFilter) return false;

        const worldPacks = sim.packs.filter((p) => p.worldId === world.id);
        if (packFilter === 'resource' && !worldPacks.some((p) => p.kind === 'resource')) return false;
        if (packFilter === 'behavior' && !worldPacks.some((p) => p.kind === 'behavior')) return false;

        if (!q) return true;
        return (
          world.name.toLowerCase().includes(q) ||
          world.folder.toLowerCase().includes(q) ||
          (world.version ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'size') return b.sizeBytes - a.sizeBytes;
        if (sortBy === 'recentlyAdded') return b.createdAt.localeCompare(a.createdAt);
        return b.lastModifiedAt.localeCompare(a.lastModifiedAt);
      });
  }, [activityFilter, difficultyFilter, gamemodeFilter, packFilter, search, sim.activeWorld?.id, sim.packs, sim.worlds, sortBy]);

  const selectedWorld: ManagedWorld | undefined =
    sim.worlds.find((w) => w.id === selectedWorldId) ?? filteredWorlds[0] ?? sim.worlds[0];
  const selectedWorldIndex = selectedWorld
    ? filteredWorlds.findIndex((w) => w.id === selectedWorld.id)
    : -1;

  const worldListRef = useRef<HTMLDivElement | null>(null);
  const worldRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const hasWorldIndicatorPlacedRef = useRef(false);
  const [worldIndicator, setWorldIndicator] = useState<{ top: number; height: number } | null>(null);
  const [enableWorldIndicatorSlide, setEnableWorldIndicatorSlide] = useState(false);

  const measureWorldIndicator = useCallback(() => {
    if (!selectedWorld || selectedWorldIndex < 0) {
      hasWorldIndicatorPlacedRef.current = false;
      setEnableWorldIndicatorSlide(false);
      setWorldIndicator(null);
      return;
    }
    const rowEl = worldRowRefs.current[selectedWorld.id];
    if (!rowEl || rowEl.offsetHeight === 0) return;
    const next = {
      top: rowEl.offsetTop + 12,
      height: Math.max(16, rowEl.offsetHeight - 24),
    };
    setWorldIndicator((prev) =>
      prev && prev.top === next.top && prev.height === next.height ? prev : next,
    );
    if (!hasWorldIndicatorPlacedRef.current) {
      hasWorldIndicatorPlacedRef.current = true;
    } else if (!enableWorldIndicatorSlide) {
      setEnableWorldIndicatorSlide(true);
    }
  }, [enableWorldIndicatorSlide, selectedWorld, selectedWorldIndex]);

  useLayoutEffect(() => {
    measureWorldIndicator();
  }, [measureWorldIndicator]);

  useEffect(() => {
    const list = worldListRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureWorldIndicator();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [measureWorldIndicator]);

  const selectedPacks = useMemo(
    () => (selectedWorld ? sim.packs.filter((p) => p.worldId === selectedWorld.id) : []),
    [selectedWorld, sim.packs],
  );
  const resourcePacks = selectedPacks.filter((p) => p.kind === 'resource');
  const behaviorPacks = selectedPacks.filter((p) => p.kind === 'behavior');

  const selectedWorldSnapshots = useMemo(
    () => (selectedWorld ? sim.snapshots.filter((s) => s.worldId === selectedWorld.id) : []),
    [selectedWorld, sim.snapshots],
  );

  const versionOptions = useMemo(
    () => sim.versions.map((v) => ({ value: v.version, label: `BDS ${v.version}`, tag: v.clientVersion })),
    [sim.versions],
  );

  const handleRenameWorld = async (world: ManagedWorld) => {
    const nextName = await dialogs.prompt({
      title: 'Rename World',
      message: `Choose a new display name for "${world.name}". The folder worlds/${world.folder} stays unchanged.`,
      inputLabel: 'World display name',
      defaultValue: world.name,
      confirmLabel: 'Save name',
    });
    if (nextName && nextName.trim()) {
      sim.renameWorld(world.id, nextName);
    }
  };

  const handleDeleteWorld = async (world: ManagedWorld) => {
    const confirmed = await dialogs.prompt({
      title: 'Delete Simulated World',
      message: `This removes "${world.name}" (worlds/${world.folder}) and its packs from the UI prototype library.`,
      tone: 'danger',
      inputLabel: 'Type the world name to confirm',
      expectedValue: world.name,
      placeholder: world.name,
      confirmLabel: 'Delete world',
    });
    if (confirmed === world.name) {
      sim.deleteWorld(world.id);
      setMobileInspectorOpen(false);
    }
  };

  const handleExportPreview = async (world: ManagedWorld) => {
    await dialogs.alert({
      title: 'Export .mcworld Preview',
      message: `In production Nebula Craft, this streams a compressed .mcworld archive of "${world.name}" (${formatBytes(world.sizeBytes)}) including LevelDB chunks and pack sidecars.\n\nThis UI-only prototype does not generate host filesystem archives.`,
      tone: 'neutral',
    });
  };

  const handleRestoreLatestSnapshot = async (world: ManagedWorld, snapshotId: string) => {
    const accepted = await dialogs.confirm({
      title: 'Restore Compatible Snapshot',
      message: `Roll back "${world.name}" using snapshot ${snapshotId}? A safety backup is captured before restoring.`,
      tone: 'warning',
      confirmLabel: 'Simulate Restore',
    });
    if (accepted) {
      sim.restoreSnapshot(snapshotId);
    }
  };

  const renderInspectorBody = (world: ManagedWorld, tabLayoutId: string) => {
    const isActiveWorld = sim.activeWorld?.id === world.id;
    const latestCompatibleSnapshot = selectedWorldSnapshots[0];

    return (
      <div className="grid gap-5">
        {/* Inspector Header */}
        <div className="flex items-start justify-between gap-3 pb-1">
          <div className="flex items-center gap-3 min-w-0">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#120E1B] ring-1 ring-white/[0.07] p-2">
              <img src="/assets/minecraft/grass-block.webp" alt="" className="h-7 w-7 [image-rendering:pixelated]" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-lg font-bold text-[#F3EEFC]">{world.name}</h3>
                {isActiveWorld && (
                  <NebulaStatus label="Active" tone="moss" pulse />
                )}
              </div>
              <CopyableEndpoint
                value={`worlds/${world.folder}`}
                ariaLabel={`Copy path worlds/${world.folder}`}
                onCopy={(val) => sim.copyText(val, 'World folder')}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label={`Rename ${world.name}`}
              disabled={!sim.capabilities.canOperate}
              onClick={() => { void handleRenameWorld(world); }}
              className="icon-button"
              title="Rename world"
            >
              <Edit3 size={14} />
            </button>
            <button
              type="button"
              aria-label={`Delete ${world.name}`}
              disabled={!sim.capabilities.canAdmin}
              onClick={() => { void handleDeleteWorld(world); }}
              className="icon-button icon-button--danger"
              title="Delete world"
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>

        {/* Connected Inspector Sub-Tabs -> Panel */}
        <ConnectedTabs
          ariaLabel="World inspector sections"
          layoutId={tabLayoutId}
          value={inspectorTab}
          onChange={setInspectorTab}
          tabs={[
            { value: 'overview', label: 'Overview' },
            { value: 'properties', label: 'Properties' },
            { value: 'packs', label: `Packs (${selectedPacks.length})` },
            { value: 'technical', label: 'Technical' },
          ]}
        >
          <div className="grid gap-5">
            {/* Overview Tab */}
            {inspectorTab === 'overview' && (
              <div className="grid gap-5">
                <div className="grid grid-cols-3 gap-4 rounded-xl bg-[#15111F] px-4 py-3 text-center sm:text-left">
                  <div>
                    <span className="nc-meta">Status</span>
                    <div className="mt-1 flex justify-center sm:justify-start">
                      <NebulaStatus
                        surface="inline"
                        label={isActiveWorld ? 'Active' : world.status === 'ready' ? 'Ready' : 'Unassigned'}
                        tone={isActiveWorld || world.status === 'ready' ? 'moss' : 'magma'}
                      />
                    </div>
                  </div>
                  <div>
                    <span className="nc-meta">Footprint</span>
                    <p className="mt-1 font-mono text-sm font-bold tabular-nums text-[#F3EEFC]">
                      {formatBytes(world.sizeBytes)}
                    </p>
                  </div>
                  <div>
                    <span className="nc-meta">Snapshots</span>
                    <p className="mt-1 font-mono text-sm font-bold tabular-nums text-[#69E5EA]">
                      {selectedWorldSnapshots.length} available
                    </p>
                  </div>
                </div>

                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#B8AED0]">Assign BDS Release</span>
                    <BdsVersionBadge version={world.version} compact />
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="flex-1">
                      <GlideSelect
                        ariaLabel="Assign Bedrock version"
                        options={versionOptions}
                        value={world.version ?? assignVersion}
                        disabled={!sim.capabilities.canOperate}
                        onChange={(val) => setAssignVersion(val)}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!sim.capabilities.canOperate}
                      onClick={() => sim.assignWorldVersion(world.id, assignVersion)}
                      className="nether-btn nether-btn--quiet"
                    >
                      Apply Version
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5 pt-3 border-t border-white/[0.06]">
                  <button
                    type="button"
                    disabled={!sim.capabilities.canOperate || !world.version || sim.serverStatus === 'running'}
                    onClick={() => sim.startServer(world)}
                    className="nether-btn nether-btn--moss flex-1"
                  >
                    <Play size={14} /> Activate &amp; Start
                  </button>
                  <button
                    type="button"
                    disabled={!sim.capabilities.canOperate}
                    onClick={() => { void handleExportPreview(world); }}
                    className="nether-btn nether-btn--quiet"
                  >
                    <Download size={14} /> Export .mcworld
                  </button>
                  {latestCompatibleSnapshot && (
                    <button
                      type="button"
                      disabled={!sim.capabilities.canAdmin}
                      onClick={() => { void handleRestoreLatestSnapshot(world, latestCompatibleSnapshot.id); }}
                      className="nether-btn nether-btn--quiet"
                      title={`Restore snapshot ${latestCompatibleSnapshot.id}`}
                    >
                      <RotateCcw size={14} /> Restore Snapshot
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Properties Tab */}
            {inspectorTab === 'properties' && (
              <dl className="grid divide-y divide-white/[0.04] text-xs">
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Generation Seed</dt>
                  <dd className="font-mono text-[#F3EEFC]">
                    {sim.capabilities.isViewer ? 'Redacted · viewer' : world.seed ?? 'Unknown'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Gamemode</dt>
                  <dd className="font-mono capitalize text-[#F3EEFC]">{world.configuration?.gamemode ?? 'survival'}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Difficulty</dt>
                  <dd className="font-mono capitalize text-[#F3EEFC]">{world.configuration?.difficulty ?? 'normal'}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Max Players</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{world.configuration?.maxPlayers ?? 10}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">View Distance</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{world.configuration?.viewDistance ?? 10} chunks</dd>
                </div>
              </dl>
            )}

            {/* Packs Tab */}
            {inspectorTab === 'packs' && (
              <div className="grid gap-6">
                {/* Resource Packs */}
                <div className="grid gap-3">
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <div className="flex items-center gap-2">
                      <Package size={15} className="text-[#69E5EA]" />
                      <h4 className="text-xs font-bold tracking-wide text-[#69E5EA]">
                        Resource Packs ({resourcePacks.length})
                      </h4>
                    </div>
                    <span className="nc-meta">Client visuals &amp; shaders</span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      className="nether-input flex-1"
                      placeholder="Simulate resource .mcpack import name…"
                      disabled={!sim.capabilities.canAdmin}
                      value={newResourcePackName}
                      onChange={(e) => setNewResourcePackName(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={!sim.capabilities.canAdmin}
                      onClick={() => {
                        sim.importSimulatedPack(world.id, newResourcePackName, 'resource');
                        setNewResourcePackName('');
                      }}
                      className="nether-btn nether-btn--quiet shrink-0"
                    >
                      <Upload size={14} /> Import
                    </button>
                  </div>

                  {resourcePacks.length === 0 ? (
                    <NebulaEmptyState
                      compact
                      motif="archive"
                      title="No resource packs bound"
                      description={`No resource packs are attached to ${world.name}.`}
                    />
                  ) : (
                    <ul className="divide-y divide-white/[0.05]">
                      {resourcePacks.map((pack) => {
                        const verdict = canToggleBedrockPack(pack, selectedPacks);
                        return (
                          <li key={pack.uuid} className="py-3 flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-xs font-bold text-[#F3EEFC]">{pack.name}</span>
                                <span className="font-mono text-[11px] text-[#69E5EA]">v{pack.version.join('.')}</span>
                              </div>
                              <p className="mt-0.5 text-xs text-[#B8AED0]">{pack.description}</p>
                              <p className="mt-0.5 font-mono text-[10px] text-[#8D83A6] truncate">UUID {pack.uuid}</p>
                            </div>
                            <button
                              type="button"
                              disabled={!sim.capabilities.canAdmin || (!verdict.allowed && !pack.active)}
                              title={verdict.allowed ? undefined : verdict.reason}
                              onClick={() => sim.togglePack(world.id, pack.uuid)}
                              className={`nether-btn nether-btn--tiny shrink-0 ${
                                pack.active ? 'nether-btn--moss' : 'nether-btn--quiet'
                              }`}
                            >
                              {pack.active ? 'Active' : 'Enable'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Behavior Packs */}
                <div className="grid gap-3 pt-4 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <div className="flex items-center gap-2">
                      <Package size={15} className="text-[#FFB875]" />
                      <h4 className="text-xs font-bold tracking-wide text-[#FFB875]">
                        Behavior Packs ({behaviorPacks.length})
                      </h4>
                    </div>
                    <span className="nc-meta">Gameplay rules &amp; scripts</span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      className="nether-input flex-1"
                      placeholder="Simulate behavior .mcpack import name…"
                      disabled={!sim.capabilities.canAdmin}
                      value={newBehaviorPackName}
                      onChange={(e) => setNewBehaviorPackName(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={!sim.capabilities.canAdmin}
                      onClick={() => {
                        sim.importSimulatedPack(world.id, newBehaviorPackName, 'behavior');
                        setNewBehaviorPackName('');
                      }}
                      className="nether-btn nether-btn--quiet shrink-0"
                    >
                      <Upload size={14} /> Import
                    </button>
                  </div>

                  {behaviorPacks.length === 0 ? (
                    <NebulaEmptyState
                      compact
                      motif="archive"
                      title="No behavior packs bound"
                      description={`No behavior packs are attached to ${world.name}.`}
                    />
                  ) : (
                    <ul className="divide-y divide-white/[0.05]">
                      {behaviorPacks.map((pack) => {
                        const verdict = canToggleBedrockPack(pack, selectedPacks);
                        return (
                          <li key={pack.uuid} className="py-3 flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-xs font-bold text-[#F3EEFC]">{pack.name}</span>
                                <span className="font-mono text-[11px] text-[#FFB875]">v{pack.version.join('.')}</span>
                              </div>
                              <p className="mt-0.5 text-xs text-[#B8AED0]">{pack.description}</p>
                              <p className="mt-0.5 font-mono text-[10px] text-[#8D83A6] truncate">UUID {pack.uuid}</p>
                            </div>
                            <button
                              type="button"
                              disabled={!sim.capabilities.canAdmin || (!verdict.allowed && !pack.active)}
                              title={verdict.allowed ? undefined : verdict.reason}
                              onClick={() => sim.togglePack(world.id, pack.uuid)}
                              className={`nether-btn nether-btn--tiny shrink-0 ${
                                pack.active ? 'nether-btn--moss' : 'nether-btn--quiet'
                              }`}
                            >
                              {pack.active ? 'Active' : 'Enable'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {/* Technical Tab */}
            {inspectorTab === 'technical' && (
              <dl className="grid divide-y divide-white/[0.04] text-xs">
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Folder Slug</dt>
                  <dd className="font-mono text-[#F3EEFC]">{world.folder}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Origin</dt>
                  <dd className="font-mono capitalize text-[#F3EEFC]">{world.source}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">LevelDB Chunks</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{formatBytes(world.dbSizeBytes)}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Pack Assets</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{formatBytes(world.packsSizeBytes)}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Snapshots Linked</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{world.backupCount}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Added</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{formatTimestamp(world.createdAt)}</dd>
                </div>
                <div className="flex justify-between gap-3 py-2.5">
                  <dt className="text-[#8D83A6]">Last Modified</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC]">{formatTimestamp(world.lastModifiedAt)}</dd>
                </div>
              </dl>
            )}
          </div>
        </ConnectedTabs>
      </div>
    );
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        title={
          <>
            World Library{' '}
            <span className="font-mono text-base font-normal text-[#8D83A6] tabular-nums">
              ({filteredWorlds.length} / {sim.worlds.length})
            </span>
          </>
        }
        description="Browse worlds, verify add-on dependencies, assign Bedrock versions, and inspect technical footprints."
        actions={
          <>
            <motion.button
              type="button"
              disabled={!sim.capabilities.canOperate}
              {...getInteractiveButtonProps(reducedMotion, !sim.capabilities.canOperate, isTouch)}
              onClick={() => setImportWorldOpen((prev) => !prev)}
              className="nether-btn nether-btn--quiet"
            >
              <Upload size={14} /> Import .mcworld
            </motion.button>
            <motion.button
              type="button"
              {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
              onClick={() => {
                sim.setWorldSelection({ mode: 'new', name: 'New Survival World' });
                sim.setActiveTab('deploy');
              }}
              className="nether-btn nether-btn--primary"
            >
              <Plus size={14} /> New in Deploy
            </motion.button>
          </>
        }
      />

      {/* Multi-Facet Filter Bar */}
      <section aria-label="Filter worlds" className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8D83A6]" />
          <input
            type="search"
            aria-label="Search worlds"
            placeholder="Search worlds by name, folder, or BDS version…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="nether-input pl-9"
          />
        </div>

        <RubberSegment
          ariaLabel="Filter active or inactive worlds"
          size="md"
          equalSlots={false}
          fullWidth={false}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
          ]}
          value={activityFilter}
          onChange={setActivityFilter}
        />

        <select
          aria-label="Filter by gamemode"
          value={gamemodeFilter}
          onChange={(e) => setGamemodeFilter(e.target.value as 'all' | GameMode)}
          className="nether-input w-auto min-w-[128px]"
        >
          <option value="all">All modes</option>
          <option value="survival">Survival</option>
          <option value="creative">Creative</option>
          <option value="adventure">Adventure</option>
        </select>

        <select
          aria-label="Filter by difficulty"
          value={difficultyFilter}
          onChange={(e) => setDifficultyFilter(e.target.value as 'all' | Difficulty)}
          className="nether-input w-auto min-w-[136px]"
        >
          <option value="all">All difficulties</option>
          <option value="peaceful">Peaceful</option>
          <option value="easy">Easy</option>
          <option value="normal">Normal</option>
          <option value="hard">Hard</option>
        </select>

        <select
          aria-label="Filter by packs"
          value={packFilter}
          onChange={(e) => setPackFilter(e.target.value as PackFilter)}
          className="nether-input w-auto min-w-[136px]"
        >
          <option value="all">Any packs</option>
          <option value="resource">Resource packs</option>
          <option value="behavior">Behavior packs</option>
        </select>

        <label className="inline-flex items-center gap-2 rounded-[10px] border border-white/[0.10] bg-[#120E1B] px-3 min-h-[40px] text-xs text-[#B8AED0]">
          <ArrowUpDown size={14} className="text-[#A78BFA]" />
          <select
            aria-label="Sort worlds"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as WorldSort)}
            className="bg-transparent text-[#F3EEFC] outline-none"
          >
            <option value="lastModified" className="bg-[#1C1728]">Last Modified</option>
            <option value="name" className="bg-[#1C1728]">Name</option>
            <option value="size" className="bg-[#1C1728]">Size</option>
            <option value="recentlyAdded" className="bg-[#1C1728]">Recently Added</option>
          </select>
        </label>
      </section>

      <section
        aria-hidden={!importWorldOpen}
        inert={!importWorldOpen ? true : undefined}
        data-expanded={importWorldOpen ? 'true' : 'false'}
        data-reduced={reducedMotion ? 'true' : 'false'}
        className={`nc-grid-collapse${!importWorldOpen ? ' pointer-events-none -mt-3' : ''}`}
      >
        <div className="nc-grid-collapse__inner">
          <div className="rounded-2xl bg-[#15111F] p-4 grid gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderArchive size={16} className="text-[#69E5EA]" />
                <h3 className="text-sm font-bold text-[#F3EEFC]">Simulate .mcworld Import</h3>
              </div>
              <button type="button" aria-label="Close import drawer" onClick={() => setImportWorldOpen(false)} className="icon-button">
                <X size={14} />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input
                type="text"
                placeholder="World display name"
                className="nether-input"
                value={importWorldName}
                onChange={(e) => setImportWorldName(e.target.value)}
              />
              <select
                aria-label="Imported world BDS version"
                className="nether-input"
                value={importWorldVersion}
                onChange={(e) => setImportWorldVersion(e.target.value)}
              >
                {sim.versions.slice(0, 8).map((v) => (
                  <option key={v.version} value={v.version}>BDS {v.version}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const created = sim.importSimulatedWorld(importWorldName, importWorldVersion);
                  if (created) {
                    setSelectedWorldId(created.id);
                    setImportWorldName('');
                    setImportWorldOpen(false);
                  }
                }}
                className="nether-btn nether-btn--primary"
              >
                Add to Library
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Hybrid Library: Connected World Selection -> Sticky Side Inspector */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-0 items-start">
        <div ref={worldListRef} className="relative min-w-0 lg:col-span-5 xl:col-span-5 grid gap-2.5">
          {filteredWorlds.length > 0 && (
            <span
              aria-hidden="true"
              className={`nc-sliding-indicator pointer-events-none absolute top-0 left-0 z-20 w-[3px] rounded-full bg-[#A78BFA]${
                enableWorldIndicatorSlide && !reducedMotion ? ' is-animated' : ''
              }`}
              style={
                worldIndicator
                  ? {
                      transform: `translate3d(0, ${worldIndicator.top}px, 0)`,
                      height: `${worldIndicator.height}px`,
                      opacity: 1,
                    }
                  : { opacity: 0 }
              }
            />
          )}
          {filteredWorlds.length === 0 ? (
            <div className="nc-surface lg:mr-4">
              <NebulaEmptyState
                motif="world"
                title="No worlds match your filters"
                description="Reset search or facet filters to see all worlds in the simulated library."
                actionLabel="Clear Filters"
                onAction={() => {
                  setSearch('');
                  setActivityFilter('all');
                  setGamemodeFilter('all');
                  setDifficultyFilter('all');
                  setPackFilter('all');
                }}
              />
            </div>
          ) : (
            filteredWorlds.map((world) => {
              const selected = selectedWorld?.id === world.id;
              const isActive = sim.activeWorld?.id === world.id;
              const mode = world.configuration?.gamemode ?? 'survival';
              const diff = world.configuration?.difficulty ?? 'normal';
              const packCount = sim.packs.filter((p) => p.worldId === world.id).length;

              return (
                <div
                  key={world.id}
                  ref={(el) => {
                    worldRowRefs.current[world.id] = el;
                  }}
                  className={`relative min-w-0 transition-[margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    selected ? 'nc-world-row--selected lg:mr-0' : 'lg:mr-4'
                  }`}
                >
                  <SwipeRow
                    label={`World ${world.name}`}
                    height={82}
                    radius={14}
                    rowColor={selected ? '#1C1728' : '#15111F'}
                    drawerColor="#2C2140"
                    actionColor="#BE3A41"
                    textColor="#F3EEFC"
                    disabled={!sim.capabilities.canAdmin}
                    actions={[{ id: 'delete', label: 'Delete' }]}
                    onCommit={() => { void handleDeleteWorld(world); }}
                  >
                    <button
                      type="button"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => {
                        setSelectedWorldId(world.id);
                        setAssignVersion(world.version ?? sim.activeConfig.version);
                        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                          setMobileInspectorOpen(true);
                        }
                      }}
                      className={`flex w-full min-w-0 flex-1 items-center justify-between gap-2 sm:gap-3 text-left pl-1 ${
                        selected ? 'pr-1 lg:pr-5' : 'pr-1'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                        <img
                          src="/assets/minecraft/grass-block.webp"
                          alt=""
                          className="h-8 w-8 sm:h-9 sm:w-9 shrink-0 [image-rendering:pixelated]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-sm font-bold text-[#F3EEFC]">{world.name}</span>
                            {isActive ? (
                              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold text-[#9BE6B0]">· Active</span>
                            ) : (
                              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[#8D83A6]">· Inactive</span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[#8D83A6]">
                            <span className="capitalize">{mode}</span>
                            <span aria-hidden="true">·</span>
                            <span className="capitalize">{diff}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{formatBytes(world.sizeBytes)}</span>
                            {packCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono whitespace-nowrap">
                                  {packCount} {packCount === 1 ? 'pack' : 'packs'}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <BdsVersionBadge version={world.version} compact />
                    </button>
                  </SwipeRow>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Sticky Side Inspector (shares #1C1728 connected surface with selected row) */}
        <section
          className={`hidden lg:block lg:col-span-7 xl:col-span-7 lg:sticky lg:top-20 rounded-2xl bg-[#1C1728] p-5 ${
            selectedWorldIndex === 0 ? 'lg:rounded-tl-none' : ''
          }`}
        >
          {selectedWorld ? (
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={selectedWorld.id}
                {...getFadePreset(reducedMotion)}
              >
                {renderInspectorBody(selectedWorld, NEBULA_LAYOUT_IDS.worldInspectorTab)}
              </motion.div>
            </AnimatePresence>
          ) : (
            <NebulaEmptyState
              motif="world"
              title="Select a world"
              description="Choose a world from the library to inspect properties, packs, and version assignments."
            />
          )}
        </section>
      </div>

      {/* Mobile Full-Screen Detail Inspector */}
      <AnimatePresence>
        {mobileInspectorOpen && selectedWorld && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedWorld.name} details`}
            {...getDrawerPreset(reducedMotion)}
            className="fixed inset-0 z-[60] lg:hidden bg-[#0B0912] overflow-y-auto p-4 pb-8"
          >
            <div className="mb-3 flex items-center justify-between gap-2 rounded-t-2xl bg-[#15111F] px-3.5 py-2.5 border-b border-white/[0.045]">
              <button
                type="button"
                onClick={() => setMobileInspectorOpen(false)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#A78BFA] hover:text-[#F3EEFC]"
              >
                <ArrowLeft size={14} /> World Library
              </button>
              <span className="truncate font-mono text-xs text-[#8D83A6]">{selectedWorld.name}</span>
            </div>
            <div className="-mt-3 rounded-b-2xl bg-[#1C1728] p-4">
              {renderInspectorBody(selectedWorld, `${NEBULA_LAYOUT_IDS.worldInspectorTab}-mobile`)}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
