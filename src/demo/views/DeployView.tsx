import { memo, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCode2, Plus, Save, ShieldAlert, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import type { PanelSimulation } from '../state/usePanelSimulation.ts';
import {
  isValidDeployConfiguration,
  validateDeployFields,
} from '../state/panelSimulationCore.ts';
import type { DeployConfiguration } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getInteractiveButtonProps } from '../motion/motionPresets.ts';
import { BdsVersionBadge } from '../components/BdsVersionBadge.tsx';
import { ConnectedExpandable } from '../components/ConnectedExpandable.tsx';
import { DeployStageTrack } from '../components/DeployStageTrack.tsx';
import { GlideSelect } from '../components/GlideSelect.tsx';
import { NebulaModal } from '../components/NebulaModal.tsx';
import { PageHeader } from '../components/PageHeader.tsx';
import { RubberSegment, type SegmentOption } from '../components/RubberSegment.tsx';
import JellyRadio from '../components/JellyRadio.jsx';
import { SpringCheck } from '../components/SpringCheck.tsx';
import { SeedTools } from '../components/SeedTools.tsx';
import { NebulaStatus } from '../components/StatusPill.tsx';
import { XuidConverter } from '../components/XuidConverter.tsx';
import { AnimatedCopyButton } from '../components/uiverse/AnimatedCopyButton.tsx';
import { AnimatedDemoButton } from '../components/uiverse/AnimatedDemoButton.tsx';
import { AnimatedLaunchButton, type LaunchButtonState } from '../components/uiverse/AnimatedLaunchButton.tsx';
import { AnimatedWordLoader } from '../components/uiverse/AnimatedWordLoader.tsx';
import { CHATBOT_SUPPORTED_BUILDS } from '../data/bdsVersions.ts';

const GAMEMODE_OPTIONS: SegmentOption<DeployConfiguration['gamemode']>[] = [
  { value: 'survival', label: 'Survival' },
  { value: 'creative', label: 'Creative' },
  { value: 'adventure', label: 'Adventure' },
];

const DIFFICULTY_OPTIONS: SegmentOption<DeployConfiguration['difficulty']>[] = [
  { value: 'peaceful', label: 'Peaceful' },
  { value: 'easy', label: 'Easy' },
  { value: 'normal', label: 'Normal' },
  { value: 'hard', label: 'Hard' },
];

type DeploySectionKey = 'version' | 'world' | 'gameplay' | 'admins' | 'advanced';

