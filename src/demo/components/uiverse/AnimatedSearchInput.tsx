/*
 * From Uiverse.io by Lakshay-art (Lakshay Gupta)
 * https://uiverse.io/Lakshay-art/curvy-earwig-22
 * MIT License — Copyright (c) 2024 Lakshay Gupta (Lakshay-art)
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Globe,
  Search,
  Server,
  SlidersHorizontal,
  Stethoscope,
  Terminal,
  X,
} from 'lucide-react';
import type { DiagnosticCheckItem, ManagedWorld, PanelTabId } from '../../types/panel.ts';
import './AnimatedSearchInput.css';

export type SearchScopeFilter = 'all' | 'views' | 'worlds' | 'checks' | 'actions';

export interface HeaderSearchEntry {
  id: string;
  scope: Exclude<SearchScopeFilter, 'all'>;
  label: string;
  hint: string;
  keywords: string;
  onSelect: () => void;
}

interface AnimatedSearchInputProps {
  tabs: ReadonlyArray<{ id: PanelTabId; label: string; description: string }>;
  worlds: ManagedWorld[];
  diagnostics: DiagnosticCheckItem[];
  onSelectTab: (tab: PanelTabId) => void;
  onRunProbe: () => void;
  onRerunDiagnostics: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
}

const SCOPE_LABELS: Array<{ value: SearchScopeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'views', label: 'Views' },
  { value: 'worlds', label: 'Worlds' },
  { value: 'checks', label: 'Checks' },
  { value: 'actions', label: 'Actions' },
];

export function AnimatedSearchInput({
  tabs,
  worlds,
  diagnostics,
  onSelectTab,
  onRunProbe,
  onRerunDiagnostics,
  onOpenSettings,
  onOpenCommandPalette,
}: AnimatedSearchInputProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScopeFilter>('all');
  const [open, setOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setFilterOpen(false);
        setFocused(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  const entries = useMemo<HeaderSearchEntry[]>(() => {
    const viewEntries: HeaderSearchEntry[] = tabs.map((tab) => ({
      id: `view-${tab.id}`,
      scope: 'views',
      label: tab.label,
      hint: tab.description,
      keywords: `${tab.id} ${tab.label} ${tab.description}`,
      onSelect: () => onSelectTab(tab.id),
    }));

    const worldEntries: HeaderSearchEntry[] = worlds.map((world) => ({
      id: `world-${world.id}`,
      scope: 'worlds',
      label: world.name,
      hint: `worlds/${world.folder} · ${world.version ?? 'Unassigned'}`,
      keywords: `world ${world.name} ${world.folder} ${world.version ?? ''}`,
      onSelect: () => onSelectTab('worlds'),
    }));

    const checkEntries: HeaderSearchEntry[] = diagnostics.slice(0, 6).map((chk) => ({
      id: `chk-${chk.id}`,
      scope: 'checks',
      label: chk.label,
      hint: `${chk.category} · ${chk.status}`,
      keywords: `diagnostic check ${chk.label} ${chk.category} ${chk.detail}`,
      onSelect: () => onSelectTab('diagnostics'),
    }));

    const actionEntries: HeaderSearchEntry[] = [
      {
        id: 'action-probe',
        scope: 'actions',
        label: 'Run RakNet UDP Probe',
        hint: 'Ping simulated Bedrock relay endpoint',
        keywords: 'udp network probe latency ping',
        onSelect: onRunProbe,
      },
      {
        id: 'action-sweep',
        scope: 'actions',
        label: 'Run Diagnostics Sweep',
        hint: 'Re-run simulated subsystem checks',
        keywords: 'diagnostics sweep health check',
        onSelect: () => {
          onSelectTab('diagnostics');
          onRerunDiagnostics();
        },
      },
      {
        id: 'action-settings',
        scope: 'actions',
        label: 'Open Interface Preferences',
        hint: 'Density, ambient texture, console auto-scroll',
        keywords: 'settings preferences modal ui',
        onSelect: onOpenSettings,
      },
    ];

    return [...viewEntries, ...worldEntries, ...checkEntries, ...actionEntries];
  }, [diagnostics, onOpenSettings, onRerunDiagnostics, onRunProbe, onSelectTab, tabs, worlds]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((entry) => {
        if (scope !== 'all' && entry.scope !== scope) return false;
        if (!q) return true;
        return (
          entry.label.toLowerCase().includes(q) ||
          entry.hint.toLowerCase().includes(q) ||
          entry.keywords.toLowerCase().includes(q)
        );
      })
      .slice(0, 8);
  }, [entries, query, scope]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  const runSelection = (entry: HeaderSearchEntry | undefined) => {
    if (!entry) return;
    entry.onSelect();
    setOpen(false);
    setFilterOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const renderScopeIcon = (itemScope: HeaderSearchEntry['scope']) => {
    if (itemScope === 'worlds') return <Globe size={13} className="text-[#9BE6B0]" />;
    if (itemScope === 'checks') return <Stethoscope size={13} className="text-[#69E5EA]" />;
    if (itemScope === 'actions') return <Activity size={13} className="text-[#FFB875]" />;
    if (itemScope === 'views') return <Server size={13} className="text-[#A78BFA]" />;
    return <Terminal size={13} className="text-[#A78BFA]" />;
  };

  return (
    <div
      ref={rootRef}
      className="uiv-search max-w-[270px] sm:max-w-[320px] md:max-w-[330px]"
      data-focused={focused || open ? 'true' : 'false'}
    >
      <div className="uiv-search__halo" aria-hidden="true" />
      <div className="uiv-search__frame">
        <div className="uiv-search__glow" aria-hidden="true" />
        <div className="uiv-search__inner">
          <Search size={14} className="uiv-search__icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls="uiv-header-search-results"
            aria-label="Find a control (Ctrl+K or Cmd+K)"
            placeholder="Find a control..."
            value={query}
            onFocus={() => {
              setFocused(true);
              setOpen(true);
            }}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setOpen(true);
                setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setOpen(true);
                setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length));
              } else if (e.key === 'Enter' && open && filtered[activeIndex]) {
                e.preventDefault();
                runSelection(filtered[activeIndex]);
              } else if (e.key === 'Escape') {
                setOpen(false);
                setFilterOpen(false);
                inputRef.current?.blur();
              }
            }}
            className="uiv-search__input"
          />

          {query && (
            <button
              type="button"
              aria-label="Clear search query"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="grid h-5 w-5 shrink-0 place-items-center rounded text-[#8D83A6] hover:text-[#F3EEFC]"
            >
              <X size={12} />
            </button>
          )}

          <span
            className="uiv-search__filter-frame"
            data-active={scope !== 'all' || filterOpen ? 'true' : 'false'}
          >
            <button
              type="button"
              aria-label={`Filter search scope (${scope})`}
              aria-expanded={filterOpen}
              data-active={scope !== 'all' || filterOpen ? 'true' : 'false'}
              onClick={() => {
                setFilterOpen((prev) => !prev);
                setOpen(true);
              }}
              className="uiv-search__filter-btn"
              title={`Filter search scope (${scope})`}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              {scope !== 'all' && <span className="uiv-search__filter-dot" aria-hidden="true" />}
            </button>
          </span>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open full command palette"
            className="uiv-search__kbd hidden sm:inline-flex"
            title="Open Command Palette (⌘K)"
          >
            ⌘K
          </button>
        </div>
      </div>

      {/* Live Filtered Dropdown */}
      {open && (
        <div
          id="uiv-header-search-results"
          role="listbox"
          aria-label="Quick control search results"
          className="absolute left-0 top-full z-50 mt-2 w-[min(370px,calc(100vw-24px))] rounded-xl border border-white/[0.1] bg-[#15111F] p-2 shadow-2xl"
        >
          {/* Scope Filter Chips inside working Filter panel */}
          {filterOpen && (
            <div className="mb-2 flex flex-wrap items-center gap-1 border-b border-white/[0.06] pb-2">
              {SCOPE_LABELS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setScope(item.value)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                    scope === item.value
                      ? 'bg-[#8B5CF6] text-white'
                      : 'bg-[#1C1728] text-[#B8AED0] hover:bg-[#241A35] hover:text-[#F3EEFC]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-[#8D83A6]">
              No matching controls in <span className="font-mono text-[#A78BFA]">{scope}</span>.
            </div>
          ) : (
            <div className="grid max-h-64 gap-0.5 overflow-y-auto">
              {filtered.map((entry, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => runSelection(entry)}
                    className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      isActive ? 'bg-[#241A35] text-[#F3EEFC]' : 'text-[#B8AED0] hover:bg-[#1C1728]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-[#1C1728]">
                        {renderScopeIcon(entry.scope)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[#F3EEFC]">{entry.label}</div>
                        <div className="truncate text-[10.5px] text-[#8D83A6]">{entry.hint}</div>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] capitalize text-[#A78BFA]">
                      {entry.scope}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-1.5 flex items-center justify-between border-t border-white/[0.06] px-2 pt-1.5 text-[10.5px] text-[#8D83A6]">
            <span>Scope: {scope}</span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenCommandPalette();
              }}
              className="font-semibold text-[#A78BFA] hover:text-[#F3EEFC]"
            >
              Full Palette (⌘K) &rarr;
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
