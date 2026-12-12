import { memo, useEffect, useMemo, useState } from 'react';
import type { ServerLifecycle } from '../types/panel.ts';
import { BEDROCK_METRICS_WINDOW_MS, type BedrockMetricSample } from '../utils/metricHistory.ts';
import { ConnectedExpandable } from './ConnectedExpandable.tsx';
import { NebulaEmptyState } from './NebulaEmptyState.tsx';

interface BedrockMetricsChartProps {
  samples: BedrockMetricSample[];
  serverStatus: ServerLifecycle | undefined;
  showSeconds?: boolean;
}

const WIDTH = 720;
const HEIGHT = 264;
const LEFT = 56;
const RIGHT = 660;
const TOP = 18;
const BOTTOM = 212;
const PLOT_WIDTH = RIGHT - LEFT;
const PLOT_HEIGHT = BOTTOM - TOP;
const GIB = 1024 ** 3;

function toPlotX(timestamp: number, now: number): number {
  const start = now - BEDROCK_METRICS_WINDOW_MS;
  const progress = Math.max(0, Math.min(1, (timestamp - start) / BEDROCK_METRICS_WINDOW_MS));
  return LEFT + progress * PLOT_WIDTH;
}

function toPlotY(value: number, max: number): number {
  const progress = Math.max(0, Math.min(1, value / max));
  return BOTTOM - progress * PLOT_HEIGHT;
}

function makePath(
  samples: BedrockMetricSample[],
  now: number,
  selectValue: (sample: BedrockMetricSample) => number | null,
  maxValue: number,
): string {
  const points = samples.flatMap((sample) => {
    const value = selectValue(sample);
    return value === null ? [] : [[toPlotX(sample.timestamp, now), toPlotY(value, maxValue)] as const];
  });
  return points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
}

function formatGigabytes(bytes: number | null): string {
  return bytes === null ? '—' : `${(bytes / GIB).toFixed(2)} GiB`;
}

function formatAge(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1_000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}

function timeLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function sampleTimeLabel(timestamp: number, showSeconds: boolean): string {
  return new Date(timestamp).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: showSeconds ? '2-digit' : undefined,
    hour12: false,
  });
}

