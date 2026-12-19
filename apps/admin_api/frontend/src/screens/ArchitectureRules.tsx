import type { JSX } from "react";
import { useCallback, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { useAuth } from "../auth/AuthContext";
import type { ArchitectureRule, ArchitectureRuleKind, MemoryStatus } from "../api/types";

// Mirror memory/architecture_rule.py; the API stays the authority.
const MAX_PATTERN_LENGTH = 512;
const MAX_GUIDANCE_LENGTH = 2000;
const PAGE_SIZE = 200;

const STATUS_FILTERS: { label: string; value: MemoryStatus | "" }[] = [
  { label: "All", value: "" },
  { label: "Pending", value: "pending" },
  { label: "Approved", value: "approved" },
  { label: "Rejected", value: "rejected" },
];

type Field = "repo" | "source" | "target" | "guidance";
type FormErrors = Partial<Record<Field, string>>;

interface FormValues {
  repoId: string;
  kind: ArchitectureRuleKind;
  source: string;
  target: string;
  guidance: string;
}

function validate(values: FormValues, editing: boolean): FormErrors {
  const errors: FormErrors = {};
  if (!editing && !values.repoId) errors.repo = "Choose a repository.";
  if (values.kind === "boundary") {
    for (const [field, label, value] of [
      ["source", "Source prefix", values.source],
      ["target", "Target prefix", values.target],
    ] as const) {
      if (value.trim() === "") errors[field] = `${label} is required.`;
      else if (value.length > MAX_PATTERN_LENGTH)
        errors[field] = `${label} must be at most ${MAX_PATTERN_LENGTH} characters.`;
    }
    // Mirrors the server's normalisation (memory/architecture_rule.py normalize_pattern).
    const norm = (v: string) => v.trim().replace(/^(\.\/)+/, "").replace(/\/{2,}/g, "/").replace(/\/+$/, "");
    if (!errors.source && !errors.target && norm(values.source) === norm(values.target))
      errors.target = "Target prefix must differ from the source prefix.";
  } else if (values.guidance.trim() === "") {
    errors.guidance = "Guidance text is required.";
  } else if (values.guidance.length > MAX_GUIDANCE_LENGTH) {
    errors.guidance = `Guidance text must be at most ${MAX_GUIDANCE_LENGTH} characters.`;
  }
  return errors;
}

const statusIntent = (status: MemoryStatus) =>
  status === "approved" ? "success" : status === "pending" ? "warning" : "neutral";

// US-A18..A20: the architecture rules screen. Every write control is hidden
// for a Viewer (`isAdmin`), not disabled. Rule text renders as plain text only.
export function ArchitectureRulesScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "">("");
  const [formOpen, setFormOpen] = useState(false);
  // The rule object itself, so a reload (Load more, row action) cannot unmount the open form.
  const [editing, setEditing] = useState<ArchitectureRule | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const { notice, showSuccess, showError, dismiss } = useNotice();

  // Pages accumulate ("Load more"), so bulk actions can reach every pending rule.
  const [pageCount, setPageCount] = useState(1);
  const fetcher = useCallback(async () => {
    const status = statusFilter || undefined;
    const first = await api.listArchitectureRules({ status, limit: PAGE_SIZE });
    const rules = [...first.rules];
    for (let page = 1; page < pageCount && rules.length < first.total; page += 1) {
      const next = await api.listArchitectureRules({ status, limit: PAGE_SIZE, offset: page * PAGE_SIZE });
      rules.push(...next.rules);
    }
    return { rules, total: first.total };
  }, [statusFilter, pageCount]);
  const { state, reload } = useAsyncData(fetcher, [statusFilter, pageCount]);
  // Scope picker and repo names reuse the config tree (plan assumption 4).
  const repoFetcher = useCallback(async () => {
    const tree = await api.getConfig();
    return tree.orgs.flatMap((org) => org.repos.map((r) => ({ id: r.id, name: `${org.name} / ${r.name}` })));
  }, []);
  const { state: repoState } = useAsyncData(repoFetcher, []);
  const repos = repoState.status === "success" ? repoState.data : [];
  const total = state.status === "success" ? state.data.total : 0;
  const repoName = (id: string | null) => repos.find((r) => r.id === id)?.name ?? id ?? "-";

  async function run(action: () => Promise<unknown>, success: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      showSuccess(success);
      reload();
      return true;
    } catch (error) {
      if (isSessionExpiredError(error)) handleSessionExpired();
      else showError(error instanceof ApiError ? error.detail : "action failed");
      return false;
    } finally {
      setBusy(false);
      setConfirmingDeleteId(null);
    }
  }

  async function runBulk(action: "approve" | "reject", pastTense: string) {
    setBusy(true);
    let failed = 0;
    const ids = Array.from(selectedIds);
    for (const id of ids) {
      try {
        await api.setArchitectureRuleStatus(id, action);
      } catch (error) {
        if (isSessionExpiredError(error)) {
          handleSessionExpired();
          setBusy(false);
          return;
        }
        failed += 1;
      }
    }
    const ok = ids.length - failed;
    if (failed === 0) showSuccess(`${ok} ${pastTense}.`);
    else showError(`${ok} ${pastTense}, ${failed} failed.`);
    setSelectedIds(new Set());
    setBusy(false);
    reload();
  }

  const rules =
    state.status === "success"
      ? // Pending inferred proposals first; Array.sort is stable so the API order holds otherwise.
        [...state.data.rules].sort(
          (a, b) => Number(b.status === "pending") - Number(a.status === "pending")
        )
      : [];
  const pendingIds = rules.filter((r) => r.status === "pending").map((r) => r.id);

  return (
    <div>
      <h1>Architecture rules</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="rule-status-filter">Status</label>
        <select
          className="ds-select"
          id="rule-status-filter"
          value={statusFilter}
          onChange={(event) => {
            // Same handler as the filter, so one render and one fetch (no stale pageCount).
            setStatusFilter(event.target.value as MemoryStatus | "");
            setPageCount(1);
            setSelectedIds(new Set());
          }}
        >
          {STATUS_FILTERS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {isAdmin && !formOpen && !editing && (
          <button className="ds-button" type="button" onClick={() => { setFormOpen(true); }}>
            Add rule
          </button>
        )}
      </div>

      {isAdmin && (formOpen || editing) && (
        <RuleForm
          key={editing?.id ?? "new"}
          rule={editing}
          repos={repos}
          busy={busy}
          onCancel={() => { setFormOpen(false); setEditing(null); }}
          onSubmit={async (values) => {
            const body =
              values.kind === "boundary"
                ? { source_pattern: values.source, target_pattern: values.target }
                : { guidance_text: values.guidance };
            const ok = editing
              ? await run(() => api.editArchitectureRule(editing.id, body), "Rule updated.")
              : await run(
                  () => api.createArchitectureRule(values.repoId, { kind: values.kind, ...body }),
                  "Rule created."
                );
            if (ok) { setFormOpen(false); setEditing(null); }
          }}
        />
      )}

      {isAdmin && selectedIds.size > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" role="region" aria-label="Bulk actions">
          <span>{selectedIds.size} selected</span>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => void runBulk("approve", "approved")}>
            Approve selected
          </button>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => void runBulk("reject", "rejected")}>
            Reject selected
          </button>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => { setSelectedIds(new Set()); }}>
            Clear selection
          </button>
        </div>
      )}

      {repoState.status === "error" && (
        <p role="alert" className="text-danger">
          Could not load repositories: {repoState.message} Scopes show as ids and Add rule has no repository list.
        </p>
      )}
      {state.status === "success" && total > rules.length && (
        <p>
          Showing {rules.length} of {total} rules.{" "}
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => { setPageCount((n) => n + 1); }}>
            Load more
          </button>
          {statusFilter === "" && (
            // Under "All" the loaded page may hold only some pending rules: switch to the
            // Pending filter and fetch every page so "Select all pending" reaches them all.
            <>
              {" "}
              <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
                onClick={() => {
                  setStatusFilter("pending");
                  setPageCount(Number.MAX_SAFE_INTEGER); // the fetcher stops at total
                  setSelectedIds(new Set());
                }}>
                Load all pending
              </button>
            </>
          )}
        </p>
      )}
      {state.status === "loading" && <LoadingState label="Loading architecture rules…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" &&
        (rules.length === 0 ? (
          <EmptyState
            title="No architecture rules yet."
            description={
              "A rule tells the review which imports a package must not use (boundary) or what to watch for in a repository (guidance)." +
              (isAdmin ? " Choose Add rule to create one." : "")
            }
          />
        ) : (
          <table>
            <caption className="sr-only">Architecture rules</caption>
            <thead>
              <tr>
                {isAdmin && (
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label="Select all pending rules"
                      checked={pendingIds.length > 0 && pendingIds.every((id) => selectedIds.has(id))}
                      disabled={pendingIds.length === 0 || busy}
                      onChange={() =>
                        { setSelectedIds(
                          pendingIds.every((id) => selectedIds.has(id)) ? new Set() : new Set(pendingIds)
                        ); }
                      }
                    />
                  </th>
                )}
                <th scope="col">Kind</th>
                <th scope="col">Rule</th>
                <th scope="col">Scope</th>
                <th scope="col">Status</th>
                <th scope="col">Source</th>
                {isAdmin && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  scope={repoName(rule.repo_id)}
                  isAdmin={isAdmin}
                  busy={busy}
                  selected={selectedIds.has(rule.id)}
                  confirmingDelete={confirmingDeleteId === rule.id}
                  onSelect={() =>
                    { setSelectedIds((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(rule.id)) next.add(rule.id);
                      return next;
                    }); }
                  }
                  onStatus={(action, msg) => void run(() => api.setArchitectureRuleStatus(rule.id, action), msg)}
                  onEdit={() => { setFormOpen(false); setEditing(rule); }}
                  onAskDelete={() => { setConfirmingDeleteId(rule.id); }}
                  onCancelDelete={() => { setConfirmingDeleteId(null); }}
                  onDelete={() => void run(() => api.deleteArchitectureRule(rule.id), "Rule deleted.")}
                />
              ))}
            </tbody>
          </table>
        ))}
    </div>
  );
}

