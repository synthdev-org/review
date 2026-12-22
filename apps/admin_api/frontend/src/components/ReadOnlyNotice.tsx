// Shown on screens a Viewer can open but not change. Pick this over
// disabling controls: the reason stays visible and controls stay focusable.
import type { JSX } from "react";

export function ReadOnlyNotice({ children = "You have read-only access. Ask an admin to change this." }: { children?: string }): JSX.Element {
  return (
    <p className="ds-callout text-sm" data-testid="read-only-notice">
      <strong>Read-only:</strong> {children}
    </p>
  );
}
