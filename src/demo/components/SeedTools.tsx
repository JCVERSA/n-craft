import { Copy, ExternalLink } from 'lucide-react';

interface SeedToolsProps {
  seed: string;
  copyLabel?: string;
  onCopy: (seed: string) => void | Promise<void>;
}

const SEED_MAP_URL = 'https://mcseedview.com/';

export function SeedTools({ seed, copyLabel = 'Copy seed', onCopy }: SeedToolsProps) {
  if (!seed.trim()) return null;

  return (
    <div className="seed-tools">
      <div className="seed-tools__actions">
        <button
          type="button"
          className="nether-btn nether-btn--quiet nether-btn--tiny"
          aria-label={copyLabel}
          onClick={() => { void onCopy(seed); }}
        >
          <Copy size={13} /> Copy seed
        </button>
        <a
          className="nether-btn nether-btn--quiet nether-btn--tiny"
          href={SEED_MAP_URL}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          aria-label="Open MC Seed View in a new tab without sending the seed"
        >
          <ExternalLink size={13} /> MC Seed View
        </a>
      </div>
      <small className="seed-tools__note">
        External site: opening this link does not transmit your seed automatically; paste it manually if needed.
      </small>
    </div>
  );
}
