import Runtime from './RubberSegmentRuntime.jsx';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

interface RubberSegmentProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  labelledBy?: string;
  disabled?: boolean;
  ariaLabel?: string;
  size?: 'sm' | 'md' | 'lg';
  equalSlots?: boolean;
  fullWidth?: boolean;
  thumbColor?: string;
  className?: string;
}

export function RubberSegment<T extends string>({
  options,
  value,
  onChange,
  labelledBy,
  disabled = false,
  ariaLabel,
  size = 'lg',
  equalSlots = true,
  fullWidth = true,
  thumbColor = '#8B5CF6',
  className = '',
}: RubberSegmentProps<T>) {
  return (
    <Runtime
      items={options}
      value={value}
      onChange={(nextValue) => onChange(nextValue as T)}
      labelledBy={labelledBy}
      ariaLabel={ariaLabel}
      trackColor="#15111F"
      thumbColor={thumbColor}
      textColor="#B8AED0"
      activeTextColor="#FFFFFF"
      size={size}
      radius={10}
      inset={3}
      equalSlots={equalSlots}
      stretch={100}
      squash={3}
      disabled={disabled}
      className={`ncraft-rubber-segment${fullWidth ? '' : ' ncraft-rubber-segment--inline'}${className ? ` ${className}` : ''}`}
    />
  );
}
