import type { JSX } from "react";
import { useId } from "react";

export function CheckboxField({
  label,
  hint,
  checked,
  onChange,
  disabled,
  name,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
}): JSX.Element {
  const hintId = `${useId()}-hint`;
  return (
    <label className="ds-checkbox">
      <input
        type="checkbox"
        name={name}
        checked={checked}
        disabled={disabled}
        aria-describedby={hint ? hintId : undefined}
        onChange={(e) => { onChange(e.target.checked); }}
      />
      <span>
        <span className="text-foreground">{label}</span>
        {hint && <span id={hintId} className="text-muted block text-sm">{hint}</span>}
      </span>
    </label>
  );
}
