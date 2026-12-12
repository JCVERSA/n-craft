import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Bell, ChevronRight, GitBranch, Info, LogOut, Menu, PanelLeftClose, PanelLeftOpen,
  Play, Search, Settings2, ShieldCheck, Square,
} from 'lucide-react';
import { NebulaBrandMark } from './NebulaBrandMark.tsx';
import { NebulaModal } from './NebulaModal.tsx';
import { StatusPill } from '../views/panel/PanelPrimitives.tsx';
import { PANEL_TABS, type PanelTabId } from '../views/panel/panelHelpers.ts';
import type { ManagedWorld, OperationAlert, PanelRole, ServerLifecycle } from '../types/backend.ts';
import './LiveDashboardShell.css';

export interface LivePreferences {
  autoScrollConsole: boolean;
  showMetricSeconds: boolean;
  sidebarCollapsed: boolean;
  ambientGlow: boolean;
  compactDensity: boolean;
}

const GROUPS: Array<{ label: string; ids: PanelTabId[] }> = [
  { label: 'Espace de travail', ids: ['overview', 'deploy', 'worlds'] },
  { label: 'Exploitation', ids: ['diagnostics', 'operations', 'console'] },
  { label: 'Création', ids: ['pixel-studio'] },
];

interface ShellProps {
  activeTab: PanelTabId;
  onSelectTab: (tab: PanelTabId) => void;
  status: ServerLifecycle | undefined;
  worldName: string | undefined;
  version: string | undefined;
  username: string | null | undefined;
  role: PanelRole | null;
  worlds: ManagedWorld[];
  alerts: OperationAlert[] | null;
  preferences: LivePreferences;
  setPreferences: (next: LivePreferences) => void;
  startDisabled: boolean;
  stopDisabled: boolean;
  logoutBusy: boolean;
  onStart: () => void;
  onStop: () => void;
  onLogout: () => void;
  onUpdate: () => void;
  onAbout: () => void;
  children: ReactNode;
}

