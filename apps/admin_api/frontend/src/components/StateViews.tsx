// Shared loading/empty/error building blocks every screen uses, so no screen
// silently shows nothing while a request is in flight or has failed.
// `role`/`aria-live` on each keeps a screen-reader user informed of the
// same state a sighted user sees, per the PRD's WCAG 2.1 AA baseline.

import type { JSX } from "react";

export function LoadingState({ label = "Loading…" }: { label?: string }): JSX.Element {
  return (
    <div className="ds-card mb-4 p-4" role="status" aria-live="polite">
      <span className="text-muted">{label}</span>
      <div className="mt-3 flex animate-pulse flex-col gap-2" aria-hidden="true">
        <span className="bg-raised inset-ring-border h-4 w-1/3 rounded-sm inset-ring" />
        <span className="bg-raised inset-ring-border h-4 w-full rounded-sm inset-ring" />
        <span className="bg-raised inset-ring-border h-4 w-2/3 rounded-sm inset-ring" />
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
}: {
  title: string;
  description?: string;
}): JSX.Element {
  return (
    <div className="mb-4 ds-card p-4" role="status">
      <p>{title}</p>
      {description && <p>{description}</p>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  title = "Couldn\u2019t load this screen",
}: {
  message: string;
  onRetry?: () => void;
  title?: string;
}): JSX.Element {
  return (
    <div className="mb-4 rounded-md bg-danger/10 p-4 text-danger" role="alert">
      <p>{title}</p>
      <p>{message}</p>
      {onRetry && (
        <button className="ds-button" data-intent="secondary" type="button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
