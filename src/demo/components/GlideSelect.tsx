import Runtime from './GlideSelectRuntime.jsx';

export interface GlideSelectOption {
  value: string;
  label: string;
  tag?: string;
}

interface GlideSelectProps {
  options: readonly GlideSelectOption[];
  value: string;
  onChange: (value: string) => void;
  labelledBy?: string;
  describedBy?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  ariaLabel?: string;
  showTags?: boolean;
}

export function GlideSelect({
  options,
  value,
  onChange,
  labelledBy,
  describedBy,
  placeholder = 'Select an option…',
  disabled = false,
  required = false,
  invalid,
  ariaLabel = 'Select option',
  showTags = true,
}: GlideSelectProps) {
  return (
    <Runtime
      options={options}
      value={value}
      onChange={(nextValue) => onChange(nextValue)}
      labelledBy={labelledBy}
      describedBy={describedBy}
      placeholder={placeholder}
      disabled={disabled}
      required={required}
      invalid={invalid}
      ariaLabel={ariaLabel}
      showTags={showTags}
      accentColor="#A78BFA"
      surfaceColor="#1C1728"
      highlightColor="#2C2140"
      textColor="#F3EEFC"
      size="lg"
      radius={11}
      menuWidth={340}
      className="ncraft-glide-select"
    />
  );
}
