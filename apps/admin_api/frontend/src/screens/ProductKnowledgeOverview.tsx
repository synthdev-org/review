import type { JSX } from "react";

import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { StatusBadge } from "../components/StatusBadge";

// Read view of the provider for one scope: what is in effect, where it comes from, and the actions.

export interface OverviewProps {
  status: "none" | "disabled" | "active";
  /** Server-computed sentence about the effective provider. */
  preview: string;
  /** Saved values at this scope (null = nothing saved here, so nothing to edit or remove). */
  details: { label: string; value: string }[] | null;
  /** Fresh, successful test of the saved values. */
  tested: boolean;
  isAdmin: boolean;
  inherited: boolean;
  onEdit: () => void;
  onRemove: () => void;
}

const BADGE = {
  none: { intent: "neutral", text: "Not configured" },
  disabled: { intent: "warning", text: "Disabled" },
  active: { intent: "success", text: "Active" },
} as const;

export function ProductKnowledgeOverview({
  status,
  preview,
  details,
  tested,
  isAdmin,
  inherited,
  onEdit,
  onRemove,
}: OverviewProps): JSX.Element {
  const badge = BADGE[status];
  return (
    <div className="flex flex-col gap-3">
      {!isAdmin && <ReadOnlyNotice />}
      <p className="my-0 flex flex-wrap items-center gap-2" data-testid="pk-effective-preview">
        <StatusBadge intent={badge.intent}>{badge.text}</StatusBadge>
        {tested && <StatusBadge intent="success">Tested</StatusBadge>}
        <span className="text-muted">{preview}</span>
      </p>
      {details && (
        <dl className="my-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
          {details.map((d) => (
            <div key={d.label} className="contents">
              <dt className="text-muted">{d.label}</dt>
              <dd className="m-0 [overflow-wrap:anywhere]">{d.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="ds-button" data-intent="primary" onClick={onEdit}>
            {details ? "Edit" : inherited ? "Override for this scope" : "Set up provider"}
          </button>
          {details && (
            <button type="button" className="ds-button" data-intent="secondary" onClick={onRemove}>
              Remove override
            </button>
          )}
        </div>
      )}
    </div>
  );
}
