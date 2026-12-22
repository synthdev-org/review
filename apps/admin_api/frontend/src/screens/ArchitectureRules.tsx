import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";

import * as api from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { InlineAlert } from "../components/InlineAlert";
import { Notice } from "../components/Notice";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { ArchitectureRule, ArchitectureRuleKind, MemoryStatus } from "../api/types";
import { RuleRow, type RuleAction } from "./RuleRow";
import { KIND_LABEL, PAGE_SIZE, STATUS_HELP, STATUS_LABEL, ruleSummary, ruleText, useRepos, writeErrorMessage } from "./ruleShared";

type StatusTab = MemoryStatus | "all";
type SortKey = "rule" | "kind" | "scope" | "status" | "source";
const TABS: StatusTab[] = ["pending", "approved", "rejected", "all"];
const SUCCESS: Record<RuleAction, string> = {
  approve: "Rule approved.", reject: "Rule rejected.", enable: "Rule enabled.", disable: "Rule disabled.",
};

// US-A18..A20: the architecture rules list. Write controls are hidden for a
// Viewer (`isAdmin`), with a read-only banner saying why. Rule text is plain text only.
export function ArchitectureRulesScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  // Inferred rules awaiting review are the work, so Pending is the default view.
  const requested = params.get("status");
  const tab: StatusTab = TABS.includes(requested as StatusTab) ? (requested as StatusTab) : "pending";
  const status = tab === "all" ? undefined : tab;

  const [query, setQuery] = useState("");
  const [repoFilter, setRepoFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<ArchitectureRuleKind | "">("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "ascending" | "descending" } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState<"approve" | "reject" | null>(null);
  const [deleting, setDeleting] = useState<ArchitectureRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const { repos, repoName, error: repoError, reload: reloadRepos } = useRepos();

  // A saved/deleted rule on another page hands its message over through router state.
  const handedOver = (location.state as { notice?: string } | null)?.notice;
  useEffect(() => { if (handedOver) showSuccess(handedOver); }, [handedOver, showSuccess]);

  // The first page reloads after every write; later pages append and are dropped on reload or tab change.
  const [more, setMore] = useState<{ key: string; rules: ArchitectureRule[] }>({ key: "", rules: [] });
  const fetcher = useCallback(() => api.listArchitectureRules({ status, limit: PAGE_SIZE }), [status]);
  const { state, reload } = useAsyncData(fetcher, [status]);
  const countsFetcher = useCallback(async () => {
    const [pending, approved, rejected] = await Promise.all(
      (["pending", "approved", "rejected"] as const).map((s) => api.listArchitectureRules({ status: s, limit: 1 }))
    );
    return { pending: pending.total, approved: approved.total, rejected: rejected.total };
  }, []);
  const { state: countState, reload: reloadCounts } = useAsyncData(countsFetcher, []);
  const counts = countState.status === "success" ? countState.data : null;
  const refresh = () => { setMore({ key: "", rules: [] }); reload(); reloadCounts(); };

  const loaded = state.status === "success" ? [...state.data.rules, ...(more.key === (status ?? "all") ? more.rules : [])] : [];
  const total = state.status === "success" ? state.data.total : 0;

  async function loadMore() {
    setBusy(true);
    try {
      const next = await api.listArchitectureRules({ status, limit: PAGE_SIZE, offset: loaded.length });
      setMore({ key: status ?? "all", rules: [...(more.key === (status ?? "all") ? more.rules : []), ...next.rules] });
    } catch (error) {
      const message = writeErrorMessage(error, handleSessionExpired);
      if (message) showError(message);
    } finally {
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const scopeOf = (r: ArchitectureRule) => repoName(r.repo_id);
  const visible = loaded.filter(
    (r) =>
      (!repoFilter || r.repo_id === repoFilter) &&
      (!kindFilter || r.kind === kindFilter) &&
      (!needle || `${ruleText(r)} ${scopeOf(r)}`.toLowerCase().includes(needle))
  );
  if (sort) {
    const value = (r: ArchitectureRule) =>
      ({ rule: ruleText(r), kind: r.kind, scope: scopeOf(r), status: r.status, source: r.source })[sort.key];
    visible.sort((a, b) => value(a).localeCompare(value(b)) * (sort.dir === "ascending" ? 1 : -1));
  }
  const filtering = needle !== "" || repoFilter !== "" || kindFilter !== "";
  const pendingIds = visible.filter((r) => r.status === "pending").map((r) => r.id);

  async function runAction(rule: ArchitectureRule, action: RuleAction) {
    setBusy(true);
    try {
      await api.setArchitectureRuleStatus(rule.id, action);
      showSuccess(SUCCESS[action]);
      refresh();
    } catch (error) {
      const message = writeErrorMessage(error, handleSessionExpired);
      if (message) showError(message);
    } finally {
      setBusy(false);
    }
  }

  async function runDelete(rule: ArchitectureRule) {
    setBusy(true);
    try {
      await api.deleteArchitectureRule(rule.id);
      showSuccess("Rule deleted.");
      refresh();
    } catch (error) {
      const message = writeErrorMessage(error, handleSessionExpired);
      if (message) showError(message);
    } finally {
      setBusy(false);
      setDeleting(null);
    }
  }

  // shortcut: one request per rule; add a bulk endpoint to the API.
  async function runBulk(action: "approve" | "reject") {
    setBulkConfirm(null);
    const [verb, pastTense] = action === "approve" ? ["Approving", "approved"] : ["Rejecting", "rejected"];
    setBusy(true);
    const ids = Array.from(selectedIds);
    const failed: string[] = [];
    for (const [index, id] of ids.entries()) {
      setProgress(`${verb} ${String(index + 1)} of ${String(ids.length)}…`);
      try {
        await api.setArchitectureRuleStatus(id, action);
      } catch (error) {
        if (writeErrorMessage(error, handleSessionExpired) === null) {
          setProgress(null);
          setBusy(false);
          return;
        }
        failed.push(id);
      }
    }
    const ok = ids.length - failed.length;
    if (failed.length === 0) {
      showSuccess(`${String(ok)} ${pastTense}.`);
    } else {
      const names = failed.map((id) => {
        const rule = loaded.find((r) => r.id === id);
        return rule ? ruleSummary(rule) : "an unknown rule";
      });
      const shown = names.slice(0, 3).join("; ") + (names.length > 3 ? `; and ${String(names.length - 3)} more` : "");
      showError(`${String(ok)} ${pastTense}, ${String(failed.length)} failed: ${shown}. The failed rules stay selected so you can retry.`);
    }
    setSelectedIds(new Set(failed));
    setProgress(null);
    setBusy(false);
    refresh();
  }

  const sortHeader = (key: SortKey, label: string) => (
    <th scope="col" aria-sort={sort?.key === key ? sort.dir : undefined}>
      <button type="button" className="ds-button" data-intent="ghost"
        onClick={() => { setSort((s) => (s?.key === key && s.dir === "ascending" ? { key, dir: "descending" } : { key, dir: "ascending" })); }}>
        {label}
        {sort?.key === key && <span aria-hidden="true">{sort.dir === "ascending" ? " ▲" : " ▼"}</span>}
      </button>
    </th>
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <h1 className="my-0">Architecture rules</h1>
        {isAdmin && <Link className="ds-button" to="/rules/new">Add rule</Link>}
      </div>
      <p className="text-muted">
        A rule tells the review which imports a path must not use (boundary) or what to watch for in a repository (guidance).
      </p>
      {!isAdmin && <ReadOnlyNotice />}
      <Notice notice={notice} onDismiss={dismiss} />
      {repoError && (
        <InlineAlert kind="error" onRetry={reloadRepos}>
          Could not load repositories: {repoError} Scopes show as ids and the repository filter is empty.
        </InlineAlert>
      )}

      <nav aria-label="Rule status" className="ds-tabs">
        {TABS.map((t) => {
          const n = counts ? (t === "all" ? counts.pending + counts.approved + counts.rejected : counts[t]) : null;
          return (
            <Link key={t} to={`?status=${t}`} aria-current={t === tab ? "page" : undefined}
              onClick={() => { setSelectedIds(new Set()); setSort(null); }}>
              {t === "all" ? "All" : STATUS_LABEL[t]}{n !== null && ` (${String(n)})`}
            </Link>
          );
        })}
      </nav>
      <p className="text-muted">{STATUS_HELP[tab]}</p>

      <div className="mb-4 flex flex-wrap items-end gap-4" role="search">
        <label className="flex flex-col gap-1">
          Search rules
          <input type="search" className="ds-input" value={query} onChange={(e) => { setQuery(e.target.value); }} />
        </label>
        <label className="flex flex-col gap-1">
          Repository
          <select className="ds-select" value={repoFilter} onChange={(e) => { setRepoFilter(e.target.value); }}>
            <option value="">All repositories</option>
            {repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Kind
          <select className="ds-select" value={kindFilter} onChange={(e) => { setKindFilter(e.target.value as ArchitectureRuleKind | ""); }}>
            <option value="">All kinds</option>
            {(Object.keys(KIND_LABEL) as ArchitectureRuleKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
      </div>

      <p role="status" className="mb-2 empty:hidden">{progress}</p>
      {state.status === "loading" && <LoadingState label="Loading architecture rules…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" &&
        (visible.length === 0 ? (
          filtering ? (
            <EmptyState title="No rules match these filters."
              description={total > loaded.length ? "Only the loaded rules were searched. Load more to search further." : undefined}
              action={<button type="button" className="ds-button" data-intent="secondary"
                onClick={() => { setQuery(""); setRepoFilter(""); setKindFilter(""); }}>Clear filters</button>} />
          ) : (
            <EmptyState
              title={tab === "pending" ? "No rules are waiting for review." : "No architecture rules here."}
              description="Rules you add, and rules the review infers from your code, appear here."
              action={isAdmin ? <Link className="ds-button" to="/rules/new">Add rule</Link> : undefined}
            />
          )
        ) : (
          <div className="ds-table-wrap">
            <table>
              <caption className="sr-only">Architecture rules</caption>
              <thead>
                <tr>
                  {isAdmin && (
                    <th scope="col">
                      <label className="inline-flex min-h-11 min-w-11 items-center justify-center align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Select all ${String(pendingIds.length)} loaded pending rules`}
                          checked={pendingIds.length > 0 && pendingIds.every((id) => selectedIds.has(id))}
                          disabled={pendingIds.length === 0 || busy}
                          onChange={() => { setSelectedIds(pendingIds.every((id) => selectedIds.has(id)) ? new Set() : new Set(pendingIds)); }}
                        />
                      </label>
                    </th>
                  )}
                  {sortHeader("rule", "Rule")}
                  {sortHeader("kind", "Kind")}
                  {sortHeader("scope", "Scope")}
                  {sortHeader("status", "Status")}
                  {sortHeader("source", "Source")}
                  {isAdmin && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((rule) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    scope={scopeOf(rule)}
                    isAdmin={isAdmin}
                    busy={busy}
                    selected={selectedIds.has(rule.id)}
                    onSelect={() => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (!next.delete(rule.id)) next.add(rule.id);
                        return next;
                      });
                    }}
                    onAction={(action) => void runAction(rule, action)}
                    onAskDelete={() => { setDeleting(rule); }}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {state.status === "success" && (
        <p className="text-muted">
          Showing {loaded.length} of {total} rules.{" "}
          {total > loaded.length && (
            <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
              onClick={() => void loadMore()}>
              Load more
            </button>
          )}
          {isAdmin && total > loaded.length && " Selecting all covers the loaded rows only."}
        </p>
      )}

      {isAdmin && selectedIds.size > 0 && (
        <div className="ds-bulkbar" role="region" aria-label="Bulk actions">
          <span>{selectedIds.size} selected</span>
          <button className="ds-button" type="button" disabled={busy} onClick={() => { setBulkConfirm("approve"); }}>
            Approve {selectedIds.size} selected
          </button>
          <button className="ds-button" data-intent="secondary" type="button" disabled={busy}
            onClick={() => { setBulkConfirm("reject"); }}>
            Reject {selectedIds.size} selected
          </button>
          <button className="ds-button" data-intent="ghost" type="button" disabled={busy}
            onClick={() => { setSelectedIds(new Set()); }}>
            Clear selection
          </button>
        </div>
      )}

      {bulkConfirm && (
        <ConfirmDialog
          title={`${bulkConfirm === "approve" ? "Approve" : "Reject"} ${String(selectedIds.size)} rules?`}
          body={bulkConfirm === "approve"
            ? "Approved rules are applied to every review of their repository."
            : "Rejected rules are not applied and are not proposed again. You can enable them later."}
          confirmLabel={bulkConfirm === "approve" ? "Approve" : "Reject"}
          danger={bulkConfirm === "reject"}
          onConfirm={() => void runBulk(bulkConfirm)}
          onCancel={() => { setBulkConfirm(null); }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this rule?"
          body={`"${ruleSummary(deleting)}" will be removed for good. To keep a record, disable the rule instead.`}
          confirmLabel="Delete rule"
          danger
          busy={busy}
          onConfirm={() => void runDelete(deleting)}
          onCancel={() => { setDeleting(null); }}
        />
      )}
    </div>
  );
}
