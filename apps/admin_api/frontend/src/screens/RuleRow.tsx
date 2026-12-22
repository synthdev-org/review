import type { JSX } from "react";
import { Link } from "react-router-dom";

import { StatusBadge } from "../components/StatusBadge";
import type { ArchitectureRule } from "../api/types";
import { KIND_LABEL, SOURCE_LABEL, STATUS_LABEL, ruleSummary, ruleText, statusIntent } from "./ruleShared";

export type RuleAction = "approve" | "reject" | "enable" | "disable";

// The one next step for a status; everything else sits in the overflow menu.
export const PRIMARY_ACTION: Record<ArchitectureRule["status"], { action: RuleAction; label: string }> = {
  pending: { action: "approve", label: "Approve" },
  approved: { action: "disable", label: "Disable" },
  rejected: { action: "enable", label: "Enable" },
};

export function RuleRow(props: {
  rule: ArchitectureRule;
  scope: string;
  isAdmin: boolean;
  busy: boolean;
  selected: boolean;
  onSelect: () => void;
  onAction: (action: RuleAction) => void;
  onAskDelete: () => void;
}): JSX.Element {
  const { rule, isAdmin, busy } = props;
  const summary = ruleSummary(rule);
  const primary = PRIMARY_ACTION[rule.status];
  const menuItem = "ds-button w-full justify-start";
  return (
    <tr>
      {isAdmin && (
        <td>
          {rule.status === "pending" && (
            <label className="inline-flex min-h-11 min-w-11 items-center justify-center align-middle">
              <input type="checkbox" aria-label={`Select rule: ${summary}`} checked={props.selected}
                disabled={busy} onChange={props.onSelect} />
            </label>
          )}
        </td>
      )}
      <td data-label="Rule" className="max-w-md min-w-48 whitespace-normal [overflow-wrap:anywhere]">
        <Link to={`/rules/${encodeURIComponent(rule.id)}`} state={{ rule }} className="line-clamp-3">{ruleText(rule)}</Link>
        {rule.source === "inferred" && (
          <div className="text-muted text-sm">
            Evidence: {rule.evidence_file_count ?? 0} files, {rule.evidence_import_count ?? 0} imports
          </div>
        )}
      </td>
      <td data-label="Kind">{KIND_LABEL[rule.kind]}</td>
      <td data-label="Scope">{props.scope}</td>
      <td data-label="Status"><StatusBadge intent={statusIntent(rule.status)}>{STATUS_LABEL[rule.status]}</StatusBadge></td>
      <td data-label="Source"><StatusBadge>{SOURCE_LABEL[rule.source]}</StatusBadge></td>
      {isAdmin && (
        <td data-label="Actions">
          <div className="flex items-center gap-1.5">
            <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
              aria-label={`${primary.label} rule: ${summary}`} onClick={() => { props.onAction(primary.action); }}>
              {primary.label}
            </button>
            <details className="relative">
              <summary className="ds-button" data-intent="ghost" aria-label={`More actions for rule: ${summary}`}>More</summary>
              <div className="ds-card absolute right-0 z-10 mt-1 flex w-40 flex-col gap-1 p-1">
                {rule.status === "pending" && (
                  <button className={menuItem} data-intent="ghost" type="button" disabled={busy}
                    aria-label={`Reject rule: ${summary}`} onClick={() => { props.onAction("reject"); }}>Reject</button>
                )}
                {rule.source === "authored" && (
                  <Link className={menuItem} data-intent="ghost" to={`/rules/${encodeURIComponent(rule.id)}/edit`} state={{ rule }}
                    aria-label={`Edit rule: ${summary}`}>Edit</Link>
                )}
                {/* An inferred rule is rejected, never deleted: rejection is the "do not propose again" marker. */}
                {rule.source === "authored" && (
                  <button className={menuItem} data-intent="ghost" type="button" disabled={busy}
                    aria-label={`Delete rule: ${summary}`} onClick={props.onAskDelete}>Delete</button>
                )}
                {rule.status !== "pending" && rule.source === "inferred" && (
                  <span className="text-muted px-2 py-1 text-sm">No other actions</span>
                )}
              </div>
            </details>
          </div>
        </td>
      )}
    </tr>
  );
}
