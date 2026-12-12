import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useNebulaMotion } from '../motion/MotionProvider.tsx';
import { getInteractiveButtonProps, getStatusTransitionPreset } from '../motion/motionPresets.ts';

interface CopyableEndpointProps {
  value: string;
  label?: string;
  onCopy: (value: string) => void | Promise<void>;
  ariaLabel?: string;
  className?: string;
}

export function CopyableEndpoint({
  value,
  label,
  onCopy,
  ariaLabel = 'Copy value',
  className = '',
}: CopyableEndpointProps) {
  const { reducedMotion, isTouch } = useNebulaMotion();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = () => {
    void onCopy(value);
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className={`inline-flex max-w-full flex-wrap items-center gap-2 min-w-0 ${className}`}>
      {label && <span className="text-xs text-[#8D83A6] shrink-0">{label}</span>}
      <code className="font-mono text-xs font-medium text-[#69E5EA] truncate max-w-full">
        {value}
      </code>
      <motion.button
        type="button"
        aria-label={ariaLabel}
        {...getInteractiveButtonProps(reducedMotion, false, isTouch)}
        onClick={handleCopy}
        className={`inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors shrink-0 ${
          copied
            ? 'bg-[#9BE6B0]/14 border border-[#9BE6B0]/30 text-[#9BE6B0]'
            : 'bg-[#1C1728] border border-white/[0.08] text-[#B8AED0] hover:bg-[#241A35] hover:border-[#A78BFA]/30 hover:text-[#F3EEFC]'
        }`}
      >
        <AnimatePresence mode="wait" initial={false}>
          {copied ? (
            <motion.span
              key="copied"
              {...getStatusTransitionPreset(reducedMotion)}
              className="inline-flex items-center gap-1"
            >
              <Check size={12} aria-hidden="true" /> Copied
            </motion.span>
          ) : (
            <motion.span
              key="copy"
              {...getStatusTransitionPreset(reducedMotion)}
              className="inline-flex items-center gap-1"
            >
              <Copy size={12} aria-hidden="true" /> Copy
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>
    </div>
  );
}
