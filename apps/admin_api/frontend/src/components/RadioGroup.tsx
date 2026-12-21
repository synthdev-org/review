import type { JSX } from "react";
import { useId } from "react";

export interface RadioOption {
  value: string;
  label: string;
  description?: string;
}

interface Props {
  legend: string;
  name: string;
  options: RadioOption[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  hint?: string;
  required?: boolean;
  inline?: boolean;
}

// Visible choices for 2-5 exclusive options; native radios give arrow-key behaviour.
export function RadioGroup({ legend, name, options, value, onChange, disabled, hint, required, inline }: Props): JSX.Element {
  const uid = useId();
  const hintId = `${uid}-hint`;
  return (
    <fieldset disabled={disabled} aria-describedby={hint ? hintId : undefined} className="m-0 min-w-0 border-0 p-0">
      <legend className="text-foreground mb-1 p-0 font-medium">
        {legend}
        {required ? <span aria-hidden="true"> *</span> : null}
      </legend>
      {hint ? (
        <p id={hintId} className="text-muted mb-2 text-sm">
          {hint}
        </p>
      ) : null}
      <div className={inline ? "flex flex-wrap gap-x-6 gap-y-1" : "flex flex-col gap-1"}>
        {options.map((o) => {
          const descId = o.description ? `${uid}-${o.value}-desc` : undefined;
          return (
            <label key={o.value} className="flex min-h-11 cursor-pointer items-start py-2">
              <input
                type="radio"
                name={name}
                value={o.value}
                checked={value === o.value}
                required={required}
                aria-describedby={descId}
                onChange={() => onChange(o.value)}
              />
              <span>
                <span className="text-foreground">{o.label}</span>
                {o.description ? (
                  <span id={descId} className="text-muted block text-sm">
                    {o.description}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