function RuleRow(props: {
  rule: ArchitectureRule;
  scope: string;
  isAdmin: boolean;
  busy: boolean;
  selected: boolean;
  confirmingDelete: boolean;
  onSelect: () => void;
  onStatus: (action: "enable" | "disable" | "approve" | "reject", message: string) => void;
  onEdit: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}): JSX.Element {
  const { rule, isAdmin, busy } = props;
  const pending = rule.status === "pending";
  const btn = (label: string, onClick: () => void, extra = "") => (
    <button className={`ds-button ${extra}`.trim()} data-intent="secondary" type="button" disabled={busy} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <tr>
      {isAdmin && (
        <td>
          {pending && (
            <input type="checkbox" aria-label={`Select rule ${rule.id}`} checked={props.selected}
              disabled={busy} onChange={props.onSelect} />
          )}
        </td>
      )}
      <td data-label="Kind">{rule.kind}</td>
      <td data-label="Rule">
        {rule.kind === "boundary" ? (
          <span>
            {rule.source_pattern} must not import {rule.target_pattern}
          </span>
        ) : (
          <span>{rule.guidance_text}</span>
        )}
        {rule.source === "inferred" && (
          <div className="text-muted">
            Evidence: {rule.evidence_file_count ?? 0} files, {rule.evidence_import_count ?? 0} imports
          </div>
        )}
      </td>
      <td data-label="Scope">{props.scope}</td>
      <td data-label="Status">
        <span className="ds-badge" data-intent={statusIntent(rule.status)}>{rule.status}</span>
      </td>
      <td data-label="Source"><span className="ds-badge" data-intent="neutral">{rule.source}</span></td>
      {isAdmin && (
        <td data-label="Actions">
          <div className="flex flex-wrap items-center gap-1.5">
            {pending && btn("Approve", () => { props.onStatus("approve", "Rule approved."); })}
            {pending && btn("Reject", () => { props.onStatus("reject", "Rule rejected."); })}
            {rule.status === "approved" &&
              btn("Disable", () => { props.onStatus("disable", "Rule disabled."); })}
            {rule.status === "rejected" &&
              btn("Enable", () => { props.onStatus("enable", "Rule enabled."); })}
            {rule.source === "authored" && btn("Edit", props.onEdit)}
            {props.confirmingDelete ? (
              <>
                <span>Delete this rule?</span>
                {btn("Confirm delete", props.onDelete, "text-danger")}
                {btn("Cancel", props.onCancelDelete)}
              </>
            ) : (
              // An inferred rule is rejected, never deleted: rejection is the "do not propose again" marker.
              rule.source !== "inferred" &&
              btn("Delete", props.onAskDelete, "text-danger")
            )}
          </div>
        </td>
      )}
    </tr>
  );
}