export const BedrockMetricsChart = memo(function BedrockMetricsChart({
  samples,
  serverStatus,
  showSeconds = true,
}: BedrockMetricsChartProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [samples.length]);

  const {
    visibleSamples,
    latest,
    memoryScaleGiB,
    memoryScaleBytes,
    cpuPath,
    memoryPath,
    measurementIsFresh,
    helperText,
    xLabels,
    memoryTicks,
  } = useMemo(() => {
    const visible = samples.filter(
      (sample) => sample.timestamp >= now - BEDROCK_METRICS_WINDOW_MS && sample.timestamp <= now + 30_000,
    );
    const last = visible.at(-1);
    const memoryValues = visible.flatMap((sample) => (sample.memoryBytes === null ? [] : [sample.memoryBytes]));
    const largestMemory = Math.max(0, ...memoryValues);
    const scaleGiB = Math.max(1.0, Math.ceil((largestMemory / GIB) * 2) / 2);
    const scaleBytes = scaleGiB * GIB;
    const cPath = makePath(visible, now, (sample) => sample.cpuPercent, 100);
    const mPath = makePath(visible, now, (sample) => sample.memoryBytes, scaleBytes);
    const fresh = Boolean(last && now - last.timestamp <= 25_000 && serverStatus === 'running');
    const helper = !last
      ? serverStatus === 'running'
        ? 'Waiting for initial simulated metric sample…'
        : 'Simulated resource samples appear when the server is running.'
      : serverStatus === 'running'
        ? `5-minute rolling window · updated ${formatAge(last.timestamp, now)} · 5s cadence`
        : `Server ${serverStatus ?? 'stopped'} · last sample ${formatAge(last.timestamp, now)}`;
    return {
      visibleSamples: visible,
      latest: last,
      memoryScaleGiB: scaleGiB,
      memoryScaleBytes: scaleBytes,
      cpuPath: cPath,
      memoryPath: mPath,
      measurementIsFresh: fresh,
      helperText: helper,
      xLabels: [now - BEDROCK_METRICS_WINDOW_MS, now - BEDROCK_METRICS_WINDOW_MS / 2, now],
      memoryTicks: [scaleGiB, scaleGiB / 2, 0],
    };
  }, [now, samples, serverStatus]);

  return (
    <section className="nc-surface p-5 flex flex-col justify-between h-full">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-3">
        <div>
          <h2 className="nc-section-title">CPU &amp; Memory Telemetry</h2>
          <p className="mt-0.5 nc-meta">{helperText}</p>
        </div>

        <div className="flex items-center gap-6 shrink-0">
          <div className="text-right">
            <span className="block nc-meta">CPU ({measurementIsFresh ? 'live' : 'last'})</span>
            <strong className="font-mono text-base font-bold tabular-nums text-[#FFB875]">
              {latest?.cpuPercent === null || latest?.cpuPercent === undefined ? '—' : `${latest.cpuPercent.toFixed(1)}%`}
            </strong>
          </div>
          <div className="h-7 w-px bg-[#A78BFA]/15" aria-hidden="true" />
          <div className="text-right">
            <span className="block nc-meta">RAM ({measurementIsFresh ? 'live' : 'last'})</span>
            <strong className="font-mono text-base font-bold tabular-nums text-[#A78BFA]">
              {formatGigabytes(latest?.memoryBytes ?? null)}
            </strong>
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[#B8AED0]">
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 bg-[#FFB875]" aria-hidden="true" />
            CPU (%)
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0 w-4 border-t-2 border-dashed border-[#A78BFA]" aria-hidden="true" />
            Memory (GiB)
          </span>
          <span className="ml-auto font-mono text-[11px] text-[#8D83A6]">
            {measurementIsFresh ? 'Streaming simulation' : 'Idle history'}
          </span>
        </div>

        <div className="resource-chart-plot" role="img" aria-label="Five-minute simulated Bedrock CPU and RAM utilization chart">
          {visibleSamples.length === 0 ? (
            <div className="grid min-h-[236px] place-items-center">
              <NebulaEmptyState
                compact
                motif="checks"
                title="No samples in rolling window"
                description={helperText}
              />
            </div>
          ) : (
            <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="resource-chart-svg" aria-hidden="true">
              <defs>
                <linearGradient id="resourceCpuFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#FFB875" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#FFB875" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="resourceMemoryFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#A78BFA" stopOpacity="0" />
                </linearGradient>
                <clipPath id="resourceChartClip">
                  <rect x={LEFT} y={TOP} width={PLOT_WIDTH} height={PLOT_HEIGHT} />
                </clipPath>
              </defs>

              {[0, 25, 50, 75, 100].map((tick) => {
                const y = toPlotY(tick, 100);
                return (
                  <g key={tick}>
                    <line x1={LEFT} x2={RIGHT} y1={y} y2={y} className="resource-chart-gridline" />
                    <text x={LEFT - 10} y={y + 4} textAnchor="end" className="resource-chart-axis-label">{tick}%</text>
                  </g>
                );
              })}

              {memoryTicks.map((tick, index) => {
                const y = toPlotY(tick * GIB, memoryScaleBytes);
                return (
                  <text key={index} x={RIGHT + 10} y={y + 4} textAnchor="start" className="resource-chart-axis-label">
                    {tick.toFixed(tick % 1 === 0 ? 0 : 1)}
                  </text>
                );
              })}

              {xLabels.map((timestamp, index) => {
                const x = toPlotX(timestamp, now);
                return (
                  <g key={index}>
                    <line x1={x} x2={x} y1={TOP} y2={BOTTOM} className="resource-chart-gridline resource-chart-gridline--vertical" />
                    <text
                      x={x}
                      y={BOTTOM + 22}
                      textAnchor={index === 0 ? 'start' : index === xLabels.length - 1 ? 'end' : 'middle'}
                      className="resource-chart-axis-label"
                    >
                      {index === xLabels.length - 1 ? 'now' : timeLabel(timestamp)}
                    </text>
                  </g>
                );
              })}

              <text x={RIGHT + 10} y={TOP - 6} textAnchor="start" className="resource-chart-axis-caption">GiB</text>
              <g clipPath="url(#resourceChartClip)">
                {memoryPath && (
                  <path
                    d={`${memoryPath} L ${toPlotX(visibleSamples.at(-1)?.timestamp ?? now, now)} ${BOTTOM} L ${toPlotX(visibleSamples[0]?.timestamp ?? now, now)} ${BOTTOM} Z`}
                    fill="url(#resourceMemoryFill)"
                  />
                )}
                {cpuPath && (
                  <path
                    d={`${cpuPath} L ${toPlotX(visibleSamples.at(-1)?.timestamp ?? now, now)} ${BOTTOM} L ${toPlotX(visibleSamples[0]?.timestamp ?? now, now)} ${BOTTOM} Z`}
                    fill="url(#resourceCpuFill)"
                  />
                )}
                {memoryPath && <path d={memoryPath} className="resource-chart-line resource-chart-line--memory" />}
                {cpuPath && <path d={cpuPath} className="resource-chart-line resource-chart-line--cpu" />}
              </g>
              {latest?.cpuPercent !== null && latest?.cpuPercent !== undefined && (
                <circle cx={toPlotX(latest.timestamp, now)} cy={toPlotY(latest.cpuPercent, 100)} r="3.8" className="resource-chart-point resource-chart-point--cpu" />
              )}
              {latest?.memoryBytes !== null && latest?.memoryBytes !== undefined && (
                <rect
                  x={toPlotX(latest.timestamp, now) - 3.5}
                  y={toPlotY(latest.memoryBytes, memoryScaleBytes) - 3.5}
                  width="7"
                  height="7"
                  transform={`rotate(45 ${toPlotX(latest.timestamp, now)} ${toPlotY(latest.memoryBytes, memoryScaleBytes)})`}
                  className="resource-chart-point resource-chart-point--memory"
                />
              )}
            </svg>
          )}
        </div>

        {visibleSamples.length > 0 && (
          <ConnectedExpandable
            tone="nested"
            preserveState
            bodyClassName="!p-0"
            header={
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F3EEFC]">Inspect telemetry sample table</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8D83A6]">{visibleSamples.length} samples</span>
              </div>
            }
          >
            <div className="resource-chart-table-scroll !rounded-none !rounded-b-[12px]" role="region" aria-label="Simulated CPU and RAM samples" tabIndex={0}>
              <table className="resource-chart-table">
                <caption>Last 5 minutes of simulated Bedrock telemetry</caption>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">CPU</th>
                    <th scope="col">RAM</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSamples.slice().reverse().map((sample) => (
                    <tr key={sample.timestamp}>
                      <th scope="row">
                        <time dateTime={new Date(sample.timestamp).toISOString()}>
                          {sampleTimeLabel(sample.timestamp, showSeconds)}
                        </time>
                      </th>
                      <td>{sample.cpuPercent === null ? '—' : `${sample.cpuPercent.toFixed(1)}%`}</td>
                      <td>{formatGigabytes(sample.memoryBytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ConnectedExpandable>
        )}
      </div>
    </section>
  );
});
