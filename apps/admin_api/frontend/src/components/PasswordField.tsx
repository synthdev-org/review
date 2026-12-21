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
}

export function PasswordField({ id, name, label, value, onChange, autoComplete, hint, error, required, readOnly, minLength }: Props): JSX.Element {
  const [shown, setShown] = useState(false);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="mb-4">
      <label htmlFor={id} className="mb-1 block font-medium">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-muted mb-1 text-sm">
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
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="ds-button"
          data-intent="secondary"
          aria-pressed={shown}
          aria-label={shown ? "Hide password" : "Show password"}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-danger mt-1 text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