function RuleForm(props: {
  rule: ArchitectureRule | null;
  repos: { id: string; name: string }[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (values: FormValues) => void | Promise<void>;
}): JSX.Element {
  const { rule } = props;
  const [values, setValues] = useState<FormValues>({
    repoId: rule?.repo_id ?? "",
    kind: rule?.kind ?? "boundary",
    source: rule?.source_pattern ?? "",
    target: rule?.target_pattern ?? "",
    guidance: rule?.guidance_text ?? "",
  });
  const [errors, setErrors] = useState<FormErrors>({});
  const refs = {
    repo: useRef<HTMLSelectElement>(null),
    source: useRef<HTMLInputElement>(null),
    target: useRef<HTMLInputElement>(null),
    guidance: useRef<HTMLTextAreaElement>(null),
  };
  const set = (patch: Partial<FormValues>) => { setValues((v) => ({ ...v, ...patch })); };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const found = validate(values, rule !== null);
    setErrors(found);
    const first = (["repo", "source", "target", "guidance"] as const).find((f) => found[f]);
    if (first) {
      refs[first].current?.focus();
      return;
    }
    void props.onSubmit(values);
  }

  const err = (f: Field) => errors[f] ? { "aria-invalid": true, "aria-describedby": `rule-${f}-error` } : {};
  const errMsg = (f: Field) => errors[f] && <p id={`rule-${f}-error`} className="text-danger">{errors[f]}</p>;

  return (
    <form className="ds-card mb-4 flex flex-col gap-3 p-4" onSubmit={submit} noValidate aria-label={rule ? "Edit rule" : "Add rule"}>
      <h2>{rule ? "Edit rule" : "Add rule"}</h2>
      {!rule && (
        <>
          <label htmlFor="rule-repo">Repository</label>
          <select ref={refs.repo} id="rule-repo" className="ds-select" value={values.repoId}
            onChange={(e) => { set({ repoId: e.target.value }); }} {...err("repo")}>
            <option value="">Select a repository</option>
            {props.repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          {errMsg("repo")}
          <label htmlFor="rule-kind">Kind</label>
          <select id="rule-kind" className="ds-select" value={values.kind}
            onChange={(e) => { set({ kind: e.target.value as ArchitectureRuleKind }); }}>
            <option value="boundary">boundary</option>
            <option value="guidance">guidance</option>
          </select>
        </>
      )}
      {values.kind === "boundary" ? (
        <>
          <label htmlFor="rule-source">Source prefix</label>
          <input ref={refs.source} id="rule-source" className="ds-input" value={values.source}
            onChange={(e) => { set({ source: e.target.value }); }} {...err("source")} />
          {errMsg("source")}
          <label htmlFor="rule-target">Target prefix</label>
          <input ref={refs.target} id="rule-target" className="ds-input" value={values.target}
            onChange={(e) => { set({ target: e.target.value }); }} {...err("target")} />
          {errMsg("target")}
        </>
      ) : (
        <>
          <label htmlFor="rule-guidance">Guidance text</label>
          <textarea ref={refs.guidance} id="rule-guidance" className="ds-input" rows={4} value={values.guidance}
            onChange={(e) => { set({ guidance: e.target.value }); }} {...err("guidance")} />
          <p aria-live="polite">{values.guidance.length} / {MAX_GUIDANCE_LENGTH} characters</p>
          {errMsg("guidance")}
        </>
      )}
      <div className="flex gap-2">
        <button className="ds-button" type="submit" disabled={props.busy}>Save</button>
        <button className="ds-button" data-intent="secondary" type="button" onClick={props.onCancel}>Cancel</button>
      </div>
    </form>
  );
}
