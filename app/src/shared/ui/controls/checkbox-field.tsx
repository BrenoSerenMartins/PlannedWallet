import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

type CheckboxFieldProps = {
  className?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
} & ({ children: ReactNode; label?: never } | { children?: never; label: string });

export function CheckboxField({
  children,
  className = '',
  label,
  checked,
  disabled,
  onChange,
}: CheckboxFieldProps) {
  return (
    <label className={`checkbox-field${label ? ' checkbox-field-icon' : ''} ${className}`}>
      <span className="checkbox-field-control">
        <input
          type="checkbox"
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="checkbox-field-mark" aria-hidden="true">
          <Check size={14} />
        </span>
      </span>
      {children && <span className="checkbox-field-text">{children}</span>}
    </label>
  );
}
