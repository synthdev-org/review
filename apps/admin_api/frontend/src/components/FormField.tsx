// One label, one hint, one error, and one aria-describedby for any control:
//   <FormField label="Email" hint="…" error={err} required>{(p) => <input className="ds-input" {...p} />}</FormField>
// The error is linked, not role=alert, unless `announce` is set: use it when
// the field's own error is the only message, so it is spoken once.
import type { JSX, ReactNode } from "react";
import { useId } from "react";

export interface FieldControlProps {
  id: string;
  required?: boolean;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

export function FormField({
  label,
  hint,
  error,
  required,
  announce,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  announce?: boolean;
  children: (props: FieldControlProps) => ReactNode;
}): JSX.Element {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
        {required && <span aria-hidden="true" className="ds-field-required"> *</span>}
      </label>
      {hint && <p id={hintId} className="text-muted my-0 text-sm">{hint}</p>}
      {children({ id, required, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })}
      {error && <p id={errorId} className="text-danger my-0 text-sm" role={announce ? "alert" : undefined}>{error}</p>}
    </div>
  );
}

/** Put once above a form that has required fields. */
export function RequiredLegend(): JSX.Element {
  return <p className="ds-required-legend"><span aria-hidden="true" className="ds-field-required">*</span> Required field</p>;
}
