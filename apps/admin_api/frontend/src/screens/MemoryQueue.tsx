import type { JSX } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Notice } from "../components/Notice";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { StatusBadge } from "../components/StatusBadge";
import { RadioGroup } from "../components/RadioGroup";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { useAuth } from "../auth/AuthContext";
import type { MemoryEntry, MemoryStatus } from "../api/types";

const PAGE_SIZE = 50;
const LONG_TEXT = 140;
const BULK_CHUNK = 25;

type EntryType = "dismissed_finding" | "accepted_fix" | "correction";

const ENTRY_TYPES: { label: string; value: EntryType; description: string }[] = [
  { label: "Dismissed finding", value: "dismissed_finding", description: "Developers rejected a review comment; do not raise it again." },
  { label: "Accepted fix", value: "accepted_fix", description: "Developers acted on a review comment; keep raising it." },
  { label: "Correction", value: "correction", description: "A developer corrected the review; learn from the correction." },
];

const entryTypeLabel = (type: string | null) =>
  ENTRY_TYPES.find((t) => t.value === type)?.label ?? "Not classified yet";

const SIGNAL_LABELS: Record<string, string> = {
  reaction: "Reaction",
  reply: "Reply",
  thread_resolution: "Thread resolution",
};

// raw_signal_detail is free-form JSON from the webhook: reply -> {body},
// reaction -> {emoji}, thread_resolution -> {resolved}. Always rendered as text.
function summarize(entry: MemoryEntry): string {
  const d = entry.raw_signal_detail;
  if (typeof d.body === "string" && d.body.trim()) return d.body.trim();
  if (typeof d.emoji === "string" && d.emoji) return `Reacted with ${d.emoji}`;
  if (typeof d.resolved === "boolean") return d.resolved ? "Thread marked resolved" : "Thread reopened";
  return `Feedback on review comment #${entry.posted_finding_comment_id}`;
}

const excerpt = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

const statusIntent = (status: MemoryStatus) =>
  status === "approved" ? "success" : status === "pending" ? "warning" : "neutral";
const statusLabel = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);

type Confirm =
  | { kind: "reject"; ids: string[] }
  | { kind: "bulkApprove"; ids: string[]; type: EntryType }
  | { kind: "delete"; id: string };

