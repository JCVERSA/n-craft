/** Reference version-badge styling, with values supplied only by the real catalog/state. */
export function BdsVersionBadge({ version, compact = false, protocolVersion }: {
  version: string | null;
  compact?: boolean;
  protocolVersion?: number | null;
}) {
  if (!version) return <span className="inline-flex rounded-[7px] bg-[#1C1728] px-2 py-0.5 font-mono text-[11px] text-[#B8AED0]">Version indisponible</span>;
  return (
    <span className="inline-flex items-stretch overflow-hidden rounded-[7px] ring-1 ring-white/[0.08] bg-[#15111F] font-mono text-[11px] whitespace-nowrap shrink-0" title={`Bedrock Dedicated Server ${version}`}>
      <span className="inline-flex items-center bg-[#241A35] px-1.5 py-0.5 font-semibold text-[#A78BFA]">BDS</span>
      <span className={`inline-flex items-center ${compact ? 'px-1.5' : 'px-2'} py-0.5 font-semibold tabular-nums text-[#F3EEFC]`}>{version}</span>
      {protocolVersion !== null && protocolVersion !== undefined && <span className="inline-flex items-center border-l border-white/[0.06] px-1.5 text-[#69E5EA]">P{protocolVersion}</span>}
    </span>
  );
}
