import type { JSX } from "react";
import { useState } from "react";

interface Props {
  id: string;
  name?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  hint?: string;
  error?: string | null;
  required?: boolean;
  readOnly?: boolean;
  minLength?: number;
  /** For a form-level error that is shown elsewhere: marks the field invalid and links to it. */
  announce?: boolean;
  invalid?: boolean;
  describedBy?: string;
}

export function PasswordField({ id, name, label, value, onChange, autoComplete, hint, error, required, readOnly, minLength, announce, invalid, describedBy: extraDescribedBy }: Props): JSX.Element {
  const [shown, setShown] = useState(false);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  // Errors are linked, not role=alert: the screen shows one form-level alert instead.
  // The toggle's name is constant and aria-pressed carries the state.
  const describedBy = [hint ? hintId : null, error ? errorId : null, extraDescribedBy].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-muted my-0 text-sm">
          {hint}
        </p>
      ) : null}
      <div className="flex gap-2">
        <input
          id={id}
          name={name ?? id}
          type={shown ? "text" : "password"}
          className="ds-input min-w-0 flex-1"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required={required}
          readOnly={readOnly}
          minLength={minLength}
          aria-invalid={error || invalid ? true : undefined}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="ds-button"
          data-intent="secondary"
          aria-pressed={shown}
          aria-label={`Show ${label.toLowerCase()}`}
          onClick={() => setShown((s) => !s)}
        >
          Show
        </button>
      </div>
      {error ? (
        <p id={errorId} className="text-danger my-0 text-sm" role={announce ? "alert" : undefined}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
