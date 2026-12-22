// Feedback next to the control it concerns. The kind is spelled out in text
// ("Error:" / "Saved:"), so it never depends on colour alone.
import type { JSX, ReactNode } from "react";

export type AlertKind = "error" | "success" | "info";

const STYLE: Record<AlertKind, string> = {
  error: "bg-danger/10 text-danger",
  success: "bg-success/10 text-success",
  info: "bg-info/10 text-info",
};
const PREFIX: Record<AlertKind, string | null> = { error: "Error:", success: "Saved:", info: null };

export function InlineAlert({
  kind,
  children,
  onRetry,
  onDismiss,
  testId,
}: {
  kind: AlertKind;
  children: ReactNode;
  onRetry?: () => void;
  onDismiss?: () => void;
  testId?: string;
}): JSX.Element {
  return (
    <div
      className={`mb-4 flex items-center justify-between gap-3 rounded-md px-4 py-2.5 ${STYLE[kind]}`}
      role={kind === "error" ? "alert" : "status"}
      data-testid={testId}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {PREFIX[kind] && <strong className="mr-1">{PREFIX[kind]}</strong>}
        <span>{children}</span>
      </span>
      <span className="flex shrink-0 gap-1">
        {onRetry && (
          <button type="button" className="ds-button" data-intent="secondary" onClick={onRetry}>
            Retry
          </button>
        )}
        {onDismiss && (
          <button type="button" className="ds-button text-lg text-inherit" onClick={onDismiss} aria-label="Dismiss notification">
            ×
          </button>
        )}
      </span>
    </div>
  );
}
