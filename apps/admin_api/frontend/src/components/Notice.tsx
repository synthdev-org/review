// A mutating action's explicit success/error confirmation — distinct from
// the screen simply re-rendering, so the admin never
// has to guess whether their action took effect. `role="status"` for
// success (polite, non-interrupting) vs. `role="alert"` for error
// (assertive — a screen-reader user should hear about a failed mutation
// immediately), matching StateViews.tsx's own role convention.
import type { JSX } from "react";

export interface NoticeValue {
  kind: "success" | "error";
  message: string;
}

export function Notice({
  notice,
  onDismiss,
}: {
  notice: NoticeValue | null;
  onDismiss: () => void;
}): JSX.Element | null {
  if (notice === null) return null;

  return (
    <div
      className={`mb-4 flex items-center justify-between rounded-md px-4 py-2.5 ${
        notice.kind === "error" ? "bg-danger/10 text-danger" : "bg-success/10 text-success"
      }`}
      role={notice.kind === "error" ? "alert" : "status"}
      data-testid="notice"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{notice.message}</span>
      <button
        type="button"
        className="ds-button text-lg text-inherit"
        onClick={onDismiss}
        aria-label="Dismiss notification"
      >
        ×
      </button>
    </div>
  );
}
