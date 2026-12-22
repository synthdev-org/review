// Shared loading/empty/error building blocks every screen uses, so no screen
// silently shows nothing while a request is in flight or has failed.
// `role`/`aria-live` on each keeps a screen-reader user informed of the
// same state a sighted user sees, per the PRD's WCAG 2.1 AA baseline.

import type { JSX, MouseEvent, ReactNode } from "react";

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
  action,
  level = 3,
}: {
  title: string;
  description?: string;
  /** The call to action, e.g. a Link or button that creates the first item. */
  action?: ReactNode;
  level?: 2 | 3 | 4;
}): JSX.Element {
  const Heading = `h${String(level)}` as "h2" | "h3" | "h4";
  return (
    <div className="mb-4 ds-card p-4">
      <Heading className="mt-0">{title}</Heading>
      {description && <p className="text-muted">{description}</p>}
      {action && <p className="mt-2">{action}</p>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  title = "Couldn\u2019t load this screen",
  hint,
}: {
  message: string;
  onRetry?: () => void;
  title?: string;
  hint?: ReactNode;
}): JSX.Element {
  // Retrying replaces this block, which would drop keyboard focus to <body>:
  // park focus on the section heading (or the block itself) first.
  function retry(event: MouseEvent<HTMLButtonElement>): void {
    const box = event.currentTarget.closest<HTMLElement>("[role=alert]");
    const target = box?.closest("section")?.querySelector<HTMLElement>("h2, h3") ?? box;
    target?.setAttribute("tabindex", "-1");
    target?.focus();
    onRetry?.();
  }
  return (
    <div className="mb-4 rounded-md bg-danger/10 p-4 text-danger" role="alert">
      <p className="font-semibold"><span className="mr-1">Error:</span>{title}</p>
      <p>{message}</p>
      {hint && <p className="mt-1">{hint}</p>}
      {onRetry && (
        <button className="ds-button mt-2" data-intent="secondary" type="button" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}
