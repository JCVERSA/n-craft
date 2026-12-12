import {
  CommandLineIcon, DashboardSquare02Icon, Globe02Icon, PaintBrush01Icon,
  Rocket01Icon, Settings02Icon, Stethoscope02Icon,
} from '@hugeicons/core-free-icons';
import { PANEL_TABS, type PanelTabId } from '../views/panel/panelHelpers.ts';

// Reference shell grouping with the existing Pixel Studio retained.
// Navigation is never a source of roles or permissions.
const ICONS = {
  overview: DashboardSquare02Icon, deploy: Rocket01Icon, worlds: Globe02Icon,
  diagnostics: Stethoscope02Icon, operations: Settings02Icon, console: CommandLineIcon,
  'pixel-studio': PaintBrush01Icon,
} as const;
const DESCRIPTIONS: Record<PanelTabId, string> = {
  overview: 'État et télémétrie', deploy: 'Version et configuration', worlds: 'Mondes et packs',
  diagnostics: 'Précontrôles système', operations: 'Snapshots, joueurs et supervision',
  console: 'Console Bedrock', 'pixel-studio': 'Création locale',
};
const groups: Array<{ id: string; label: string; ids: PanelTabId[] }> = [
  { id: 'workspace', label: 'Espace de travail', ids: ['overview', 'deploy', 'worlds'] },
  { id: 'runtime', label: 'Exploitation', ids: ['diagnostics', 'operations', 'console'] },
  { id: 'creation', label: 'Création', ids: ['pixel-studio'] },
];
export const RESOLVED_NAV_GROUPS = groups.map((group) => ({
  id: group.id, label: group.label,
  items: group.ids.map((id) => {
    const tab = PANEL_TABS.find((entry) => entry.id === id)!;
    return { id, label: tab.label, shortLabel: tab.compactLabel, description: DESCRIPTIONS[id], icon: ICONS[id] };
  }),
}));
