import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { CommandPalette } from './components/CommandPalette.tsx';
import { DialogProvider } from './components/DialogProvider.tsx';
import { MobileNavDrawer } from './components/MobileNavDrawer.tsx';
import { NetherAmbientBackground } from './components/NetherAmbientBackground.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { SidebarNav } from './components/SidebarNav.tsx';
import { TopHeader } from './components/TopHeader.tsx';
import { AboutModal } from './components/AboutModal.tsx';
import SwipeToast from './components/SwipeToast.jsx';
import { MotionProvider, useNebulaMotion } from './motion/MotionProvider.tsx';
import { getViewTransitionPreset } from './motion/motionPresets.ts';
import { MOTION_TRANSITION } from './motion/motionTokens.ts';
import { usePanelSimulation } from './state/usePanelSimulation.ts';
import type { PanelTabId } from './types/panel.ts';
import { ConsoleView } from './views/ConsoleView.tsx';
import { DemoLoginView } from './views/DemoLoginView.tsx';
import { DeployView } from './views/DeployView.tsx';
import { DiagnosticsView } from './views/DiagnosticsView.tsx';
import { OperationsView } from './views/OperationsView.tsx';
import { OverviewView } from './views/OverviewView.tsx';
import { WorldsView } from './views/WorldsView.tsx';

function toastColors(tone: 'success' | 'warning' | 'error' | 'info') {
  if (tone === 'success') return { bg: '#15251D', fg: '#9BE6B0', fuse: '#9BE6B0' };
  if (tone === 'warning') return { bg: '#261D14', fg: '#FFB875', fuse: '#FFB875' };
  if (tone === 'error') return { bg: '#2B151A', fg: '#FF8F92', fuse: '#FF8F92' };
  return { bg: '#1C1728', fg: '#F3EEFC', fuse: '#69E5EA' };
}

const TabPanelContainer = memo(
  function TabPanelContainer({
    isActive,
    reducedMotion,
    children,
  }: {
    isActive: boolean;
    reducedMotion: boolean;
    children: ReactNode;
  }) {
    const viewPreset = getViewTransitionPreset(reducedMotion);
    return (
      <div className={isActive ? 'block w-full min-w-0' : 'hidden'} aria-hidden={!isActive}>
        <motion.div
          className="w-full min-w-0"
          variants={viewPreset.variants}
          initial={viewPreset.initial}
          animate={isActive ? 'animate' : 'exit'}
        >
          {children}
        </motion.div>
      </div>
    );
  },
  (prev, next) => !prev.isActive && !next.isActive && prev.reducedMotion === next.reducedMotion,
);

