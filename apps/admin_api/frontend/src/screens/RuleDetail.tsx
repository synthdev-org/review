import type { JSX } from "react";
import { useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import * as api from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { InlineAlert } from "../components/InlineAlert";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { ErrorState, LoadingState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import { useAsyncData } from "../hooks/useAsyncData";
import type { ArchitectureRule } from "../api/types";
import { PRIMARY_ACTION, type RuleAction } from "./RuleRow";
import { KIND_LABEL, SOURCE_LABEL, STATUS_LABEL, findRule, ruleSummary, statusIntent, useRepos, writeErrorMessage } from "./ruleShared";

const SUCCESS: Record<RuleAction, string> = {
  approve: "Rule approved.", reject: "Rule rejected.", enable: "Rule enabled.", disable: "Rule disabled.",
};
const when = (iso: string) => new Date(iso).toLocaleString();

export function RuleDetailScreen(): JSX.Element {
  const { id = "" } = useParams();
  const { isAdmin, handleSessionExpired } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const handed = location.state as { rule?: ArchitectureRule; notice?: string } | null;
  const { state, reload } = useAsyncData(() => findRule(id, handed?.rule), [id]);
  const { repoName } = useRepos();
  const [updated, setUpdated] = useState<ArchitectureRule | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(
    handed?.notice ? { kind: "success", text: handed.notice } : null
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const crumbs = [{ label: "Architecture rules", to: "/rules" }];
  if (state.status === "loading") return <LoadingState label="Loading rule…" />;
  if (state.status === "error") {
    return (
      <div>
        <Breadcrumbs items={[...crumbs, { label: "Rule" }]} />
        <ErrorState title="Couldn’t load this rule" message={state.message} onRetry={reload} />
      </div>
    );
  }
  const rule = updated ?? state.data;
  const summary = ruleSummary(rule);
  const primary = PRIMARY_ACTION[rule.status];

  async function act(action: RuleAction) {
    setBusy(true);
    try {
      setUpdated(await api.setArchitectureRuleStatus(rule.id, action));
      setMessage({ kind: "success", text: SUCCESS[action] });
    } catch (error) {
      const text = writeErrorMessage(error, handleSessionExpired);
      if (text) setMessage({ kind: "error", text });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.deleteArchitectureRule(rule.id);
      void navigate("/rules", { state: { notice: "Rule deleted." } });
    } catch (error) {
      const text = writeErrorMessage(error, handleSessionExpired);
      if (text) setMessage({ kind: "error", text });
      setConfirmDelete(false);
      setBusy(false);
    }
  }

  const row = (label: string, value: JSX.Element | string) => (
    <div className="flex flex-col gap-1 py-2">
      <dt className="text-muted text-sm">{label}</dt>
      <dd className="m-0 [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );

  return (
    <div>
      <Breadcrumbs items={[...crumbs, { label: summary }]} />
      <h1>{KIND_LABEL[rule.kind]} rule</h1>
      {!isAdmin && <ReadOnlyNotice />}
      {message && (
        <InlineAlert kind={message.kind} onDismiss={() => { setMessage(null); }}>{message.text}</InlineAlert>
      )}
      <dl className="ds-card p-4">
        {rule.kind === "boundary" ? (
          <>
            {row("Source prefix", rule.source_pattern ?? "")}
            {row("Target prefix", rule.target_pattern ?? "")}
            {row("Meaning", `Files under ${rule.source_pattern ?? ""} must not import from ${rule.target_pattern ?? ""}.`)}
          </>
        ) : (
          row("Guidance", <span className="whitespace-pre-wrap">{rule.guidance_text}</span>)
        )}
        {row("Repository", repoName(rule.repo_id))}
        {row("Status", <StatusBadge intent={statusIntent(rule.status)}>{STATUS_LABEL[rule.status]}</StatusBadge>)}
        {row("Source", SOURCE_LABEL[rule.source])}
        {rule.source === "inferred" &&
          row("Evidence", `${String(rule.evidence_file_count ?? 0)} files, ${String(rule.evidence_import_count ?? 0)} imports`)}
        {row("Created", when(rule.created_at))}
        {row("Updated", when(rule.updated_at))}
      </dl>
      {isAdmin && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="ds-button" type="button" disabled={busy} onClick={() => void act(primary.action)}>{primary.label}</button>
          {rule.status === "pending" && (
            <button className="ds-button" data-intent="secondary" type="button" disabled={busy} onClick={() => void act("reject")}>Reject</button>
          )}
          {rule.source === "authored" && (
            <Link className="ds-button" data-intent="secondary" to={`/rules/${encodeURIComponent(rule.id)}/edit`} state={{ rule }}>Edit</Link>
          )}
          {rule.source === "authored" && (
            <button className="ds-button" data-intent="secondary" type="button" disabled={busy} onClick={() => { setConfirmDelete(true); }}>Delete</button>
          )}
        </div>
      )}
      {confirmDelete && (
        <ConfirmDialog title="Delete this rule?" body={`"${summary}" will be removed for good. To keep a record, disable the rule instead.`}
          confirmLabel="Delete rule" danger busy={busy} onConfirm={() => void remove()} onCancel={() => { setConfirmDelete(false); }} />
      )}
    </div>
  );
}
