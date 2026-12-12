import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { DEPLOY_PIPELINE_STEPS } from '../state/panelSimulationCore.ts';
import type { PipelineStep } from '../types/panel.ts';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';

interface DeployStageTrackProps {
  pipelineStep: PipelineStep;
  pipelineBusy: boolean;
  variant?: 'vertical' | 'grid';
}

interface StepHighlightMetrics {
  top: number;
  height: number;
}

export function DeployStageTrack({
  pipelineStep,
  pipelineBusy,
  variant = 'vertical',
}: DeployStageTrackProps) {
  const { reducedMotion } = useNebulaMotion();
  const activeStepIdx = DEPLOY_PIPELINE_STEPS.findIndex((s) => s.id === pipelineStep);
  const pipelinePct =
    pipelineStep === 'running'
      ? 100
      : activeStepIdx >= 0 && pipelineBusy
        ? Math.round(((activeStepIdx + 1) / DEPLOY_PIPELINE_STEPS.length) * 100)
        : 0;

  const listRef = useRef<HTMLOListElement | null>(null);
  const stepRefs = useRef<Array<HTMLLIElement | null>>([]);
  const hasPlacedRef = useRef(false);
  const [stepHighlight, setStepHighlight] = useState<StepHighlightMetrics | null>(null);
  const [enableSlide, setEnableSlide] = useState(false);

  const hasCurrentStep = variant === 'vertical' && pipelineBusy && activeStepIdx >= 0;

  const measureHighlight = useCallback(() => {
    if (!hasCurrentStep) {
      hasPlacedRef.current = false;
      setEnableSlide(false);
      setStepHighlight(null);
      return;
    }
    const activeEl = stepRefs.current[activeStepIdx];
    if (!activeEl || activeEl.offsetHeight === 0) return;
    const next: StepHighlightMetrics = {
      top: activeEl.offsetTop,
      height: activeEl.offsetHeight,
    };
    setStepHighlight((prev) =>
      prev && prev.top === next.top && prev.height === next.height ? prev : next,
    );
    if (!hasPlacedRef.current) {
      hasPlacedRef.current = true;
    } else if (!enableSlide) {
      setEnableSlide(true);
    }
  }, [activeStepIdx, enableSlide, hasCurrentStep]);

  useLayoutEffect(() => {
    measureHighlight();
  }, [measureHighlight]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || variant !== 'vertical' || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureHighlight();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [measureHighlight, variant]);

  return (
    <div className="space-y-3">
      <div className="h-1.5 w-full overflow-hidden rounded-[3px] bg-[#0B0912] ring-1 ring-white/[0.04]">
        <div
          className={`h-full w-full origin-left rounded-[2px] transition-transform duration-200 ease-out ${
            pipelineBusy ? 'bg-[#FFB875]' : pipelineStep === 'running' ? 'bg-[#9BE6B0]' : 'bg-[#8B5CF6]'
          }`}
          style={{ transform: `scaleX(${(pipelinePct / 100).toFixed(4)})` }}
        />
      </div>

      <ol
        ref={variant === 'vertical' ? listRef : undefined}
        className={
          variant === 'grid'
            ? 'grid grid-cols-1 gap-y-2.5 gap-x-4 sm:grid-cols-3 text-xs'
            : 'relative grid gap-1'
        }
      >
        {variant === 'vertical' && (
          <li
            aria-hidden="true"
            className={`nc-sliding-indicator pointer-events-none absolute top-0 left-0 right-0 rounded-lg bg-[#FFB875]/12${
              enableSlide && !reducedMotion ? ' is-animated' : ''
            }`}
            style={
              stepHighlight
                ? {
                    transform: `translate3d(0, ${stepHighlight.top}px, 0)`,
                    height: `${stepHighlight.height}px`,
                    opacity: 1,
                  }
                : { opacity: 0 }
            }
          />
        )}
        {DEPLOY_PIPELINE_STEPS.map((step, index) => {
          const isDone = activeStepIdx > index || pipelineStep === 'running';
          const isCurrent = pipelineBusy && activeStepIdx === index;

          if (variant === 'grid') {
            return (
              <li key={step.id} className="flex items-start gap-2.5 py-0.5">
                <span
                  className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-[5px] font-mono text-[10px] font-bold tabular-nums transition-colors duration-200 ${
                    isCurrent
                      ? 'bg-[#FFB875]/18 text-[#FFB875] ring-1 ring-[#FFB875]/40'
                      : isDone
                        ? 'bg-[#9BE6B0]/14 text-[#9BE6B0]'
                        : 'bg-[#1C1728] text-[#8D83A6]'
                  }`}
                >
                  {isDone ? <Check size={11} aria-hidden="true" /> : String(index + 1).padStart(2, '0')}
                </span>
                <div className="min-w-0">
                  <div
                    className={`font-medium truncate transition-colors duration-200 ${
                      isCurrent ? 'text-[#FFB875]' : isDone ? 'text-[#F3EEFC]' : 'text-[#8D83A6]'
                    }`}
                  >
                    {step.label}
                  </div>
                  <div className="font-mono text-[10px] text-[#8D83A6]">
                    {isCurrent ? 'Active' : isDone ? 'Done' : 'Idle'}
                  </div>
                </div>
              </li>
            );
          }

          return (
            <li
              key={step.id}
              ref={(el) => {
                stepRefs.current[index] = el;
              }}
              className={`relative z-10 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-200 ${
                isCurrent
                  ? 'text-[#FFB875] font-semibold'
                  : isDone
                    ? 'text-[#9BE6B0]'
                    : 'text-[#8D83A6]'
              }`}
            >
              <span
                className={`relative z-10 grid h-4 w-4 shrink-0 place-items-center rounded-[4px] font-mono text-[10px] tabular-nums transition-colors duration-200 ${
                  isCurrent
                    ? 'bg-[#FFB875]/20 text-[#FFB875]'
                    : isDone
                      ? 'bg-[#9BE6B0]/15 text-[#9BE6B0]'
                      : 'text-[#8D83A6]'
                }`}
              >
                {isDone ? <Check size={10} aria-hidden="true" /> : index + 1}
              </span>
              <span className="relative z-10 truncate flex-1">{step.label}</span>
              <span className="relative z-10 font-mono text-[10px] opacity-75">
                {isCurrent ? 'Running' : isDone ? 'OK' : ''}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