export const DeployView = memo(function DeployView({ sim }: { sim: PanelSimulation }) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<DeploySectionKey, boolean>>({
    version: true,
    world: true,
    gameplay: true,
    admins: true,
    advanced: false,
  });

  const setSectionOpen = (key: DeploySectionKey, nextOpen: boolean) => {
    setOpenSections((prev) => ({ ...prev, [key]: nextOpen }));
  };

  const config = sim.draftConfig;
  const setConfig = sim.setDraftConfig;
  const locked = !sim.capabilities.canOperate || sim.pipelineBusy;

  const versionOptions = useMemo(
    () =>
      sim.versions.map((entry) => ({
        value: entry.version,
        label: `BDS ${entry.version}`,
        tag: `Client ${entry.clientVersion}`,
      })),
    [sim.versions],
  );

  const matchingReadyWorlds = useMemo(
    () => sim.worlds.filter((w) => w.status === 'ready' && w.version === config.version),
    [config.version, sim.worlds],
  );

  const validationChecks = useMemo(() => validateDeployFields(config), [config]);
  const formValid = useMemo(() => isValidDeployConfiguration(config), [config]);
  const chatbotSupported = CHATBOT_SUPPORTED_BUILDS.has(config.version);

  const connectionEndpoint = sim.tunnel.address ?? `127.0.0.1:${sim.tunnel.localPort}`;

  const previewPropertiesText = useMemo(() => {
    const seedLine = sim.capabilities.isViewer
      ? '[REDACTED_FOR_VIEWER]'
      : config.seed || '';
    const lines = [
      `# Simulated Bedrock server.properties preview (BDS ${config.version})`,
      `server-name=${config.serverName}`,
      `gamemode=${config.gamemode}`,
      `difficulty=${config.difficulty}`,
      `allow-cheats=${String(config.allowCheats)}`,
      `max-players=${config.maxPlayers}`,
      `online-mode=true`,
      `level-name=${config.levelName}`,
      `level-seed=${seedLine}`,
      `level-type=${config.advanced.levelType}`,
      `view-distance=${config.viewDistance}`,
      `tick-distance=${config.advanced.tickDistance}`,
      `simulation-distance=${config.advanced.simulationDistance}`,
      `player-idle-timeout=${config.advanced.playerIdleTimeoutMinutes}`,
      `compression-threshold=${config.advanced.compressionThreshold}`,
      `texturepack-required=${String(config.advanced.texturePackRequired)}`,
      `server-port=${sim.tunnel.localPort}`,
      `allow-list=${String(config.advanced.allowListManaged)}`,
    ];
    return lines.join('\n');
  }, [config, sim.capabilities.isViewer, sim.tunnel.localPort]);

  const draftMatchesActive = useMemo(
    () => JSON.stringify(sim.activeConfig) === JSON.stringify(config),
    [config, sim.activeConfig],
  );

  const launchState: LaunchButtonState = sim.pipelineBusy
    ? 'launching'
    : sim.pipelineStep === 'failed' || sim.serverStatus === 'failed'
      ? 'error'
      : sim.pipelineStep === 'running' && sim.serverStatus === 'running' && draftMatchesActive
        ? 'launched'
        : 'ready';

  const updateField = <K extends keyof DeployConfiguration>(key: K, value: DeployConfiguration[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const updateAdvanced = <K extends keyof DeployConfiguration['advanced']>(
    key: K,
    value: DeployConfiguration['advanced'][K],
  ) => {
    setConfig((prev) => ({
      ...prev,
      advanced: { ...prev.advanced, [key]: value },
    }));
  };

  const activeWorldSummary =
    sim.worldSelection.mode === 'new'
      ? `New: ${sim.worldSelection.name || config.levelName}`
      : `worlds/${config.levelName}`;

  return (
    <div className="grid gap-8">
      <PageHeader
        meta={
          <>
            <NebulaStatus
              label={sim.pipelineBusy ? 'Deploying…' : formValid ? 'Ready to Deploy' : 'Needs Review'}
              tone={sim.pipelineBusy ? 'magma' : formValid ? 'moss' : 'magma'}
              pulse={sim.pipelineBusy}
            />
            <BdsVersionBadge version={config.version} showProtocol />
          </>
        }
        title="Deploy &amp; Configure"
        description="Stage a Bedrock Dedicated Server build, select or initialize a world folder, and validate server.properties before simulating launch."
        actions={
          <motion.button
            type="button"
            disabled={locked || !formValid}
            {...getInteractiveButtonProps(reducedMotion, locked || !formValid, isTouch)}
            onClick={sim.saveDraftSettingsOnly}
            className="nether-btn nether-btn--quiet"
          >
            <Save size={15} />
            Save Draft
          </motion.button>
        }
      />

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        {/* Left: Joined-Surface Configuration Sections */}
        <div className="xl:col-span-8 grid gap-4">
          {/* 1. Server Version */}
          <ConnectedExpandable
            tone="canvas"
            expanded={openSections.version}
            onToggle={(next) => setSectionOpen('version', next)}
            allowOverflowWhenOpen
            preserveState
            header={
              <div>
                <h3 className="nc-section-title">1. Server Version</h3>
                <p className="mt-0.5 nc-description">
                  Select the target Bedrock Dedicated Server release from the curated catalog.
                </p>
              </div>
            }
            headerMeta={
              <span className="hidden sm:inline font-mono text-xs text-[#A78BFA]">
                BDS {config.version}
              </span>
            }
          >
            <div className="grid grid-cols-1 gap-5 md:grid-cols-12 md:items-end">
              <div className="md:col-span-7">
                <span id="deploy-version-label" className="block mb-1.5 text-xs font-semibold text-[#B8AED0]">
                  Target BDS Release
                </span>
                <GlideSelect
                  labelledBy="deploy-version-label"
                  options={versionOptions}
                  value={config.version}
                  disabled={locked}
                  onChange={(nextVersion) => updateField('version', nextVersion)}
                />
              </div>

              <div className="md:col-span-5 md:pl-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8D83A6]">AI Assistant Bridge</span>
                  <NebulaStatus
                    surface="inline"
                    label={chatbotSupported ? 'Protocol 898 OK' : 'Not targeted'}
                    tone={chatbotSupported ? 'moss' : 'magma'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-[#8D83A6]">
                  {chatbotSupported
                    ? 'Matches the validated 1.21.130.x chat assistant protocol.'
                    : 'In-game assistant only targets 1.21.130.3 and 1.21.130.4.'}
                </p>
              </div>
            </div>
          </ConnectedExpandable>

          {/* 2. World Setup */}
          <ConnectedExpandable
            tone="canvas"
            expanded={openSections.world}
            onToggle={(next) => setSectionOpen('world', next)}
            preserveState
            header={
              <div>
                <h3 className="nc-section-title">2. World Setup</h3>
                <p className="mt-0.5 nc-description">
                  Resume an existing ready world on BDS {config.version} or initialize a fresh world folder.
                </p>
              </div>
            }
            headerMeta={
              <span className="hidden sm:inline font-mono text-xs text-[#8D83A6] truncate max-w-[160px]">
                {activeWorldSummary}
              </span>
            }
          >
            <div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    const first = matchingReadyWorlds[0] ?? sim.worlds[0];
                    if (first) {
                      sim.setWorldSelection({ mode: 'existing', id: first.id });
                      updateField('levelName', first.folder);
                      updateField('serverName', first.name);
                      if (first.seed) updateField('seed', first.seed);
                    }
                  }}
                  className={`rounded-xl p-3.5 text-left transition-colors ${
                    sim.worldSelection.mode === 'existing'
                      ? 'bg-[#241A35] ring-1 ring-[#8B5CF6]/70'
                      : 'bg-[#120E1B] hover:bg-[#1C1728]'
                  }`}
                >
                  <div className="text-sm font-semibold text-[#F3EEFC]">Resume Existing World</div>
                  <div className="mt-0.5 text-xs text-[#8D83A6]">
                    {matchingReadyWorlds.length} ready world(s) on BDS {config.version}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    sim.setWorldSelection({ mode: 'new', name: 'New Nebula Realm' });
                    updateField('levelName', 'NebulaRealmNew');
                    updateField('serverName', 'New Nebula Realm');
                    updateField('seed', '');
                  }}
                  className={`rounded-xl p-3.5 text-left transition-colors ${
                    sim.worldSelection.mode === 'new'
                      ? 'bg-[#241A35] ring-1 ring-[#8B5CF6]/70'
                      : 'bg-[#120E1B] hover:bg-[#1C1728]'
                  }`}
                >
                  <div className="text-sm font-semibold text-[#F3EEFC]">Create New World</div>
                  <div className="mt-0.5 text-xs text-[#8D83A6]">
                    Keeps existing worlds untouched in worlds/
                  </div>
                </button>
              </div>

              {sim.worldSelection.mode === 'existing' ? (
                <div className="mt-4">
                  {matchingReadyWorlds.length === 0 ? (
                    <p className="rounded-lg border border-[#FFB875]/25 bg-[#FFB875]/8 px-3.5 py-2.5 text-xs text-[#FFB875]">
                      No ready worlds currently target BDS {config.version}. Switch to "Create New World" or assign this version in Worlds.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {matchingReadyWorlds.map((world) => {
                        const selected = sim.worldSelection.mode === 'existing' && sim.worldSelection.id === world.id;
                        return (
                          <button
                            key={world.id}
                            type="button"
                            disabled={locked}
                            onClick={() => {
                              sim.setWorldSelection({ mode: 'existing', id: world.id });
                              updateField('levelName', world.folder);
                              updateField('serverName', world.name);
                              if (world.seed) updateField('seed', world.seed);
                            }}
                            className={`flex items-center gap-3 rounded-xl p-3 text-left transition-colors ${
                              selected
                                ? 'bg-[#9BE6B0]/10 ring-1 ring-[#9BE6B0]/45 text-[#F3EEFC]'
                                : 'bg-[#120E1B] text-[#B8AED0] hover:bg-[#1C1728]'
                            }`}
                          >
                            <img
                              src="/assets/minecraft/grass-block.webp"
                              alt=""
                              className="h-7 w-7 shrink-0 [image-rendering:pixelated]"
                            />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-bold text-[#F3EEFC]">{world.name}</div>
                              <div className="font-mono text-[11px] text-[#8D83A6]">worlds/{world.folder}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="nether-field" htmlFor="new-world-friendly-name">
                    <span>World Display Name</span>
                    <input
                      id="new-world-friendly-name"
                      className="nether-input"
                      disabled={locked}
                      value={sim.worldSelection.name}
                      onChange={(e) => sim.setWorldSelection({ mode: 'new', name: e.target.value })}
                    />
                  </label>
                  <label className="nether-field" htmlFor="new-world-folder-name">
                    <span>Folder Slug (level-name)</span>
                    <input
                      id="new-world-folder-name"
                      className="nether-input font-mono"
                      disabled={locked}
                      value={config.levelName}
                      onChange={(e) => updateField('levelName', e.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>
          </ConnectedExpandable>

          {/* 3. Gameplay Settings */}
          <ConnectedExpandable
            tone="canvas"
            expanded={openSections.gameplay}
            onToggle={(next) => setSectionOpen('gameplay', next)}
            preserveState
            header={
              <div>
                <h3 className="nc-section-title">3. Gameplay Settings</h3>
                <p className="mt-0.5 nc-description">
                  Configure server identity, world rules, capacity, and generation seed (<code className="font-mono text-[#A78BFA]">server.properties</code>).
                </p>
              </div>
            }
            headerMeta={
              <span className="hidden sm:inline font-mono text-xs capitalize text-[#8D83A6]">
                {config.gamemode} · {config.difficulty}
              </span>
            }
          >
            <div className="grid gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="nether-field" htmlFor="deploy-server-name">
                  <span>Server Name (MOTD)</span>
                  <input
                    id="deploy-server-name"
                    className="nether-input"
                    disabled={locked}
                    value={config.serverName}
                    onChange={(e) => updateField('serverName', e.target.value)}
                  />
                </label>

                <label className="nether-field" htmlFor="deploy-level-folder">
                  <span>Level Folder</span>
                  <input
                    id="deploy-level-folder"
                    className="nether-input font-mono"
                    disabled={locked}
                    value={config.levelName}
                    onChange={(e) => updateField('levelName', e.target.value)}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <span id="gamemode-label" className="block mb-1.5 text-xs font-semibold text-[#B8AED0]">
                    Gamemode
                  </span>
                  <RubberSegment
                    labelledBy="gamemode-label"
                    options={GAMEMODE_OPTIONS}
                    value={config.gamemode}
                    disabled={locked}
                    onChange={(val) => updateField('gamemode', val)}
                  />
                </div>

                <div>
                  <span id="difficulty-label" className="block mb-1.5 text-xs font-semibold text-[#B8AED0]">
                    Difficulty
                  </span>
                  <RubberSegment
                    labelledBy="difficulty-label"
                    options={DIFFICULTY_OPTIONS}
                    value={config.difficulty}
                    disabled={locked}
                    onChange={(val) => updateField('difficulty', val)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="nether-field" htmlFor="deploy-max-players">
                  <span>Max Players</span>
                  <input
                    id="deploy-max-players"
                    type="number"
                    min={1}
                    max={100}
                    className="nether-input font-mono tabular-nums"
                    disabled={locked}
                    value={config.maxPlayers}
                    onChange={(e) => updateField('maxPlayers', Math.max(1, Number(e.target.value) || 1))}
                  />
                </label>

                <label className="nether-field" htmlFor="deploy-view-distance">
                  <span>View Distance (chunks)</span>
                  <input
                    id="deploy-view-distance"
                    type="number"
                    min={4}
                    max={32}
                    className="nether-input font-mono tabular-nums"
                    disabled={locked}
                    value={config.viewDistance}
                    onChange={(e) => updateField('viewDistance', Math.max(4, Number(e.target.value) || 4))}
                  />
                </label>

                <div>
                  <span id="cheats-label" className="block mb-1.5 text-xs font-semibold text-[#B8AED0]">
                    Allow Cheats
                  </span>
                  <JellyRadio
                    labelledBy="cheats-label"
                    items={[
                      { value: 'off', label: 'Disabled' },
                      { value: 'on', label: 'Enabled' },
                    ]}
                    value={config.allowCheats ? 'on' : 'off'}
                    disabled={locked}
                    chipColor="#120E1B"
                    activeColor="#8B5CF6"
                    textColor="#B8AED0"
                    activeTextColor="#FFFFFF"
                    size="md"
                    radius={10}
                    gap={8}
                    onChange={(val: string) => updateField('allowCheats', val === 'on')}
                  />
                </div>
              </div>

              <div className="grid gap-2 pt-2">
                <label className="nether-field" htmlFor="deploy-seed">
                  <span>
                    World Seed <small>(applies when generating a new world)</small>
                  </span>
                  <input
                    id="deploy-seed"
                    className="nether-input font-mono"
                    disabled={locked || sim.capabilities.isViewer}
                    placeholder={sim.capabilities.isViewer ? 'Redacted for viewer role' : 'Optional numeric or text seed'}
                    value={sim.capabilities.isViewer ? '••••••••••••' : config.seed}
                    onChange={(e) => updateField('seed', e.target.value)}
                  />
                </label>
                {!sim.capabilities.isViewer && (
                  <SeedTools seed={config.seed} onCopy={(seed) => sim.copyText(seed, 'World seed')} />
                )}
              </div>
            </div>
          </ConnectedExpandable>

          {/* 4. Administrators */}
          <ConnectedExpandable
            tone="canvas"
            expanded={openSections.admins}
            onToggle={(next) => setSectionOpen('admins', next)}
            preserveState
            header={
              <div>
                <h3 className="nc-section-title">4. Administrators</h3>
                <p className="mt-0.5 nc-description">Assign 1 to 3 unique numeric Xbox XUIDs for operator permissions.</p>
              </div>
            }
            headerMeta={
              <span className="hidden sm:inline font-mono text-xs tabular-nums text-[#8D83A6]">
                {sim.capabilities.isViewer ? 'Redacted' : `${config.adminXuids.filter((x) => x.trim()).length} XUID(s)`}
              </span>
            }
          >
            <div className="grid gap-3.5">
              <div className="flex justify-end">
                <motion.button
                  type="button"
                  disabled={!sim.capabilities.canAdmin || locked || config.adminXuids.length >= 3}
                  {...getInteractiveButtonProps(reducedMotion, !sim.capabilities.canAdmin || locked || config.adminXuids.length >= 3, isTouch)}
                  onClick={() => updateField('adminXuids', [...config.adminXuids, ''])}
                  className="nether-btn nether-btn--quiet nether-btn--tiny"
                >
                  <Plus size={14} /> Add XUID
                </motion.button>
              </div>

              {!sim.capabilities.canAdmin && (
                <div className="flex items-center gap-2 rounded-lg border border-[#FFB875]/25 bg-[#FFB875]/8 px-3 py-2 text-xs text-[#FFB875]">
                  <ShieldAlert size={15} className="shrink-0" />
                  Only Admin or Owner accounts can edit operator XUIDs.
                </div>
              )}

              <div className="grid gap-2.5">
                {config.adminXuids.map((xuid, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="w-6 text-center font-mono text-xs text-[#8D83A6] tabular-nums">#{index + 1}</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`Administrator XUID ${index + 1}`}
                      disabled={!sim.capabilities.canAdmin || locked}
                      className="nether-input font-mono flex-1"
                      placeholder="16-digit decimal Xbox XUID"
                      value={sim.capabilities.isViewer ? '••••••••••••••••' : xuid}
                      onChange={(e) => {
                        const next = [...config.adminXuids];
                        next[index] = e.target.value;
                        updateField('adminXuids', next);
                      }}
                    />
                    <button
                      type="button"
                      aria-label={`Remove administrator ${index + 1}`}
                      disabled={!sim.capabilities.canAdmin || locked || config.adminXuids.length <= 1}
                      onClick={() => updateField('adminXuids', config.adminXuids.filter((_, idx) => idx !== index))}
                      className="icon-button icon-button--danger"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>

              <XuidConverter onCopy={sim.copyText} />
            </div>
          </ConnectedExpandable>

          {/* 5. Collapsible Advanced Configuration */}
          <ConnectedExpandable
            tone="canvas"
            expanded={openSections.advanced}
            onToggle={(next) => setSectionOpen('advanced', next)}
            preserveState
            header={
              <div>
                <h3 className="nc-section-title">5. Advanced Configuration</h3>
                <p className="mt-0.5 nc-description">
                  Simulation distance, tick distance, level type, compression threshold, and idle timeout.
                </p>
              </div>
            }
            headerMeta={
              <span className="hidden sm:inline font-mono text-xs tabular-nums text-[#8D83A6]">
                Sim {config.advanced.simulationDistance} · {config.advanced.levelType}
              </span>
            }
          >
            <div className="grid gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="nether-field" htmlFor="adv-sim-dist">
                  <span>Simulation Distance</span>
                  <input
                    id="adv-sim-dist"
                    type="number"
                    min={4}
                    max={12}
                    disabled={locked}
                    className="nether-input font-mono tabular-nums"
                    value={config.advanced.simulationDistance}
                    onChange={(e) => updateAdvanced('simulationDistance', Math.max(4, Math.min(12, Number(e.target.value) || 4)))}
                  />
                </label>

                <label className="nether-field" htmlFor="adv-tick-dist">
                  <span>Tick Distance</span>
                  <input
                    id="adv-tick-dist"
                    type="number"
                    min={4}
                    max={12}
                    disabled={locked}
                    className="nether-input font-mono tabular-nums"
                    value={config.advanced.tickDistance}
                    onChange={(e) => updateAdvanced('tickDistance', Math.max(4, Math.min(12, Number(e.target.value) || 4)))}
                  />
                </label>

                <label className="nether-field" htmlFor="adv-level-type">
                  <span>Level Type</span>
                  <select
                    id="adv-level-type"
                    disabled={locked}
                    className="nether-input"
                    value={config.advanced.levelType}
                    onChange={(e) => updateAdvanced('levelType', e.target.value as 'infinite' | 'flat' | 'legacy')}
                  >
                    <option value="infinite">Infinite (Default)</option>
                    <option value="flat">Flat</option>
                    <option value="legacy">Legacy</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="nether-field" htmlFor="adv-compression">
                  <span>Compression Threshold (bytes)</span>
                  <input
                    id="adv-compression"
                    type="number"
                    min={0}
                    max={4096}
                    disabled={locked}
                    className="nether-input font-mono tabular-nums"
                    value={config.advanced.compressionThreshold}
                    onChange={(e) => updateAdvanced('compressionThreshold', Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>

                <label className="nether-field" htmlFor="adv-idle-timeout">
                  <span>Player Idle Timeout (min)</span>
                  <input
                    id="adv-idle-timeout"
                    type="number"
                    min={0}
                    max={240}
                    disabled={locked}
                    className="nether-input font-mono tabular-nums"
                    value={config.advanced.playerIdleTimeoutMinutes}
                    onChange={(e) => updateAdvanced('playerIdleTimeoutMinutes', Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <SpringCheck
                  checked={config.advanced.texturePackRequired}
                  disabled={locked}
                  onChange={(checked) => updateAdvanced('texturePackRequired', checked)}
                  className="flex items-center gap-3 text-xs font-medium text-[#F3EEFC] cursor-pointer"
                >
                  Require clients to download active texture packs
                </SpringCheck>
                <span className="font-mono text-[11px] text-[#8D83A6]">allow-list=false (panel managed)</span>
              </div>
            </div>
          </ConnectedExpandable>
        </div>

        {/* Right: Sticky Deployment Summary with Joined Pipeline Footer */}
        <aside className="xl:col-span-4 xl:sticky xl:top-20 min-w-0">
          <section className="rounded-2xl bg-[#15111F] overflow-hidden min-w-0">
            <div className="p-5 grid gap-4 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1 min-w-0">
                <div className="min-w-0">
                  <h3 className="nc-section-title">Deployment Summary</h3>
                  <p className="mt-0.5 nc-meta">Review rules before simulating deploy</p>
                </div>
                <NebulaStatus
                  label={formValid ? 'Ready' : 'Incomplete'}
                  tone={formValid ? 'moss' : 'magma'}
                />
              </div>

              <dl className="grid divide-y divide-white/[0.04] text-xs min-w-0">
                <div className="flex items-baseline justify-between gap-3 py-2 min-w-0">
                  <dt className="text-[#8D83A6] shrink-0">BDS Version</dt>
                  <dd className="font-mono font-semibold text-[#F3EEFC] truncate min-w-0 text-right">{config.version}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2 min-w-0">
                  <dt className="text-[#8D83A6] shrink-0">World</dt>
                  <dd className="font-mono text-[#A78BFA] truncate min-w-0 text-right">
                    {sim.worldSelection.mode === 'new' ? `New (${config.levelName})` : `worlds/${config.levelName}`}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2 min-w-0">
                  <dt className="text-[#8D83A6] shrink-0">Mode &amp; Difficulty</dt>
                  <dd className="font-mono capitalize text-[#F3EEFC] truncate min-w-0 text-right">
                    {config.gamemode} · {config.difficulty}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2 min-w-0">
                  <dt className="text-[#8D83A6] shrink-0">Player Limit</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC] shrink-0">{config.maxPlayers} slots</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2 min-w-0">
                  <dt className="text-[#8D83A6] shrink-0">Administrators</dt>
                  <dd className="font-mono tabular-nums text-[#F3EEFC] shrink-0">
                    {sim.capabilities.isViewer ? 'Redacted' : `${config.adminXuids.filter((x) => x.trim()).length} XUID(s)`}
                  </dd>
                </div>
              </dl>

              {/* Connection Address & Animated Copy Button */}
              <div className="rounded-xl bg-[#120E1B] px-3.5 py-3 flex items-center justify-between gap-3 min-w-0">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-[#8D83A6]">
                    Simulated Server Connection
                  </div>
                  <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#69E5EA]">
                    {connectionEndpoint}
                  </div>
                </div>
                <AnimatedCopyButton
                  value={connectionEndpoint}
                  label="Copy"
                  copiedLabel="Copied!"
                  failedLabel="Failed"
                  ariaLabel={`Copy server address ${connectionEndpoint}`}
                  className="shrink-0"
                  onCopied={(val) => sim.notify('success', 'Connection copied', val)}
                  onError={(reason) => sim.notify('warning', 'Clipboard blocked', reason)}
                />
              </div>

              {/* Validation Checklist */}
              <div className="pt-3 border-t border-white/[0.06] min-w-0">
                <p className="text-xs font-semibold text-[#B8AED0] mb-2">Validation Checklist</p>
                <ul className="grid gap-1.5">
                  {validationChecks.map((rule) => (
                    <li key={rule.field} className="flex items-start gap-2 text-xs transition-colors duration-150">
                      <span className="mt-0.5 shrink-0">
                        {rule.ok ? (
                          <CheckCircle2 size={14} className="text-[#9BE6B0]" />
                        ) : (
                          <AlertTriangle size={14} className="text-[#FFB875]" />
                        )}
                      </span>
                      <span className={`min-w-0 transition-colors duration-150 ${rule.ok ? 'text-[#B8AED0]' : 'text-[#FFB875]'}`}>
                        {rule.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* EULA Acceptance */}
              <div className="rounded-xl border border-[#FFB875]/28 bg-[#FFB875]/8 p-3.5 min-w-0">
                <SpringCheck
                  checked={config.eulaAccepted}
                  disabled={locked}
                  onChange={(checked) => updateField('eulaAccepted', checked)}
                  className="flex items-start gap-3 text-xs leading-relaxed text-[#F3EEFC] cursor-pointer"
                >
                  <span>
                    I acknowledge the Minecraft End User License Agreement (EULA) for this simulated deployment preview.
                  </span>
                </SpringCheck>
              </div>

              <div className="grid gap-3 min-w-0">
                <AnimatedLaunchButton
                  state={launchState}
                  disabled={locked || !formValid}
                  label="Simulate Deploy & Start"
                  launchingLabel="Deploying Build…"
                  launchedLabel="Launched (Re-deploy)"
                  errorLabel="Retry Launch"
                  onClick={sim.simulateDeploy}
                />

                <AnimatedDemoButton
                  label="Preview server.properties"
                  badge={previewPropertiesText.split('\n').length - 1}
                  onClick={() => setPreviewModalOpen(true)}
                  className="w-full"
                />

                <motion.button
                  type="button"
                  disabled={locked || !formValid}
                  {...getInteractiveButtonProps(reducedMotion, locked || !formValid, isTouch)}
                  onClick={sim.saveDraftSettingsOnly}
                  className="nether-btn nether-btn--quiet w-full min-w-0"
                >
                  <Save size={15} className="shrink-0" />
                  <span className="truncate">Save Settings Only</span>
                </motion.button>
              </div>
            </div>

            {/* Joined Second-Tonal Pipeline Dock */}
            <div className="border-t border-white/[0.045] bg-[#1C1728]/70 p-5 space-y-3 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
                <span className="font-semibold text-[#B8AED0]">Deployment Pipeline</span>
                <button
                  type="button"
                  onClick={() => sim.setActiveTab('diagnostics')}
                  className="text-[11px] font-medium text-[#A78BFA] hover:text-[#F3EEFC] whitespace-nowrap"
                >
                  Inspect in Diagnostics &rarr;
                </button>
              </div>

              {sim.pipelineBusy && (
                <AnimatedWordLoader
                  prefix="loading"
                  words={['preflight', 'archive', 'extract', 'config', 'preflight']}
                  activeWord={sim.pipelineStep}
                  className="w-full justify-between"
                />
              )}

              <DeployStageTrack
                pipelineStep={sim.pipelineStep}
                pipelineBusy={sim.pipelineBusy}
                variant="vertical"
              />
            </div>
          </section>
        </aside>
      </div>

      {previewModalOpen && (
        <NebulaModal
          title="Simulated Deployment Preview"
          eyebrow={<>Generated configuration · BDS {config.version}</>}
          icon={FileCode2}
          tone="neutral"
          size="wide"
          onClose={() => setPreviewModalOpen(false)}
        >
          <div className="grid gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl bg-[#120E1B] px-3.5 py-2.5">
                <div className="text-[11px] text-[#8D83A6]">Relay Endpoint</div>
                <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#69E5EA]">
                  {connectionEndpoint}
                </div>
              </div>
              <div className="rounded-xl bg-[#120E1B] px-3.5 py-2.5">
                <div className="text-[11px] text-[#8D83A6]">Target World</div>
                <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#A78BFA]">
                  worlds/{config.levelName}
                </div>
              </div>
              <div className="rounded-xl bg-[#120E1B] px-3.5 py-2.5">
                <div className="text-[11px] text-[#8D83A6]">Protocol / Operators</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-[#9BE6B0]">
                  P898 · {sim.capabilities.isViewer ? 'Redacted' : `${config.adminXuids.filter((x) => x.trim()).length} ops`}
                </div>
              </div>
            </div>

            <pre tabIndex={0} aria-label="Simulated server properties" className="max-h-72 overflow-auto rounded-xl bg-[#08060E] p-4 font-mono text-xs leading-relaxed text-[#CEC6E2] ring-1 ring-white/[0.06]">
              {previewPropertiesText}
            </pre>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <AnimatedCopyButton
                value={previewPropertiesText}
                label="Copy server.properties"
                copiedLabel="Copied!"
                failedLabel="Failed"
                onCopied={() => sim.notify('success', 'Copied server.properties preview')}
                onError={(err) => sim.notify('warning', 'Copy unavailable', err)}
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewModalOpen(false)}
                  className="nether-btn nether-btn--quiet nether-btn--tiny"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={locked || !formValid}
                  onClick={() => {
                    setPreviewModalOpen(false);
                    sim.simulateDeploy();
                  }}
                  className="nether-btn nether-btn--primary nether-btn--tiny"
                >
                  Simulate Deploy Now
                </button>
              </div>
            </div>
          </div>
        </NebulaModal>
      )}
    </div>
  );
});
