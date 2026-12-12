import { Sliders } from 'lucide-react';
import type { PanelPreferences } from '../types/panel.ts';
import { NebulaModal } from './NebulaModal.tsx';
import { SpringCheck } from './SpringCheck.tsx';

interface SettingsModalProps {
  preferences: PanelPreferences;
  onChangePreferences: (next: PanelPreferences) => void;
  onClose: () => void;
}

export function SettingsModal({ preferences, onChangePreferences, onClose }: SettingsModalProps) {
  return (
    <NebulaModal
      title="Interface Preferences"
      eyebrow={<><span translate="no">Nebula Craft</span> · Settings</>}
      icon={Sliders}
      tone="neutral"
      size="compact"
      onClose={onClose}
    >
      <div className="grid gap-4">
        <p className="nc-description">
          Customize how the UI prototype renders telemetry, console scrolling, sidebar width, and ambient texture.
        </p>

        <div className="grid gap-1 rounded-xl bg-[#15111F] px-4 py-1.5">
          <div className="py-3">
            <SpringCheck
              checked={preferences.autoScrollConsole}
              onChange={(checked) => onChangePreferences({ ...preferences, autoScrollConsole: checked })}
              className="flex items-center gap-3 text-sm font-medium text-[#F3EEFC] cursor-pointer"
            >
              Auto-scroll Bedrock console output
            </SpringCheck>
          </div>

          <div className="py-3">
            <SpringCheck
              checked={preferences.showMetricSeconds}
              onChange={(checked) => onChangePreferences({ ...preferences, showMetricSeconds: checked })}
              className="flex items-center gap-3 text-sm font-medium text-[#F3EEFC] cursor-pointer"
            >
              Show seconds in telemetry sample tables
            </SpringCheck>
          </div>

          <div className="py-3">
            <SpringCheck
              checked={preferences.sidebarCollapsed}
              onChange={(checked) => onChangePreferences({ ...preferences, sidebarCollapsed: checked })}
              className="flex items-center gap-3 text-sm font-medium text-[#F3EEFC] cursor-pointer"
            >
              Compact desktop sidebar
            </SpringCheck>
          </div>

          <div className="py-3">
            <SpringCheck
              checked={preferences.ambientGlow}
              onChange={(checked) => onChangePreferences({ ...preferences, ambientGlow: checked })}
              className="flex items-center gap-3 text-sm font-medium text-[#F3EEFC] cursor-pointer"
            >
              Subtle Nether glyph ambient texture
            </SpringCheck>
          </div>

          <div className="py-3">
            <SpringCheck
              checked={preferences.compactDensity}
              onChange={(checked) => onChangePreferences({ ...preferences, compactDensity: checked })}
              className="flex items-center gap-3 text-sm font-medium text-[#F3EEFC] cursor-pointer"
            >
              Compact interface layout rhythm
            </SpringCheck>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button type="button" onClick={onClose} className="nether-btn nether-btn--primary">
            Done
          </button>
        </div>
      </div>
    </NebulaModal>
  );
}
