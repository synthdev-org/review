import type { JSX } from "react";

export type BadgeIntent = "neutral" | "success" | "warning" | "info" | "danger";

export function StatusBadge({ intent = "neutral", children }: { intent?: BadgeIntent; children: string }): JSX.Element {
  return <span className="ds-badge" data-intent={intent}>{children}</span>;
}
