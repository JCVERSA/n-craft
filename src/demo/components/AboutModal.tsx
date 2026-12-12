import { ArrowUpRight, Boxes, Code2, Github, Layers3, Sparkles } from 'lucide-react';
import { NebulaModal } from './NebulaModal.tsx';
import { NebulaBrandMark } from './NebulaBrandMark.tsx';

const PROJECT_REPOSITORY = 'https://github.com/JCVERSA/n-craft';
const UI_REFERENCE_REPOSITORY = 'https://github.com/JCVERSA/noto';

export function AboutModal({ onClose }: { onClose: () => void }) {
  return (
    <NebulaModal
      title={<>About <span translate="no">Nebula Craft</span></>}
      eyebrow={<><span translate="no">Nebula Craft</span> · UI Prototype</>}
      icon={Sparkles}
      tone="magma"
      size="wide"
      describedById="ncraft-about-description"
      initialFocus="close"
      onClose={onClose}
    >
      <div className="ncraft-about">
        <section className="ncraft-about-card" aria-labelledby="ncraft-about-product-name">
          <div className="ncraft-about-card__intro">
            <span className="ncraft-about-card__mark" aria-hidden="true"><NebulaBrandMark /></span>
            <div>
              <p className="font-mono text-[11px] font-semibold tracking-[0.04em] text-[#A78BFA]">
                Standalone UI Prototype · Simulated Data
              </p>
              <h3 id="ncraft-about-product-name" translate="no">Nebula Craft</h3>
              <p id="ncraft-about-description">
                Standalone frontend control deck prototype for Minecraft Bedrock Dedicated Server
                deployments, world management, diagnostics, operations, and Bedrock console interaction.
                No live host server or backend authentication runs in this preview.
              </p>
            </div>
          </div>

          <div className="ncraft-about-facts" aria-label="Application details">
            <div className="ncraft-about-fact">
              <span><Layers3 size={14} /> UI Version</span>
              <strong>v{__APP_VERSION__} · Prototype</strong>
            </div>
            <div className="ncraft-about-fact">
              <span><Boxes size={14} /> AI Bridge Target</span>
              <strong>BDS 1.21.130.3 · 1.21.130.4</strong>
            </div>
            <div className="ncraft-about-fact">
              <span><Code2 size={14} /> Design System</span>
              <strong>Midnight Purple</strong>
            </div>
          </div>

          <div className="ncraft-about-links" aria-label="Project links">
            <a href={PROJECT_REPOSITORY} target="_blank" rel="noreferrer">
              <Github size={16} aria-hidden="true" />
              <span><strong>Source Repository</strong><small>JCVERSA / n-craft</small></span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <a href={UI_REFERENCE_REPOSITORY} target="_blank" rel="noreferrer">
              <Sparkles size={16} aria-hidden="true" />
              <span><strong>Motion Primitives</strong><small>Adapted from JCVERSA / noto</small></span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </section>
        <p className="ncraft-about-footnote">
          Minecraft Bedrock is a trademark of Microsoft. <span translate="no">Nebula Craft</span> is an independent control deck interface.
        </p>
      </div>
    </NebulaModal>
  );
}
