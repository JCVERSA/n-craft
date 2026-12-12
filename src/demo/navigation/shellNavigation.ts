import {
  CommandLineIcon,
  DashboardSquare02Icon,
  Globe02Icon,
  Rocket01Icon,
  Settings02Icon,
  Stethoscope02Icon,
} from '@hugeicons/core-free-icons';
import { PANEL_TABS } from '../state/panelSimulationCore.ts';
import type { PanelTabId } from '../types/panel.ts';

export const SHELL_TAB_ICONS = {
  overview: DashboardSquare02Icon,
  deploy: Rocket01Icon,
  worlds: Globe02Icon,
  diagnostics: Stethoscope02Icon,
  operations: Settings02Icon,
  console: CommandLineIcon,
} as const;

export interface ShellNavGroupConfig {
  id: 'workspace' | 'runtime';
  label: string;
  tabIds: readonly PanelTabId[];
}

export const SHELL_NAV_GROUPS: readonly ShellNavGroupConfig[] = [
  { id: 'workspace', label: 'Workspace', tabIds: ['overview', 'deploy', 'worlds'] },
  { id: 'runtime', label: 'Runtime', tabIds: ['diagnostics', 'operations', 'console'] },
];

export interface ResolvedNavItem {
  id: PanelTabId;
  label: string;
  shortLabel: string;
  description: string;
  icon: (typeof SHELL_TAB_ICONS)[PanelTabId];
}

export interface ResolvedNavGroup {
  id: ShellNavGroupConfig['id'];
  label: string;
  items: ResolvedNavItem[];
}

const TAB_BY_ID = new Map(PANEL_TABS.map((tab) => [tab.id, tab]));

export const RESOLVED_NAV_GROUPS: readonly ResolvedNavGroup[] = SHELL_NAV_GROUPS.map((group) => ({
  id: group.id,
  label: group.label,
  items: group.tabIds
    .map((tabId) => {
      const tab = TAB_BY_ID.get(tabId);
      if (!tab) return null;
      return {
        ...tab,
        icon: SHELL_TAB_ICONS[tabId],
      };
    })
    .filter((item): item is ResolvedNavItem => item !== null),
}));