// Full text, classification and the approve/reject decision in one place.
function DetailDialog({ entry, repo, isAdmin, busy, onClose, onApprove, onReject }: {
  entry: MemoryEntry;
  repo: string;
  isAdmin: boolean;
  busy: boolean;
  onClose: () => void;
  onApprove: (type: EntryType) => void;
  onReject: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<string | null>(entry.entry_type);
  const [error, setError] = useState<string | null>(null);
  const canDecide = isAdmin && entry.status === "pending";
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  return (
    <dialog ref={ref} className="ds-dialog" aria-labelledby="memory-detail-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2 id="memory-detail-title" className="mt-0">Learning details</h2>
      <dl className="mb-4">
        <dt className="text-muted text-sm">Signal</dt>
        <dd className="m-0 mb-2">{SIGNAL_LABELS[entry.raw_signal_type] ?? entry.raw_signal_type}</dd>
        <dt className="text-muted text-sm">Text</dt>
        <dd className="m-0 mb-2 whitespace-pre-wrap break-words">{summarize(entry)}</dd>
        <dt className="text-muted text-sm">Repository</dt>
        <dd className="m-0 mb-2">{repo}</dd>
        <dt className="text-muted text-sm">Created</dt>
        <dd className="m-0 mb-2"><time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></dd>
        <dt className="text-muted text-sm">Status</dt>
        <dd className="m-0"><StatusBadge intent={statusIntent(entry.status)}>{statusLabel(entry.status)}</StatusBadge></dd>
      </dl>
      {canDecide ? (
        <>
          <RadioGroup legend="Classify this learning as" name="detail-entry-type" options={ENTRY_TYPES}
            value={type} onChange={(v) => { setType(v); setError(null); }} disabled={busy} required />
          {error && <p className="text-danger mt-2 font-semibold">{error}</p>}
        </>
      ) : (
        <p className="text-muted">Classification: {entryTypeLabel(entry.entry_type)}</p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="ds-button" data-intent="ghost" onClick={onClose}>Close</button>
        {canDecide && (
          <>
            <button type="button" className="ds-button" data-intent="secondary" aria-disabled={busy} onClick={() => { if (!busy) onReject(); }}>
              Reject
            </button>
            <button type="button" className="ds-button" data-intent="primary" aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                if (!type) { setError("Choose a classification before approving."); return; }
                onApprove(type as EntryType);
              }}>
              Approve
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}

const EMPTY_TITLES: Record<string, string> = {
  pending: "No pending learnings. You are caught up.",
  approved: "No approved learnings yet.",
  rejected: "No rejected learnings.",
  "": "No learnings yet.",
};

function Learning({ entry }: { entry: MemoryEntry }): JSX.Element {
  const [open, setOpen] = useState(false);
  const text = summarize(entry);
  const long = text.length > LONG_TEXT;
  return (
    <>
      <span className="text-muted block text-sm">{SIGNAL_LABELS[entry.raw_signal_type] ?? entry.raw_signal_type}</span>
      <span className="block whitespace-pre-wrap break-words">{long && !open ? `${text.slice(0, LONG_TEXT)}…` : text}</span>
      {long && (
        <button className="ds-button" data-intent="ghost" type="button" aria-expanded={open} onClick={() => { setOpen(!open); }}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}


// US-A7-A11: the Memory queue — list (Viewer parity) plus approve/reject/delete (Admin-only).
// Mutating controls are hidden for a Viewer, who gets a read-only banner instead.
export function MemoryQueueScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "">("pending");
  const [repoFilter, setRepoFilter] = useState("");
  const [search, setSearch] = useState("");
  // Pages after the first are appended here; the first page lives in useAsyncData.
  const [more, setMore] = useState<MemoryEntry[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkEntryType, setBulkEntryType] = useState<string | null>(null);
  const [bulkTypeError, setBulkTypeError] = useState<string | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkFailures, setBulkFailures] = useState<{ id: string; error: string }[]>([]);
  const { notice, showSuccess, showError, dismiss } = useNotice();

  const fetcher = useCallback(
    () => api.listMemoryEntries({ status: statusFilter || undefined, repoId: repoFilter || undefined, limit: PAGE_SIZE }),
    [statusFilter, repoFilter]
  );
  const { state, reload } = useAsyncData(fetcher, [statusFilter, repoFilter]);

  // Per-status totals for the filter labels; a failure just leaves the labels bare.
  const countsFetcher = useCallback(async () => {
    const totals = await Promise.all(
      (["pending", "approved", "rejected"] as const).map(
        async (status) => (await api.listMemoryEntries({ status, repoId: repoFilter || undefined, limit: 1 })).total
      )
    );
    return { pending: totals[0], approved: totals[1], rejected: totals[2] } as Record<string, number>;
  }, [repoFilter]);
  const { state: countsState, reload: reloadCounts } = useAsyncData(countsFetcher, [repoFilter]);
  const counts = countsState.status === "success" ? countsState.data : null;

  // Repo names come from the config tree; ids are the fallback if it fails.
  const repoFetcher = useCallback(async () => {
    const tree = await api.getConfig();
    return tree.orgs.flatMap((org) => org.repos.map((r) => ({ id: r.id, name: `${org.name} / ${r.name}` })));
  }, []);
  const { state: repoState } = useAsyncData(repoFetcher, []);
  const repos = repoState.status === "success" ? repoState.data : [];
  const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;

  // A stale selection or extra page would apply to / show the wrong rows.
  useEffect(() => {
    setSelectedIds(new Set());
    setMore([]);
    setBulkFailures([]);
    setDetailId(null);
  }, [statusFilter, repoFilter]);

  const firstPage = state.status === "success" ? state.data.entries : [];
  const total = state.status === "success" ? state.data.total : 0;
  const loaded = [...firstPage, ...more.filter((m) => !firstPage.some((e) => e.id === m.id))];
  const needle = search.trim().toLowerCase();
  const entries = needle
    ? loaded.filter((e) => `${summarize(e)} ${repoName(e.repo_id)}`.toLowerCase().includes(needle))
    : loaded;
  const pendingEntries = entries.filter((entry) => entry.status === "pending");
  const pendingEntryIds = pendingEntries.map((entry) => entry.id);
  const allPendingSelected = pendingEntryIds.length > 0 && pendingEntryIds.every((id) => selectedIds.has(id));
  const unloaded = total - loaded.length;
  const detail = loaded.find((e) => e.id === detailId) ?? null;
  const nameOf = (id: string) => {
    const e = loaded.find((x) => x.id === id);
    return e ? excerpt(summarize(e)) : id;
  };

  // Preselect when every selected entry already carries the same type.
  const selectedTypes = new Set(pendingEntries.filter((e) => selectedIds.has(e.id)).map((e) => e.entry_type));
  const commonType = selectedTypes.size === 1 ? [...selectedTypes][0] : null;
  const effectiveBulkType = bulkEntryType ?? commonType;

  function refresh() {
    setMore([]);
    reload();
    reloadCounts();
  }

  function toggleSelected(entryId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  }

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = await api.listMemoryEntries({
        status: statusFilter || undefined, repoId: repoFilter || undefined, limit: PAGE_SIZE, offset: loaded.length,
      });
      setMore((prev) => [...prev, ...next.entries]);
    } catch (error) {
      if (isSessionExpiredError(error)) { handleSessionExpired(); return; }
      showError(describeError(error, "Could not load more learnings. Try again."));
    } finally {
      setLoadingMore(false);
    }
  }

  async function runAction(action: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    try {
      await action();
      showSuccess(successMessage);
      setDetailId(null);
      refresh();
    } catch (error) {
      // A 401 mid-action routes back to login, like every GET fetch.
      if (isSessionExpiredError(error)) { handleSessionExpired(); return; }
      showError(describeError(error, "The action failed. Try again."));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  // US-A23: requests go in chunks so progress is visible; each id's own outcome is reported.
  async function runBulk(ids: string[], approveAs: EntryType | null) {
    const verb = approveAs ? "approved" : "rejected";
    const okIds = new Set<string>();
    const failures: { id: string; error: string }[] = [];
    let aborted: string | null = null;
    setConfirm(null);
    setBusy(true);
    setBulkFailures([]);
    setBulkProgress({ done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += BULK_CHUNK) {
        const chunk = ids.slice(i, i + BULK_CHUNK);
        try {
          const response = approveAs
            ? await api.bulkApproveMemoryEntries(chunk, approveAs)
            : await api.bulkRejectMemoryEntries(chunk);
          for (const r of response.results) {
            if (r.success) okIds.add(r.entry_id);
            else failures.push({ id: r.entry_id, error: r.error ?? "Failed" });
          }
        } catch (error) {
          if (isSessionExpiredError(error)) { handleSessionExpired(); return; }
          aborted = describeError(error, "The bulk action failed. Try again.");
          break;
        }
        setBulkProgress({ done: Math.min(i + BULK_CHUNK, ids.length), total: ids.length });
      }
      const failed = ids.length - okIds.size;
      if (failed === 0) showSuccess(`${okIds.size} ${verb}.`);
      else if (okIds.size === 0) showError(`${failed} failed — none ${verb}.${aborted ? ` ${aborted}` : ""}`);
      else showError(`${okIds.size} ${verb}, ${failed} failed.${aborted ? ` ${aborted}` : ""}`);
      setBulkFailures(failures);
      // Failed rows stay selected so they can be retried.
      setSelectedIds((prev) => new Set([...prev].filter((id) => !okIds.has(id))));
      refresh();
    } finally {
      setBusy(false);
      setBulkProgress(null);
    }
  }

  function confirmCopy(c: Confirm) {
    if (c.kind === "delete") {
      return { title: "Delete this learning?", body: <p>{nameOf(c.id)} will be deleted permanently.</p>, label: "Delete", danger: true };
    }
    const n = c.ids.length;
    const noun = `${n} learning${n === 1 ? "" : "s"}`;
    if (c.kind === "reject") {
      return { title: `Reject ${noun}?`, body: <p>Rejected learnings are ignored by future reviews. This cannot be undone from this screen.</p>, label: `Reject ${noun}`, danger: true };
    }
    return {
      title: `Approve ${noun}?`,
      body: <p>They will be approved as “{entryTypeLabel(c.type)}” and shape future reviews. This cannot be undone from this screen.</p>,
      label: `Approve ${noun}`,
      danger: false,
    };
  }

  function onConfirm(c: Confirm) {
    if (c.kind === "delete") void runAction(() => api.deleteMemoryEntry(c.id), "Learning deleted.");
    else if (c.kind === "reject" && c.ids.length === 1) void runAction(() => api.rejectMemoryEntry(c.ids[0]), "Learning rejected.");
    else void runBulk(c.ids, c.kind === "bulkApprove" ? c.type : null);
  }

  const copy = confirm ? confirmCopy(confirm) : null;
  const bulkIds = Array.from(selectedIds);
  const countLabel = (label: string, key: string) => (counts ? `${label} (${counts[key]})` : label);

  return (
    <div>
      <h1>Memory queue</h1>
      <p className="text-muted">
        Learnings come from developer reactions, replies and thread resolutions on review comments the platform posted.
        Approved learnings shape future reviews; rejected ones are ignored.
      </p>
      {!isAdmin && <ReadOnlyNotice />}
      <Notice notice={notice} onDismiss={dismiss} />
      {bulkFailures.length > 0 && (
        <ul className="mb-4 ml-5 list-disc text-sm" aria-label="Learnings that failed">
          {bulkFailures.map((f) => <li key={f.id}>{nameOf(f.id)}: {f.error}</li>)}
        </ul>
      )}

      <div className="mb-4 flex flex-wrap items-end gap-x-6 gap-y-3">
        <RadioGroup
          legend="Status"
          name="memory-status"
          inline
          options={[
            { value: "pending", label: countLabel("Pending", "pending") },
            { value: "approved", label: countLabel("Approved", "approved") },
            { value: "rejected", label: countLabel("Rejected", "rejected") },
            { value: "", label: "All" },
          ]}
          value={statusFilter}
          onChange={(value) => { setStatusFilter(value as MemoryStatus | ""); }}
        />
        {repos.length > 0 && (
          <label className="flex flex-col gap-1">
            <span className="font-medium">Repository</span>
            <select className="ds-select" value={repoFilter} onChange={(e) => { setRepoFilter(e.target.value); }}>
              <option value="">All repositories</option>
              {repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className="font-medium">Search loaded learnings</span>
          <input className="ds-input" type="search" value={search} onChange={(e) => { setSearch(e.target.value); }} />
        </label>
      </div>

      {repoState.status === "error" && (
        <p className="text-muted text-sm">Repository names could not be loaded, so ids are shown instead.</p>
      )}

      {state.status === "loading" && <LoadingState label="Loading Memory queue…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" &&
        (loaded.length === 0 ? (
          <EmptyState
            title={EMPTY_TITLES[statusFilter]}
            description="Learnings appear here after developers react to, reply to or resolve a review comment the platform posted."
          />
        ) : (
          <>
            <p className="text-muted text-sm">
              Showing {entries.length}{needle ? ` matching of ${loaded.length} loaded` : ""} of {total} learnings.
            </p>
            {isAdmin && allPendingSelected && unloaded > 0 && (
              <p className="ds-callout mb-2 text-sm">
                All {pendingEntryIds.length} loaded pending learnings are selected. {unloaded} more are not loaded and
                will not be included.{" "}
                <button className="ds-button" data-intent="ghost" type="button" disabled={loadingMore}
                  onClick={() => void loadMore()}>
                  Load more to include them
                </button>
              </p>
            )}
            <div className="ds-table-wrap">
              <table>
                <caption className="sr-only">Learnings pending or already reviewed</caption>
                <thead>
                  <tr>
                    {isAdmin && (
                      <th scope="col">
                        <div className="inline-flex min-h-11 min-w-11 items-center justify-center">
                          <input
                            type="checkbox"
                            aria-label="Select all loaded pending learnings"
                            checked={allPendingSelected}
                            onChange={() => { setSelectedIds(allPendingSelected ? new Set() : new Set(pendingEntryIds)); }}
                            disabled={pendingEntryIds.length === 0 || busy}
                          />
                        </div>
                      </th>
                    )}
                    <th scope="col">Learning</th>
                    <th scope="col">Type</th>
                    <th scope="col">Repository</th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => {
                    const name = excerpt(summarize(entry));
                    return (
                      <tr key={entry.id}>
                        {isAdmin && (
                          <td data-label="Select">
                            {entry.status === "pending" && (
                              <div className="inline-flex min-h-11 min-w-11 items-center justify-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Select learning: ${name}`}
                                  checked={selectedIds.has(entry.id)}
                                  onChange={() => { toggleSelected(entry.id); }}
                                  disabled={busy}
                                />
                              </div>
                            )}
                          </td>
                        )}
                        <td data-label="Learning"><Learning entry={entry} /></td>
                        <td data-label="Type">{entryTypeLabel(entry.entry_type)}</td>
                        <td data-label="Repository">{repoName(entry.repo_id)}</td>
                        <td data-label="Status">
                          <StatusBadge intent={statusIntent(entry.status)}>{statusLabel(entry.status)}</StatusBadge>
                        </td>
                        <td data-label="Created"><time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></td>
                        <td data-label="Actions">
                          {isAdmin && entry.status !== "pending" ? (
                            <button className="ds-button" data-intent="ghost" type="button"
                              aria-label={`Delete learning: ${name}`}
                              disabled={busy}
                              onClick={() => { setConfirm({ kind: "delete", id: entry.id }); }}>
                              Delete
                            </button>
                          ) : (
                            <button className="ds-button" data-intent={isAdmin ? "primary" : "secondary"} type="button"
                              aria-label={`${isAdmin ? "Review" : "View details"}: ${name}`}
                              onClick={() => { setDetailId(entry.id); }}>
                              {isAdmin ? "Review" : "Details"}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {unloaded > 0 && (
              <p className="mt-3">
                <button className="ds-button" data-intent="secondary" type="button" disabled={loadingMore}
                  onClick={() => void loadMore()}>
                  {loadingMore ? "Loading…" : `Load more (${unloaded} remaining)`}
                </button>
              </p>
            )}
          </>
        ))}

      {isAdmin && selectedIds.size > 0 && (
        <div className="ds-bulkbar" role="region" aria-label="Bulk actions">
          <RadioGroup
            legend="Classify the selected learnings as"
            name="bulk-entry-type"
            inline
            options={ENTRY_TYPES.map(({ label, value }) => ({ label, value }))}
            value={effectiveBulkType}
            onChange={(value) => { setBulkEntryType(value); setBulkTypeError(null); }}
            disabled={busy}
            required
            hint="Required to approve. Applies to every selected learning."
          />
          {bulkTypeError && <p role="alert" className="text-danger font-semibold">{bulkTypeError}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button className="ds-button" data-intent="primary" type="button" aria-disabled={busy}
              onClick={(event) => {
                if (busy) return;
                if (!effectiveBulkType) {
                  setBulkTypeError("Choose how to classify the selected learnings, then approve.");
                  event.currentTarget.closest("[role=region]")?.querySelector<HTMLInputElement>("input[type=radio]")?.focus();
                  return;
                }
                setConfirm({ kind: "bulkApprove", ids: bulkIds, type: effectiveBulkType as EntryType });
              }}>
              Approve {selectedIds.size} selected
            </button>
            <button className="ds-button" data-intent="secondary" type="button" aria-disabled={busy}
              onClick={() => { if (!busy) setConfirm({ kind: "reject", ids: bulkIds }); }}>
              Reject {selectedIds.size} selected
            </button>
            <button className="ds-button" data-intent="ghost" type="button" aria-disabled={busy}
              onClick={() => { if (!busy) setSelectedIds(new Set()); }}>
              Clear selection
            </button>
            {bulkProgress && <span className="text-muted text-sm">Processed {bulkProgress.done} of {bulkProgress.total}…</span>}
          </div>
        </div>
      )}

      {detail && (
        <DetailDialog
          key={detail.id}
          entry={detail}
          repo={repoName(detail.repo_id)}
          isAdmin={isAdmin}
          busy={busy}
          onClose={() => { setDetailId(null); }}
          onApprove={(type) => { void runAction(() => api.approveMemoryEntry(detail.id, type), "Learning approved."); }}
          onReject={() => { setDetailId(null); setConfirm({ kind: "reject", ids: [detail.id] }); }}
        />
      )}
      {confirm && copy && (
        <ConfirmDialog
          title={copy.title}
          body={copy.body}
          confirmLabel={copy.label}
          danger={copy.danger}
          busy={busy}
          onConfirm={() => { onConfirm(confirm); }}
          onCancel={() => { setConfirm(null); }}
        />
      )}
    </div>
  );
}
