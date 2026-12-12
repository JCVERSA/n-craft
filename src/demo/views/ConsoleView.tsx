import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Eraser,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Terminal,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PanelSimulation } from '../state/usePanelSimulation.ts';
import type { LogLevel } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import {
  getInteractiveButtonProps,
  getPopoverPreset,
} from '../motion/motionPresets.ts';
import { BdsVersionBadge } from '../components/BdsVersionBadge.tsx';
import { NebulaEmptyState } from '../components/NebulaEmptyState.tsx';
import { PageHeader } from '../components/PageHeader.tsx';
import { RubberSegment } from '../components/RubberSegment.tsx';
import { SpringCheck } from '../components/SpringCheck.tsx';
import { NebulaStatus } from '../components/StatusPill.tsx';
import { ThreeBallLoader } from '../components/uiverse/ThreeBallLoader.tsx';

type LevelFilter = 'all' | LogLevel;

const QUICK_COMMANDS = [
  'help',
  'list',
  'time query',
  'weather clear',
  'save query',
  'say Server health check',
  'version',
];

export const ConsoleView = memo(function ConsoleView({ sim }: { sim: PanelSimulation }) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [commandInput, setCommandInput] = useState('');
  const [history, setHistory] = useState<string[]>(['help', 'list']);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const terminalRef = useRef<HTMLDivElement>(null);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sim.consoleLogs.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.tag.toLowerCase().includes(q)
      );
    });
  }, [levelFilter, search, sim.consoleLogs]);

  const jumpToLatest = () => {
    const node = terminalRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    setScrolledUp(false);
  };

  useEffect(() => {
    if (!sim.preferences.autoScrollConsole || sim.consolePaused) return;
    const node = terminalRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
      setScrolledUp(false);
    }
  }, [filteredLogs.length, sim.consolePaused, sim.preferences.autoScrollConsole]);

  const handleTerminalScroll = () => {
    const node = terminalRef.current;
    if (!node) return;
    const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
    setScrolledUp(distanceFromBottom > 48);
  };

  const submitCommand = (raw?: string) => {
    const cmd = (raw ?? commandInput).trim();
    if (!cmd) return;
    sim.sendConsoleCommand(cmd);
    setHistory((prev) => [cmd, ...prev.slice(0, 29)]);
    setHistoryCursor(-1);
    if (!raw) setCommandInput('');
  };

  const hasFilters = Boolean(search.trim()) || levelFilter !== 'all';

  return (
    <div className="grid gap-5">
      <PageHeader
        meta={
          <>
            <NebulaStatus
              label={
                sim.consoleConnected === 'connected'
                  ? 'Stream Connected'
                  : sim.consoleConnected === 'reconnecting'
                    ? 'Reconnecting'
                    : 'Stream Idle'
              }
              tone={sim.consoleConnected === 'connected' ? 'moss' : 'magma'}
              pulse={sim.consoleConnected === 'connected'}
              size="md"
            />
            <BdsVersionBadge version={sim.activeConfig.version} compact />
            <span className="font-mono text-xs text-[#8D83A6] tabular-nums">
              {sim.consoleLogs.length} buffered lines
            </span>
            {sim.consoleConnected === 'reconnecting' && (
              <ThreeBallLoader label="Syncing stream…" />
            )}
          </>
        }
        title="Bedrock Console"
        description="Simulated Bedrock console stream — not a host Linux shell or OS terminal."
        actions={
          <>
            <SpringCheck
              checked={sim.preferences.autoScrollConsole}
              onChange={(checked) =>
                sim.setPreferences((prev) => ({ ...prev, autoScrollConsole: checked }))
              }
              className="flex items-center gap-2 px-2 min-h-[34px] text-xs font-medium text-[#B8AED0] cursor-pointer"
            >
              Auto-scroll
            </SpringCheck>

            <motion.button
              type="button"
              {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
              onClick={sim.togglePauseConsole}
              className={`nether-btn nether-btn--tiny ${
                sim.consolePaused ? 'nether-btn--moss' : 'nether-btn--quiet'
              }`}
            >
              {sim.consolePaused ? <Play size={12} /> : <Pause size={12} />}
              {sim.consolePaused
                ? `Resume Display${sim.pausedBufferCount > 0 ? ` (${sim.pausedBufferCount})` : ''}`
                : 'Pause Display'}
            </motion.button>

            <motion.button
              type="button"
              {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
              onClick={sim.clearConsoleView}
              title="Clears local browser display only"
              className="nether-btn nether-btn--quiet nether-btn--tiny"
            >
              <Eraser size={12} />
              Clear View
            </motion.button>

            <motion.button
              type="button"
              disabled={sim.consoleConnected === 'reconnecting'}
              {...getInteractiveButtonProps(reducedMotion, sim.consoleConnected === 'reconnecting', isTouch)}
              onClick={sim.reconnectConsole}
              className="nether-btn nether-btn--quiet nether-btn--tiny"
            >
              <RefreshCw
                size={12}
                className={sim.consoleConnected === 'reconnecting' && !reducedMotion ? 'animate-spin' : ''}
              />
              {sim.consoleConnected === 'reconnecting' ? 'Reconnecting…' : 'Reconnect'}
            </motion.button>
          </>
        }
      />

      <section className="flex flex-col overflow-hidden rounded-2xl bg-[#08060E] ring-1 ring-white/[0.06] min-h-[480px] lg:h-[calc(100vh-236px)]">
        {/* Terminal Session Bar: Level Filter + Search */}
        <div className="flex flex-col gap-2.5 border-b border-white/[0.06] bg-[#15111F]/90 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-center gap-3 min-w-0">
            <span className="hidden sm:grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[#1C1728] text-[#69E5EA]">
              <Terminal size={14} />
            </span>
            <div className="nc-no-scrollbar max-w-full overflow-x-auto">
              <RubberSegment
                ariaLabel="Console log levels"
                size="md"
                equalSlots={false}
                fullWidth={false}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'info', label: 'Info' },
                  { value: 'warn', label: 'Warning' },
                  { value: 'error', label: 'Error' },
                  { value: 'success', label: 'Success' },
                  { value: 'exec', label: 'Exec' },
                ]}
                value={levelFilter}
                onChange={setLevelFilter}
              />
            </div>
          </div>

          <div className="relative w-full sm:w-64 shrink-0">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8D83A6]" />
            <input
              type="search"
              aria-label="Filter console output"
              placeholder="Filter lines or tags…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="nether-input min-h-[34px] pl-9 py-1.5"
            />
          </div>
        </div>

        {/* Immersive Monospace Terminal Viewport */}
        <div className="relative flex-1 min-h-0 flex flex-col bg-[#08060E]">
          <div
            ref={terminalRef}
            onScroll={handleTerminalScroll}
            role="log"
            aria-live="polite"
            aria-label="Simulated Bedrock console output"
            className="nether-terminal flex-1 min-h-[280px] border-0 rounded-none"
          >
            {filteredLogs.length === 0 ? (
              <div className="grid h-full min-h-[240px] place-items-center">
                <NebulaEmptyState
                  compact
                  motif="console"
                  title={hasFilters ? 'No console lines match filter' : 'Console buffer cleared'}
                  description={
                    hasFilters
                      ? 'Clear the level filter or search text to inspect recent simulated Bedrock output.'
                      : 'Send a Bedrock command below or run /help to generate simulated server output.'
                  }
                  actionLabel={
                    hasFilters
                      ? 'Reset Filters'
                      : sim.capabilities.canOperate
                        ? 'Run /help'
                        : undefined
                  }
                  onAction={
                    hasFilters
                      ? () => {
                          setSearch('');
                          setLevelFilter('all');
                        }
                      : sim.capabilities.canOperate
                        ? () => submitCommand('help')
                        : undefined
                  }
                />
              </div>
            ) : (
              filteredLogs.map((entry) => {
                const clock = entry.timestamp.slice(11, 19);
                const levelClass =
                  entry.level === 'warn'
                    ? 'terminal-line--warn'
                    : entry.level === 'error'
                      ? 'terminal-line--error'
                      : entry.level === 'success'
                        ? 'terminal-line--success'
                        : entry.level === 'exec'
                          ? 'terminal-line--exec'
                          : '';

                return (
                  <div key={entry.id} className={`terminal-line ${levelClass}`.trim()}>
                    <time dateTime={entry.timestamp}>{clock}</time>
                    <b>[{entry.tag}]</b>
                    <span>{entry.message}</span>
                  </div>
                );
              })
            )}
          </div>

          <AnimatePresence>
            {scrolledUp && (
              <motion.button
                type="button"
                {...getPopoverPreset(reducedMotion, 'bottom right')}
                onClick={jumpToLatest}
                className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#241A35] px-3 py-1.5 text-xs font-semibold text-[#F3EEFC] shadow-xl hover:bg-[#2C2140] transition-colors"
              >
                <ArrowDown size={13} />
                Jump to latest
              </motion.button>
            )}
          </AnimatePresence>
        </div>

        {/* Stepped Quick Commands Strip + Joined Command Prompt Bar */}
        <div className="border-t border-white/[0.06] bg-[#120E1B] px-4 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-[#8D83A6] mr-1">
              Quick commands:
            </span>
            {QUICK_COMMANDS.map((cmd) => (
              <motion.button
                key={cmd}
                type="button"
                disabled={!sim.capabilities.canOperate}
                {...getInteractiveButtonProps(reducedMotion, !sim.capabilities.canOperate, isTouch)}
                onClick={() => submitCommand(cmd)}
                className="rounded-lg bg-[#1C1728] px-2.5 py-1 font-mono text-[11px] text-[#B8AED0] hover:bg-[#241A35] hover:text-[#F3EEFC] disabled:opacity-45 transition-colors"
              >
                {cmd}
              </motion.button>
            ))}
          </div>
        </div>

        <div
          className={`border-t bg-[#15111F] px-4 py-3 sm:px-5 transition-colors duration-150 ${
            inputFocused ? 'border-[#A78BFA]/35' : 'border-white/[0.05]'
          }`}
        >
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              submitCommand();
            }}
          >
            <div className="relative flex-1 flex items-center">
              <span
                className={`pointer-events-none absolute left-3.5 font-mono text-sm font-bold transition-colors duration-150 ${
                  inputFocused ? 'text-[#69E5EA]' : 'text-[#A78BFA]'
                }`}
              >
                /
              </span>
              <input
                type="text"
                aria-label="Bedrock server command"
                disabled={!sim.capabilities.canOperate}
                placeholder={
                  sim.capabilities.canOperate
                    ? 'Enter simulated Bedrock command (ArrowUp for history)…'
                    : 'Viewer role is read-only'
                }
                value={commandInput}
                onFocus={() => setInputFocused(true)}
                onBlur={() => setInputFocused(false)}
                onChange={(e) => setCommandInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' && history.length > 0) {
                    e.preventDefault();
                    const nextIdx = Math.min(history.length - 1, historyCursor + 1);
                    setHistoryCursor(nextIdx);
                    setCommandInput(history[nextIdx] ?? '');
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (historyCursor <= 0) {
                      setHistoryCursor(-1);
                      setCommandInput('');
                    } else {
                      const nextIdx = historyCursor - 1;
                      setHistoryCursor(nextIdx);
                      setCommandInput(history[nextIdx] ?? '');
                    }
                  }
                }}
                className="nether-input pl-8 font-mono"
              />
            </div>

            <motion.button
              type="submit"
              disabled={!sim.capabilities.canOperate || !commandInput.trim()}
              {...getInteractiveButtonProps(reducedMotion, !sim.capabilities.canOperate || !commandInput.trim(), isTouch)}
              className="nether-btn nether-btn--primary shrink-0"
            >
              <Send size={14} />
              Send Command
            </motion.button>
          </form>
        </div>
      </section>
    </div>
  );
});
