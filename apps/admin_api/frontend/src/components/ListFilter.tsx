import type { JSX } from "react";

// A labelled search box for a list; callers filter their own items.
export function ListFilter({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }): JSX.Element {
  return (
    <label className="mb-3 flex max-w-sm flex-col gap-1">
      <span>{label}</span>
      <input className="ds-input" type="search" value={value} onChange={(event) => { onChange(event.target.value); }} />
    </label>
  );
}
