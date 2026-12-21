import type { JSX } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { Notice } from "../components/Notice";
import { RadioGroup } from "../components/RadioGroup";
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
  { label: "Pending", value: "pending" },
  { label: "Approved", value: "approved" },
  { label: "Rejected", value: "rejected" },
  { label: "All", value: "" },
];

const STATUS_LABEL: Record<MemoryStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const KIND_LABEL: Record<ArchitectureRuleKind, string> = { boundary: "Boundary", guidance: "Guidance" };
const SOURCE_LABEL: Record<ArchitectureRule["source"], string> = { authored: "Authored", inferred: "Inferred" };
const LONG_TEXT = 160;

// Plain-text description of a rule, used in accessible names so they never show UUIDs.
function ruleSummary(rule: ArchitectureRule): string {
  if (rule.kind === "boundary") return `${rule.source_pattern} must not import ${rule.target_pattern}`;
  const text = rule.guidance_text ?? "";
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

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
  status === "approved" ? "success" : status === "pending" ? "warning" : "danger";

// US-A18..A20: the architecture rules screen. Every write control is hidden
// for a Viewer (`isAdmin`), not disabled. Rule text renders as plain text only.
export function ArchitectureRulesScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  // Inferred rules awaiting review are the work, so Pending is the default view.
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "">("pending");
  const [formOpen, setFormOpen] = useState(false);
  // The rule object itself, so a reload (Load more, row action) cannot unmount the open form.
  const [editing, setEditing] = useState<ArchitectureRule | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const root = useRef<HTMLDivElement>(null);
  // Which trigger ("add" or a rule id) gets focus back once the form closes.
  const restoreFocusTo = useRef<string | null>(null);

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

  const formShown = isAdmin && (formOpen || editing !== null);
  useEffect(() => {
    if (formShown || restoreFocusTo.current === null) return;
    const key = restoreFocusTo.current;
    // The trigger may not be rendered yet (list reloading): keep the request until it is.
    const target = root.current?.querySelector<HTMLElement>(`[data-focus-key="${key}"]`);
    if (target) {
      target.focus();
      restoreFocusTo.current = null;
    }
  });

  function closeForm() {
    restoreFocusTo.current = editing ? editing.id : "add";
    setFormOpen(false);
    setEditing(null);
  }

  async function run(action: () => Promise<unknown>, success: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      showSuccess(success);
      reload();
      return true;
    } catch (error) {
      if (isSessionExpiredError(error)) handleSessionExpired();
      else showError(error instanceof ApiError ? error.detail : "The action failed. Try again.");
      return false;
    } finally {
      setBusy(false);
      setConfirmingDeleteId(null);
    }
  }

  async function runBulk(action: "approve" | "reject") {
    const [verb, pastTense] = action === "approve" ? ["Approving", "approved"] : ["Rejecting", "rejected"];
    setBusy(true);
    const ids = Array.from(selectedIds);
    const failed: string[] = [];
    for (const [index, id] of ids.entries()) {
      setProgress(`${verb} ${index + 1} of ${ids.length}…`);
      try {
        await api.setArchitectureRuleStatus(id, action);
      } catch (error) {
        if (isSessionExpiredError(error)) {
          handleSessionExpired();
          setProgress(null);
          setBusy(false);
          return;
        }
        failed.push(id);
      }
    }
    const ok = ids.length - failed.length;
    if (failed.length === 0) {
      showSuccess(`${ok} ${pastTense}.`);
    } else {
      const names = failed.map((id) => {
        const rule = rules.find((r) => r.id === id);
        return rule ? ruleSummary(rule) : "an unknown rule";
      });
      const shown = names.slice(0, 3).join("; ") + (names.length > 3 ? `; and ${names.length - 3} more` : "");
      showError(`${ok} ${pastTense}, ${failed.length} failed: ${shown}. The failed rules stay selected so you can retry.`);
    }
    setSelectedIds(new Set(failed));
    setProgress(null);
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
    <div ref={root}>
      <h1>Architecture rules</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <RadioGroup
          legend="Status"
          name="rule-status-filter"
          inline
          value={statusFilter}
          options={STATUS_FILTERS.map((o) => ({ value: o.value, label: o.label }))}
          disabled={busy}
          onChange={(value) => {
            // Same handler as the filter, so one render and one fetch (no stale pageCount).
            setStatusFilter(value as MemoryStatus | "");
            setPageCount(1);
            setSelectedIds(new Set());
          }}
        />
        {isAdmin && !formOpen && !editing && (
          <button className="ds-button" type="button" data-focus-key="add"
            onClick={() => { restoreFocusTo.current = null; setFormOpen(true); }}>
            Add rule
          </button>
        )}
      </div>

      {formShown && (
        <RuleForm
          key={editing?.id ?? "new"}
          rule={editing}
          repos={repos}
          busy={busy}
          onCancel={closeForm}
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
            if (ok) closeForm();
          }}
        />
      )}

      {isAdmin && selectedIds.size > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" role="region" aria-label="Bulk actions">
          <span>{selectedIds.size} selected</span>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => void runBulk("approve")}>
            Approve {selectedIds.size} selected
          </button>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => void runBulk("reject")}>
            Reject {selectedIds.size} selected
          </button>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => { setSelectedIds(new Set()); }}>
            Clear selection
          </button>
        </div>
      )}
      <p role="status" className="mb-4 empty:hidden">{progress}</p>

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
            title={statusFilter === "pending" ? "No rules are waiting for review." : "No architecture rules here."}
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
                    <label className="inline-flex min-h-11 min-w-11 items-center justify-center align-middle"
                      title="Applies to the rows loaded on this page">
                      <input
                        type="checkbox"
                        aria-label={`Select all ${pendingIds.length} loaded pending rules`}
                        checked={pendingIds.length > 0 && pendingIds.every((id) => selectedIds.has(id))}
                        disabled={pendingIds.length === 0 || busy}
                        onChange={() =>
                          { setSelectedIds(
                            pendingIds.every((id) => selectedIds.has(id)) ? new Set() : new Set(pendingIds)
                          ); }
                        }
                      />
                    </label>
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
                  onEdit={() => { restoreFocusTo.current = null; setFormOpen(false); setEditing(rule); }}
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
  const summary = ruleSummary(rule);
  const [expanded, setExpanded] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    // Move focus into the confirmation; hand it back to Delete when it closes.
    if (props.confirmingDelete) cancelRef.current?.focus();
    else if (wasConfirming.current) deleteRef.current?.focus();
    wasConfirming.current = props.confirmingDelete;
  }, [props.confirmingDelete]);
  const btn = (label: string, onClick: () => void, extra = "", ref?: React.Ref<HTMLButtonElement>, key?: string) => (
    <button className={`ds-button ${extra}`.trim()} data-intent="secondary" type="button" disabled={busy}
      ref={ref} data-focus-key={key} aria-label={`${label} rule: ${summary}`} onClick={onClick}>
      {label}
    </button>
  );
  const text = rule.kind === "boundary" ? `${rule.source_pattern} must not import ${rule.target_pattern}` : (rule.guidance_text ?? "");
  const long = text.length > LONG_TEXT;
  return (
    <tr>
      {isAdmin && (
        <td>
          {pending && (
            <label className="inline-flex min-h-11 min-w-11 items-center justify-center align-middle">
              <input type="checkbox" aria-label={`Select rule: ${summary}`} checked={props.selected}
                disabled={busy} onChange={props.onSelect} />
            </label>
          )}
        </td>
      )}
      <td data-label="Kind">{KIND_LABEL[rule.kind]}</td>
      <td data-label="Rule" className="max-w-md min-w-48 whitespace-normal [overflow-wrap:anywhere]">
        <span className={long && !expanded ? "line-clamp-3" : undefined}>{text}</span>
        {long && (
          <button type="button" className="ds-button min-h-11" data-intent="ghost" aria-expanded={expanded}
            aria-label={`${expanded ? "Show less" : "Show more"} of rule: ${summary}`}
            onClick={() => { setExpanded((v) => !v); }}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
        {rule.source === "inferred" && (
          <div className="text-muted">
            Evidence: {rule.evidence_file_count ?? 0} files, {rule.evidence_import_count ?? 0} imports
          </div>
        )}
      </td>
      <td data-label="Scope">{props.scope}</td>
      <td data-label="Status">
        <span className="ds-badge" data-intent={statusIntent(rule.status)}>{STATUS_LABEL[rule.status]}</span>
      </td>
      <td data-label="Source"><span className="ds-badge" data-intent="neutral">{SOURCE_LABEL[rule.source]}</span></td>
      {isAdmin && (
        <td data-label="Actions" className="min-w-64">
          <div className="flex min-h-11 flex-wrap items-center gap-1.5">
            {props.confirmingDelete ? (
              <div role="group" aria-label={`Confirm deleting rule: ${summary}`} className="flex flex-wrap items-center gap-1.5">
                <span role="alert">Delete this rule?</span>
                <button className="ds-button text-danger" data-intent="secondary" type="button" disabled={busy}
                  aria-label={`Confirm delete rule: ${summary}`} onClick={props.onDelete}>
                  Confirm delete
                </button>
                <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
                  ref={cancelRef} aria-label={`Cancel deleting rule: ${summary}`} onClick={props.onCancelDelete}>
                  Cancel
                </button>
              </div>
            ) : (
              <>
                {pending && btn("Approve", () => { props.onStatus("approve", "Rule approved."); })}
                {pending && btn("Reject", () => { props.onStatus("reject", "Rule rejected."); })}
                {rule.status === "approved" &&
                  btn("Disable", () => { props.onStatus("disable", "Rule disabled."); })}
                {rule.status === "rejected" &&
                  btn("Enable", () => { props.onStatus("enable", "Rule enabled."); })}
                {rule.source === "authored" && btn("Edit", props.onEdit, "", undefined, rule.id)}
                {/* An inferred rule is rejected, never deleted: rejection is the "do not propose again" marker. */}
                {rule.source !== "inferred" && btn("Delete", props.onAskDelete, "text-danger", deleteRef)}
              </>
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
  const headingRef = useRef<HTMLHeadingElement>(null);
  const refs = {
    repo: useRef<HTMLSelectElement>(null),
    source: useRef<HTMLInputElement>(null),
    target: useRef<HTMLInputElement>(null),
    guidance: useRef<HTMLTextAreaElement>(null),
  };
  useEffect(() => { headingRef.current?.focus(); }, []);
  // Typing clears that field's error; leaving a field validates it.
  const set = (patch: Partial<FormValues>, field?: Field) => {
    setValues((v) => ({ ...v, ...patch }));
    if (field) setErrors((e) => ({ ...e, [field]: undefined }));
  };
  const blur = (field: Field) => { setErrors((e) => ({ ...e, [field]: validate(values, rule !== null)[field] })); };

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

  const describe = (f: Field, hint?: string) => {
    const ids = [hint, errors[f] ? `rule-${f}-error` : undefined].filter(Boolean).join(" ") || undefined;
    return { "aria-invalid": errors[f] ? true : undefined, "aria-describedby": ids };
  };
  const errMsg = (f: Field) => errors[f] && <p id={`rule-${f}-error`} className="text-danger">{errors[f]}</p>;
  const hintClass = "text-muted text-sm";
  const req = <span aria-hidden="true"> *</span>;
  const prefixProps = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false, required: true } as const;
  const title = rule ? "Edit rule" : "Add rule";

  return (
    <form className="ds-card mb-4 flex flex-col gap-3 p-4" onSubmit={submit} noValidate aria-labelledby="rule-form-title">
      <h2 id="rule-form-title" ref={headingRef} tabIndex={-1}>{title}</h2>
      {!rule && (
        <>
          <label htmlFor="rule-repo">Repository{req}</label>
          <select ref={refs.repo} id="rule-repo" className="ds-select" value={values.repoId} required
            onChange={(e) => { set({ repoId: e.target.value }, "repo"); }}
            onBlur={() => { blur("repo"); }} {...describe("repo")}>
            <option value="">Select a repository</option>
            {props.repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          {errMsg("repo")}
          <RadioGroup
            legend="Kind"
            name="rule-kind"
            value={values.kind}
            onChange={(kind) => { set({ kind: kind as ArchitectureRuleKind }); setErrors({}); }}
            options={[
              { value: "boundary", label: "Boundary", description: "Files under the source path must not import from the target path." },
              { value: "guidance", label: "Guidance", description: "A free-text instruction the reviewer applies." },
            ]}
          />
        </>
      )}
      {values.kind === "boundary" ? (
        <>
          <label htmlFor="rule-source">Source prefix{req}</label>
          <p id="rule-source-hint" className={hintClass}>Files under this path must not import from the target path, e.g. apps/web</p>
          <input ref={refs.source} id="rule-source" className="ds-input" value={values.source} {...prefixProps}
            onChange={(e) => { set({ source: e.target.value }, "source"); }}
            onBlur={() => { blur("source"); }} {...describe("source", "rule-source-hint")} />
          {errMsg("source")}
          <label htmlFor="rule-target">Target prefix{req}</label>
          <p id="rule-target-hint" className={hintClass}>The path the source files must not import from, e.g. apps/db</p>
          <input ref={refs.target} id="rule-target" className="ds-input" value={values.target} {...prefixProps}
            onChange={(e) => { set({ target: e.target.value }, "target"); }}
            onBlur={() => { blur("target"); }} {...describe("target", "rule-target-hint")} />
          {errMsg("target")}
        </>
      ) : (
        <>
          <label htmlFor="rule-guidance">Guidance text{req}</label>
          <textarea ref={refs.guidance} id="rule-guidance" className="ds-input" rows={4} value={values.guidance} required
            onChange={(e) => { set({ guidance: e.target.value }, "guidance"); }}
            onBlur={() => { blur("guidance"); }} {...describe("guidance")} />
          <p aria-live="polite">{values.guidance.length} / {MAX_GUIDANCE_LENGTH} characters</p>
          {errMsg("guidance")}
        </>
      )}
      <div className="flex gap-2">
        <button className="ds-button" type="submit" disabled={props.busy}>
          {props.busy ? "Saving..." : rule ? "Save changes" : "Create rule"}
        </button>
        <button className="ds-button" data-intent="secondary" type="button" onClick={props.onCancel}>Cancel</button>
      </div>
    </form>
  );
}