export function LiveDashboardShell({
  activeTab, onSelectTab, status, worldName, version, username, role, worlds, alerts,
  preferences, setPreferences, startDisabled, stopDisabled, logoutBusy, onStart, onStop, onLogout, onUpdate, onAbout, children,
}: ShellProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const collapsed = preferences.sidebarCollapsed;
  const selected = PANEL_TABS.find((item) => item.id === activeTab);
  const filteredTabs = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return PANEL_TABS.filter((tab) => !needle || `${tab.label} ${tab.compactLabel}`.toLocaleLowerCase().includes(needle));
  }, [query]);
  const filteredWorlds = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? worlds.filter((world) => world.name.toLocaleLowerCase().includes(needle)).slice(0, 8) : [];
  }, [query, worlds]);
  const select = (tab: PanelTabId) => {
    setSearchOpen(false); setMobileOpen(false); setAlertsOpen(false); setQuery(''); onSelectTab(tab);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); setSearchOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const navigation = (isCompact: boolean) => GROUPS.map((group) => (
    <div className="live-sidebar-group" key={group.label}>
      {!isCompact && <span className="live-sidebar-label">{group.label}</span>}
      {group.ids.map((id) => {
        const item = PANEL_TABS.find((tab) => tab.id === id)!;
        const Icon = item.icon;
        return <button type="button" key={id} className={`live-sidebar-link${activeTab === id ? ' is-active' : ''}`}
          aria-current={activeTab === id ? 'page' : undefined} title={isCompact ? item.label : undefined}
          aria-label={isCompact ? item.label : undefined} onClick={() => select(id)}>
          <Icon size={17} aria-hidden="true" />{!isCompact && <span>{item.label}</span>}
        </button>;
      })}
    </div>
  ));

  return (
    <div className={`live-dashboard${collapsed ? ' live-dashboard--collapsed' : ''}${preferences.compactDensity ? ' live-dashboard--dense' : ''}`}>
      <aside className="live-sidebar" aria-label="Navigation principale">
        <div className="live-sidebar-brand">
          <span className="live-brand-icon"><NebulaBrandMark /></span>
          {!collapsed && <div><strong translate="no">Nebula Craft</strong><small>Bedrock Control Deck</small></div>}
          <button type="button" className="live-icon-button live-sidebar-collapse" onClick={() => setPreferences({ ...preferences, sidebarCollapsed: !collapsed })}
            aria-label={collapsed ? 'Développer la navigation' : 'Réduire la navigation'} aria-expanded={!collapsed}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <nav className="live-sidebar-nav" aria-label="Sections du panneau">{navigation(collapsed)}</nav>
        {!collapsed && <div className="live-instance">
          <small>INSTANCE ACTIVE</small><strong>{worldName || (status ? 'Aucun monde déployé' : 'État indisponible')}</strong>
          <span>{version ? `BDS ${version}` : status ? 'Version non déployée' : 'Version indisponible'}</span><StatusPill status={status ?? 'unknown'} />
        </div>}
        <div className="live-sidebar-bottom">
          <button type="button" onClick={() => setSettingsOpen(true)} title={collapsed ? 'Préférences' : undefined}><Settings2 size={16} />{!collapsed && 'Préférences'}</button>
          <button type="button" onClick={onAbout} title={collapsed ? 'À propos' : undefined}><Info size={16} />{!collapsed && 'À propos'}</button>
          <a href="/demo.html" title={collapsed ? 'Démo isolée' : undefined}><span aria-hidden="true">✦</span>{!collapsed && 'Démo isolée'}</a>
          <button type="button" onClick={onLogout} disabled={logoutBusy} title={collapsed ? 'Déconnexion' : undefined}><LogOut size={16} />{!collapsed && (logoutBusy ? 'Déconnexion…' : 'Déconnexion')}</button>
        </div>
      </aside>

      <div className="live-workspace">
        <header className="live-topbar">
          <button type="button" className="live-icon-button live-mobile-menu" aria-label="Ouvrir la navigation" onClick={() => setMobileOpen(true)}><Menu size={19} /></button>
          <button type="button" className="live-search-trigger" onClick={() => { setQuery(''); setSearchOpen(true); }}>
            <Search size={16} /><span>Rechercher une section ou un monde…</span><kbd>Ctrl K</kbd>
          </button>
          <div className="live-topbar-actions">
            <div className="live-topbar-status"><StatusPill status={status ?? 'unknown'} /></div>
            {status === 'running' ? <button type="button" className="live-quick-action is-stop" disabled={stopDisabled} onClick={onStop}><Square size={13} fill="currentColor" /> Arrêter</button>
              : <button type="button" className="live-quick-action" disabled={startDisabled} onClick={onStart}><Play size={13} fill="currentColor" /> Démarrer</button>}
            <button type="button" className="live-icon-button" aria-label="Gérer les versions Bedrock" title="Gérer les versions Bedrock" onClick={onUpdate}><GitBranch size={16} /></button>
            <button type="button" className="live-icon-button live-alert-button" aria-label={alerts ? `Alertes réelles : ${alerts.length}` : 'Alertes indisponibles'} onClick={() => setAlertsOpen(true)}>
              <Bell size={16} />{alerts && alerts.length > 0 && <span>{alerts.length}</span>}
            </button>
            <span className="live-profile" title={`Compte ${username ?? 'inconnu'} · rôle ${role ?? 'inconnu'}`}>
              <ShieldCheck size={15} /><span>{username ?? 'Compte'}<small>{role ?? '—'}</small></span>
            </span>
          </div>
        </header>
        <div className="live-breadcrumb"><span>Nebula Craft</span><ChevronRight size={13} /><strong>{selected?.label ?? 'Panneau'}</strong><span className="live-real-indicator">● PANNEAU RÉEL</span></div>
        {children}
      </div>

      {mobileOpen && <NebulaModal title="Navigation" icon={Menu} size="compact" onClose={() => setMobileOpen(false)}>
        <nav className="live-mobile-navigation" aria-label="Sections du panneau">{navigation(false)}</nav>
        <div className="live-modal-actions"><button type="button" onClick={() => { setMobileOpen(false); setSettingsOpen(true); }}><Settings2 size={15} /> Préférences</button>
          <a href="/demo.html">Démo isolée <ChevronRight size={14} /></a>
          <button type="button" onClick={onLogout} disabled={logoutBusy}><LogOut size={15} /> {logoutBusy ? 'Déconnexion…' : 'Déconnexion'}</button></div>
      </NebulaModal>}

      {searchOpen && <NebulaModal title="Rechercher dans le panneau" icon={Search} size="compact" initialFocus="input" onClose={() => setSearchOpen(false)}>
        <label className="live-search-field"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Section ou nom d’un monde" aria-label="Rechercher une section ou un monde" /></label>
        <p className="live-modal-label">SECTIONS</p>
        <div className="live-search-results">
          {filteredTabs.map((item) => { const Icon = item.icon; return <button type="button" key={item.id} onClick={() => select(item.id)}><Icon size={16} /><span>{item.label}</span><ChevronRight size={14} /></button>; })}
          {filteredTabs.length === 0 && <p>Aucune section correspondante.</p>}
        </div>
        {filteredWorlds.length > 0 && <><p className="live-modal-label">MONDES ENREGISTRÉS</p><div className="live-search-results">{filteredWorlds.map((world) =>
          <button type="button" key={world.id} onClick={() => select('worlds')}><span>{world.name}</span><small>{world.version ?? 'Version non assignée'}</small><ChevronRight size={14} /></button>)}</div></>}
      </NebulaModal>}

      {alertsOpen && <NebulaModal title="Alertes du serveur" icon={Bell} size="compact" onClose={() => setAlertsOpen(false)}>
        {!alerts ? <p className="live-empty-message">Les alertes sont indisponibles tant que le panneau n’a pas reçu de données de surveillance.</p>
          : alerts.length === 0 ? <p className="live-empty-message">Aucune alerte active remontée par le service de surveillance.</p>
            : <div className="live-alert-list">{alerts.map((alert) => <article key={alert.id}><strong>{alert.title}</strong><p>{alert.detail}</p><small>Depuis {new Date(alert.since).toLocaleString('fr-FR')}</small></article>)}</div>}
        <button type="button" className="nether-btn nether-btn--quiet" onClick={() => select('operations')}>Ouvrir les opérations <ChevronRight size={14} /></button>
      </NebulaModal>}

      {settingsOpen && <NebulaModal title="Préférences d’interface" icon={Settings2} size="compact" onClose={() => setSettingsOpen(false)}>
        <p className="live-empty-message">Ces préférences concernent uniquement ce navigateur ; elles ne modifient ni le serveur ni les comptes.</p>
        <div className="live-preference-list">
          {([
            ['autoScrollConsole', 'Défilement automatique de la console'],
            ['showMetricSeconds', 'Afficher les secondes dans les mesures'],
            ['sidebarCollapsed', 'Navigation compacte sur ordinateur'],
            ['ambientGlow', 'Ambiance lumineuse'],
            ['compactDensity', 'Espacement compact'],
          ] as Array<[keyof LivePreferences, string]>).map(([key, label]) => <label key={key}>
            <span>{label}</span><input type="checkbox" checked={preferences[key]} onChange={(event) => setPreferences({ ...preferences, [key]: event.target.checked })} />
          </label>)}
        </div>
        <button type="button" className="nether-btn nether-btn--primary" onClick={() => setSettingsOpen(false)}>Terminé</button>
      </NebulaModal>}
    </div>
  );
}
