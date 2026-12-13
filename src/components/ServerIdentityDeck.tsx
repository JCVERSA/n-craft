import { useId, useState } from 'react';
import { ChevronDown, Clock, Copy, Loader2, Play, Power, RotateCcw, Terminal } from 'lucide-react';
import { motion } from 'motion/react';
import type { DeployConfiguration, ManagedWorld, PersistentPanelState, ScheduledRestartSnapshot } from '../types/backend.ts';
import type { PanelTabId } from '../views/panel/panelHelpers.ts';
import { formatDuration, formatScheduledTime } from '../views/panel/panelHelpers.ts';
import { LiveUptime } from '../views/panel/PanelPrimitives.tsx';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getInteractiveButtonProps } from '../motion/motionPresets.ts';
import { BdsVersionBadge } from './BdsVersionBadge.tsx';
import { NebulaStatus, serverStatusPresentation } from './StatusPill.tsx';
import './ServerIdentityDeck.css';

/** The pinned design's notched identity card, populated exclusively from the live API. */
export function ServerIdentityDeck({
  server, config, world, pipelineBusy, startDisabled, stopDisabled, restartDisabled, busyAction, scheduler,
  providerName, address, canOperate, onStart, onStop, onRestart, onSwitchPanel, onCopy,
}: {
  server: PersistentPanelState['server'] | undefined;
  config: DeployConfiguration | null | undefined;
  world: ManagedWorld | undefined;
  pipelineBusy: boolean;
  startDisabled: boolean;
  stopDisabled: boolean;
  restartDisabled: boolean;
  busyAction: string | null;
  scheduler: ScheduledRestartSnapshot | undefined;
  providerName: string;
  address: string | null | undefined;
  canOperate: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onSwitchPanel: (tab: PanelTabId) => void;
  onCopy: (value: string, label: string) => void;
}) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const status = serverStatusPresentation(server?.status);
  const tone = server?.status === 'failed' ? 'danger'
    : server?.status === 'starting' || server?.status === 'stopping' || pipelineBusy ? 'magma'
      : server?.status === 'running' ? 'portal' : 'idle';
  const title = config?.serverName ?? (server ? 'Aucun serveur déployé' : 'État du serveur indisponible');
  const worldName = world?.name ?? config?.levelName ?? (server ? 'Aucun monde déployé' : 'Indisponible');
  const players = server?.status === 'running' || server?.status === 'stopped' ? server.playersOnline : null;

  return (
    <section aria-label="Identité du serveur Bedrock actif" data-tone={tone} data-expanded={expanded ? 'true' : 'false'} className="nc-identity-deck">
      <span className="nc-identity-deck__notch" aria-hidden="true"><span className="nc-identity-deck__notch-dot" />{status.shortLabel}</span>
      <span className="nc-identity-deck__corner nc-identity-deck__corner--c1" aria-hidden="true" />
      <span className="nc-identity-deck__corner nc-identity-deck__corner--c2" aria-hidden="true" />
      <div className="nc-identity-deck__main">
        <div className="nc-identity-deck__header-bar">
          <button type="button" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded((value) => !value)} className="nc-identity-deck__toggle">
            <ChevronDown size={15} className="nc-identity-deck__chevron" aria-hidden="true" /><span className="truncate">{title}</span>
          </button>
          <BdsVersionBadge version={config?.version ?? null} />
          <span className="hidden sm:inline text-xs text-[#B8AED0]">État transmis par le panneau</span>
        </div>
        <div id={bodyId} aria-hidden={!expanded} inert={!expanded ? true : undefined} className="nc-identity-deck__collapse">
          <div className="nc-identity-deck__collapse-inner">
            <div className="nc-identity-deck__divider flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0 space-y-3">
                <div className="flex items-start gap-3.5 sm:gap-4">
                  <div className="relative grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-[#120E1B] ring-1 ring-white/[0.08] p-2">
                    <img src="/assets/minecraft/grass-block.webp" alt="" className="h-8 w-8 object-contain [image-rendering:pixelated]" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2.5"><h1 className="nc-page-title">{title}</h1><NebulaStatus label={status.label} tone={status.tone} beaconVariant="chamfer" /></div>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#B8AED0]">
                      <span>Monde configuré <strong className="text-[#F3EEFC]">{worldName}</strong></span><span aria-hidden="true">·</span>
                      <span className="font-mono">Durée <LiveUptime startedAt={server?.status === 'running' ? server.startedAt : null} /></span><span aria-hidden="true">·</span>
                      <span className="font-mono">{players ?? '—'} / {config?.maxPlayers ?? '—'} joueurs observés</span>
                    </p>
                    {address && <div className="inline-flex max-w-full items-center gap-2 rounded-[11px] bg-[#100C18]/90 py-1 pl-2.5 pr-1 ring-1 ring-white/[0.06] text-xs">
                      <span className="text-[#8D83A6]">Relais {providerName}</span><code className="truncate text-[#69E5EA]">{address}</code>
                      <button type="button" className="copy-button copy-button--small" onClick={() => onCopy(address, 'Adresse')} aria-label="Copier l’adresse publique"><Copy size={14} /></button>
                    </div>}
                  </div>
                </div>
              </div>
              <div className="nc-identity-deck__actions flex flex-wrap items-center gap-2.5 lg:justify-end shrink-0">
                {server?.status === 'running' || server?.status === 'failed' && server.pid !== null ? (
                  <motion.button type="button" disabled={stopDisabled} {...getInteractiveButtonProps(reducedMotion, stopDisabled, isTouch)} onClick={onStop} className="nether-btn nether-btn--danger">
                    {busyAction === 'stop' ? <Loader2 size={15} className="spin-soft" /> : <Power size={15} />}{busyAction === 'stop' ? 'Arrêt…' : 'Arrêter'}
                  </motion.button>
                ) : (
                  <motion.button type="button" disabled={startDisabled} {...getInteractiveButtonProps(reducedMotion, startDisabled, isTouch)} onClick={onStart} className="nether-btn nether-btn--primary">
                    {busyAction === 'start' ? <Loader2 size={15} className="spin-soft" /> : <Play size={15} />}{busyAction === 'start' ? 'Démarrage…' : 'Démarrer Bedrock'}
                  </motion.button>
                )}
                {(server?.status === 'running' || busyAction === 'restart') && (
                  <motion.button type="button" disabled={restartDisabled} {...getInteractiveButtonProps(reducedMotion, restartDisabled, isTouch)} onClick={onRestart} className="nether-btn nether-btn--quiet">
                    {busyAction === 'restart' ? <Loader2 size={15} className="spin-soft" /> : <RotateCcw size={15} />}{busyAction === 'restart' ? 'Redémarrage…' : 'Redémarrer'}
                  </motion.button>
                )}
                <motion.button type="button" {...getInteractiveButtonProps(reducedMotion, false, isTouch)} onClick={() => onSwitchPanel('console')} className="nether-btn nether-btn--quiet"><Terminal size={15} /> Ouvrir la console</motion.button>
              </div>
            </div>
            {server?.error && <p className="hero-error"><Power size={15} />{server.error}</p>}
          </div>
        </div>
      </div>
      <div className="nc-identity-deck__footer grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-4">
        <span className="inline-flex flex-wrap items-center gap-2"><Clock size={13} className="text-[#69E5EA]" aria-hidden="true" /><span>Redémarrage quotidien :</span>
          <span className="font-mono text-[#F3EEFC]">{!scheduler ? 'Indisponible' : scheduler.enabled ? `${scheduler.time} (${scheduler.timeZone})` : 'Désactivé'}</span>
          {scheduler?.enabled && <span>· Prochain : {formatScheduledTime(scheduler.nextRestartAt, scheduler.timeZone)}</span>}
          {scheduler?.phase === 'countdown' && <span>· Annonce : {formatDuration(scheduler.countdownSeconds)}</span>}
          {scheduler?.phase === 'restarting' && <span>· Redémarrage en cours</span>}
          {scheduler?.phase === 'failed' && <span>· {scheduler.error || 'Échec du redémarrage'}</span>}
        </span>
        <span className="text-[#8D83A6]">{canOperate ? 'Compte autorisé à exploiter le serveur' : 'Consultation en lecture seule'}</span>
      </div>
    </section>
  );
}
