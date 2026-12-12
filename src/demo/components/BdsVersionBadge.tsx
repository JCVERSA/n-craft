import { CHATBOT_SUPPORTED_BUILDS } from '../data/bdsVersions.ts';

interface BdsVersionBadgeProps {
  version: string | null;
  showProtocol?: boolean;
  compact?: boolean;
  className?: string;
}

export function BdsVersionBadge({
  version,
  showProtocol = false,
  compact = false,
  className = '',
}: BdsVersionBadgeProps) {
  if (!version) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-[7px] bg-[#FFB875]/[0.10] ring-1 ring-[#FFB875]/25 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#FFB875] whitespace-nowrap shrink-0 ${className}`}
      >
        Unassigned
      </span>
    );
  }

  const protocolSupported = CHATBOT_SUPPORTED_BUILDS.has(version);

  return (
    <span
      className={`inline-flex items-stretch overflow-hidden rounded-[7px] ring-1 ring-white/[0.08] bg-[#15111F] font-mono text-[11px] whitespace-nowrap shrink-0 ${className}`}
      title={
        showProtocol
          ? protocolSupported
            ? `BDS ${version} · Protocol 898 AI Bridge compatible`
            : `BDS ${version} · Outside 1.21.130.x AI Bridge target`
          : `Bedrock Dedicated Server ${version}`
      }
    >
      <span className="inline-flex items-center bg-[#241A35] px-1.5 py-0.5 font-semibold text-[#A78BFA]">
        BDS
      </span>
      <span className={`inline-flex items-center ${compact ? 'px-1.5' : 'px-2'} py-0.5 font-semibold tabular-nums text-[#F3EEFC]`}>
        {version}
      </span>
      {showProtocol && (
        <span
          className={`inline-flex items-center border-l border-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold ${
            protocolSupported ? 'text-[#9BE6B0] bg-[#9BE6B0]/[0.07]' : 'text-[#FFB875] bg-[#FFB875]/[0.07]'
          }`}
        >
          P898
        </span>
      )}
    </span>
  );
}