function DashboardShell() {
  const sim = usePanelSimulation();
  const { reducedMotion } = useNebulaMotion();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isCompactDesktop, setIsCompactDesktop] = useState(false);
  const [compactExpandOverride, setCompactExpandOverride] = useState(false);
  const [visitedTabs, setVisitedTabs] = useState<Set<PanelTabId>>(() => new Set([sim.activeTab]));
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(sim.activeTab)) return prev;
      const next = new Set(prev);
      next.add(sim.activeTab);
      return next;
    });
  }, [sim.activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 768px) and (max-width: 1179px)');
    const sync = () => {
      setIsCompactDesktop(mq.matches);
      if (!mq.matches) {
        setCompactExpandOverride(false);
      }
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (sim.demoLocked) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setMobileNavOpen(false);
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sim.demoLocked]);

  if (sim.demoLocked) {
    return <DemoLoginView initialRole={sim.role} onEnterDemo={sim.unlockDemo} />;
  }

  const effectiveSidebarCollapsed = isCompactDesktop
    ? !compactExpandOverride || sim.preferences.sidebarCollapsed
    : sim.preferences.sidebarCollapsed;

  const handleToggleSidebar = () => {
    if (isCompactDesktop) {
      if (effectiveSidebarCollapsed) {
        if (sim.preferences.sidebarCollapsed) {
          sim.setPreferences((prev) => ({ ...prev, sidebarCollapsed: false }));
        }
        setCompactExpandOverride(true);
      } else {
        setCompactExpandOverride(false);
      }
      return;
    }
    sim.setPreferences((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed }));
  };

  const renderTabPanel = (tabId: PanelTabId, view: ReactNode) => {
    if (!visitedTabs.has(tabId)) return null;
    return (
      <TabPanelContainer key={tabId} isActive={sim.activeTab === tabId} reducedMotion={reducedMotion}>
        {view}
      </TabPanelContainer>
    );
  };

  const activeWorldName = sim.activeWorld?.name ?? sim.activeConfig.levelName;

  return (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={reducedMotion ? MOTION_TRANSITION.reduced : MOTION_TRANSITION.fast}
      data-density={sim.preferences.compactDensity ? 'compact' : 'comfortable'}
      className="relative min-h-screen bg-[#0B0912] text-[#F3EEFC]"
    >
      {sim.preferences.ambientGlow && <NetherAmbientBackground />}

      <div className="relative z-10 flex min-h-screen w-full min-w-0">
        <SidebarNav
          activeTab={sim.activeTab}
          onSelectTab={sim.setActiveTab}
          serverStatus={sim.serverStatus}
          bdsVersion={sim.activeConfig.version}
          activeWorldName={activeWorldName}
          role={sim.role}
          demoUser={sim.demoUser}
          collapsed={effectiveSidebarCollapsed}
          onToggleCollapse={handleToggleSidebar}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenAbout={() => setAboutOpen(true)}
          onLockDemo={() => sim.setDemoLocked(true)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <TopHeader
            activeTab={sim.activeTab}
            activeWorldName={activeWorldName}
            serverStatus={sim.serverStatus}
            role={sim.role}
            demoUser={sim.demoUser}
            canOperate={sim.capabilities.canOperate}
            pipelineBusy={sim.pipelineBusy}
            notifications={sim.notifications}
            unreadCount={sim.unreadNotificationCount}
            worlds={sim.worlds}
            diagnostics={sim.diagnostics}
            mobileNavOpen={mobileNavOpen}
            onOpenMobileNav={() => setMobileNavOpen((prev) => !prev)}
            mobileMenuTriggerRef={mobileMenuTriggerRef}
            onSwitchRole={(nextRole) => sim.switchDemoRole(nextRole)}
            onSelectTab={sim.setActiveTab}
            onStartServer={() => sim.startServer()}
            onStopServer={sim.stopServer}
            onRunProbe={sim.runNetworkProbe}
            onRerunDiagnostics={sim.rerunDiagnostics}
            onMarkAllRead={sim.markAllNotificationsRead}
            onDismissNotification={sim.dismissNotification}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenAbout={() => setAboutOpen(true)}
            onOpenCommandPalette={() => setPaletteOpen(true)}
            onLockDemo={() => sim.setDemoLocked(true)}
          />

          <main className="nc-density-main mx-auto w-full min-w-0 max-w-[1400px] flex-1 px-3.5 py-5 pb-10 sm:px-6 lg:px-8 lg:py-6">
            <h1 className="sr-only">Isolated dashboard simulation</h1>
            {renderTabPanel('overview', <OverviewView sim={sim} />)}
            {renderTabPanel('deploy', <DeployView sim={sim} />)}
            {renderTabPanel('worlds', <WorldsView sim={sim} />)}
            {renderTabPanel('diagnostics', <DiagnosticsView sim={sim} />)}
            {renderTabPanel('operations', <OperationsView sim={sim} />)}
            {renderTabPanel('console', <ConsoleView sim={sim} />)}
          </main>
        </div>
      </div>

      <MobileNavDrawer
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        returnFocusRef={mobileMenuTriggerRef}
        activeTab={sim.activeTab}
        onSelectTab={sim.setActiveTab}
        serverStatus={sim.serverStatus}
        bdsVersion={sim.activeConfig.version}
        activeWorldName={activeWorldName}
        role={sim.role}
        demoUser={sim.demoUser}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
        onLockDemo={() => sim.setDemoLocked(true)}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        sim={sim}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
      />

      {settingsOpen && (
        <SettingsModal
          preferences={sim.preferences}
          onChangePreferences={sim.setPreferences}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}

      {/* Floating toast feedback stack */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {sim.toasts.map((toast) => {
          const colors = toastColors(toast.tone);
          return (
            <div key={toast.id} className="pointer-events-auto">
              <SwipeToast
                open
                inline
                title={toast.title}
                description={toast.description}
                background={colors.bg}
                color={colors.fg}
                fuseColor={colors.fuse}
                width={320}
                duration={3600}
                onClose={() => sim.dismissToast(toast.id)}
              />
            </div>
          );
        })}
      </div>
    </motion.div>
  );
}

export default function App() {
  return (
    <MotionProvider>
      <DialogProvider>
        <DashboardShell />
      </DialogProvider>
    </MotionProvider>
  );
}
