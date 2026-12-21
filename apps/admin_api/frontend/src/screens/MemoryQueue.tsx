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
import type { BulkOperationResponse, MemoryEntry, MemoryStatus } from "../api/types";

const PAGE_SIZE = 50;
const LONG_TEXT = 140;

type EntryType = "dismissed_finding" | "accepted_fix" | "correction";

const STATUS_FILTERS: { label: string; value: MemoryStatus | "" }[] = [
  { label: "Pending", value: "pending" },
  { label: "Approved", value: "approved" },
  { label: "Rejected", value: "rejected" },
  { label: "All", value: "" },
];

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

// US-A7-A11: the Memory review queue — list (Viewer parity) plus
// approve/reject/delete (Admin-only). Every mutating control is hidden entirely for a
// Viewer session (`isAdmin` gate below), not merely disabled.
export function MemoryQueueScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "">("pending");
  const [pageCount, setPageCount] = useState(1);
  const [chosenType, setChosenType] = useState<Record<string, string>>({});
  const [choosingId, setChoosingId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [actionInFlightId, setActionInFlightId] = useState<string | null>(null);
  // US-A23: bulk-select over loaded pending entries only.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkEntryType, setBulkEntryType] = useState<string | null>(null);
  const [bulkInFlight, setBulkInFlight] = useState(false);
  const [bulkTypeError, setBulkTypeError] = useState<string | null>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const focusBackId = useRef<string | null>(null);

  const fetcher = useCallback(async () => {
    const status = statusFilter || undefined;
    const first = await api.listMemoryEntries({ status, limit: PAGE_SIZE });
    const entries = [...first.entries];
    for (let page = 1; page < pageCount && entries.length < first.total; page += 1) {
      const next = await api.listMemoryEntries({ status, limit: PAGE_SIZE, offset: page * PAGE_SIZE });
      entries.push(...next.entries);
    }
    // Pending first, so work waiting for review is never buried under "All".
    const rank = (e: MemoryEntry) => (e.status === "pending" ? 0 : 1);
    entries.sort((a, b) => rank(a) - rank(b));
    return { entries, total: first.total };
  }, [statusFilter, pageCount]);
  const { state, reload } = useAsyncData(fetcher, [statusFilter, pageCount]);

  // Repo names come from the config tree; ids are the fallback if it fails.
  const repoFetcher = useCallback(async () => {
    const tree = await api.getConfig();
    return tree.orgs.flatMap((org) => org.repos.map((r) => ({ id: r.id, name: `${org.name} / ${r.name}` })));
  }, []);
  const { state: repoState } = useAsyncData(repoFetcher, []);
  const repos = repoState.status === "success" ? repoState.data : [];
  const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;

  // A stale selection would apply a bulk action to the wrong rows.
  useEffect(() => {
    setSelectedIds(new Set());
    setChoosingId(null);
  }, [statusFilter]);

  // Delete confirm: focus the safe option when it opens, the row action when it closes.
  useEffect(() => {
    if (confirmingDeleteId) {
      document.getElementById(`delete-cancel-${confirmingDeleteId}`)?.focus();
    } else if (focusBackId.current) {
      document.getElementById(`delete-${focusBackId.current}`)?.focus();
      focusBackId.current = null;
    }
  }, [confirmingDeleteId]);

  const entries = state.status === "success" ? state.data.entries : [];
  const total = state.status === "success" ? state.data.total : 0;
  const pendingEntries = entries.filter((entry) => entry.status === "pending");
  const pendingEntryIds = pendingEntries.map((entry) => entry.id);
  const allPendingSelected =
    pendingEntryIds.length > 0 && pendingEntryIds.every((id) => selectedIds.has(id));

  // Preselect when every selected entry already carries the same type.
  const selectedTypes = new Set(pendingEntries.filter((e) => selectedIds.has(e.id)).map((e) => e.entry_type));
  const commonType = selectedTypes.size === 1 ? [...selectedTypes][0] : null;
  const effectiveBulkType = bulkEntryType ?? commonType;

  function toggleSelected(entryId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  }

  async function runAction(entryId: string, action: () => Promise<unknown>, successMessage: string) {
    setActionInFlightId(entryId);
    try {
      await action();
      showSuccess(successMessage);
      setChoosingId(null);
      reload();
    } catch (error) {
      // A 401 mid-action routes back to login, like every GET fetch.
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(error instanceof ApiError ? error.detail : "The action failed. Try again.");
    } finally {
      setActionInFlightId(null);
      setConfirmingDeleteId(null);
    }
  }

  // US-A23: surface each selected id's own outcome; a partial failure is reported, never swallowed.
  async function runBulkAction(action: () => Promise<BulkOperationResponse>, pastTenseLabel: string) {
    setBulkInFlight(true);
    try {
      const response = await action();
      const failed = response.results.filter((result) => !result.success).length;
      const succeeded = response.results.length - failed;
      if (failed === 0) showSuccess(`${succeeded} ${pastTenseLabel}.`);
      else if (succeeded === 0) showError(`${failed} failed — none ${pastTenseLabel}.`);
      else showError(`${succeeded} ${pastTenseLabel}, ${failed} failed.`);
      setSelectedIds(new Set());
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(error instanceof ApiError ? error.detail : "The bulk action failed. Try again.");
    } finally {
      setBulkInFlight(false);
    }
  }

  const approve = (id: string, type: EntryType) =>
    void runAction(id, () => api.approveMemoryEntry(id, type), "Learning approved.");

  return (
    <div>
      <h1>Memory review queue</h1>
      <p className="text-muted">
        Learnings come from developer reactions, replies and thread resolutions on review comments the platform posted.
        Approved learnings shape future reviews; rejected ones are ignored.
      </p>
      <Notice notice={notice} onDismiss={dismiss} />

      <div className="mb-4">
        <RadioGroup
          legend="Status"
          name="memory-status"
          inline
          options={STATUS_FILTERS.map((o) => ({ value: o.value, label: o.label }))}
          value={statusFilter}
          onChange={(value) => { setStatusFilter(value as MemoryStatus | ""); setPageCount(1); }}
        />
      </div>

      {repoState.status === "error" && (
        <p className="text-muted text-sm">Repository names could not be loaded, so ids are shown instead.</p>
      )}

      {isAdmin && selectedIds.size > 0 && (
        <div className="ds-card mb-4 flex flex-col gap-3 p-4" role="region" aria-label="Bulk actions">
          <RadioGroup
            legend="Classify the selected learnings as"
            name="bulk-entry-type"
            inline
            options={ENTRY_TYPES.map(({ label, value }) => ({ label, value }))}
            value={effectiveBulkType}
            onChange={(value) => { setBulkEntryType(value); setBulkTypeError(null); }}
            disabled={bulkInFlight}
            required
            hint="Required to approve. Applies to every selected learning."
          />
          {bulkTypeError && <p role="alert" className="font-semibold text-danger">{bulkTypeError}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button className="ds-button" data-intent="primary" type="button"
              disabled={bulkInFlight}
              onClick={(event) => {
                if (!effectiveBulkType) {
                  setBulkTypeError("Choose how to classify the selected learnings, then approve.");
                  event.currentTarget.closest("[role=region]")?.querySelector<HTMLInputElement>("input[type=radio]")?.focus();
                  return;
                }
                void runBulkAction(
                () => api.bulkApproveMemoryEntries(Array.from(selectedIds), effectiveBulkType as EntryType),
                "approved"
                );
              }}>
              Approve {selectedIds.size} selected
            </button>
            <button className="ds-button" data-intent="secondary" type="button" disabled={bulkInFlight}
              onClick={() => void runBulkAction(() => api.bulkRejectMemoryEntries(Array.from(selectedIds)), "rejected")}>
              Reject {selectedIds.size} selected
            </button>
            <button className="ds-button" data-intent="ghost" type="button" disabled={bulkInFlight}
              onClick={() => { setSelectedIds(new Set()); }}>
              Clear selection
            </button>
          </div>
          <p className="text-muted text-sm">
            Approving or rejecting cannot be undone from this screen. Only an approved or rejected learning can be deleted afterwards.
          </p>
        </div>
      )}

      {state.status === "loading" && <LoadingState label="Loading Memory queue…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" &&
        (entries.length === 0 ? (
          <EmptyState
            title={EMPTY_TITLES[statusFilter]}
            description="Learnings appear here after developers react to, reply to or resolve a review comment the platform posted."
          />
        ) : (
          <>
            <p role="status">
              Showing {entries.length} of {total} learnings.{" "}
              {total > entries.length && (
                <button className="ds-button" data-intent="secondary" type="button"
                  onClick={() => { setPageCount((n) => n + 1); }}>
                  Load more
                </button>
              )}
            </p>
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
                          disabled={pendingEntryIds.length === 0 || bulkInFlight}
                        />
                      </div>
                    </th>
                  )}
                  <th scope="col">Learning</th>
                  <th scope="col">Repository</th>
                  <th scope="col">Status</th>
                  <th scope="col">Created</th>
                  {isAdmin && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const busy = actionInFlightId === entry.id || bulkInFlight;
                  const name = excerpt(summarize(entry));
                  const type = (chosenType[entry.id] ?? entry.entry_type) as EntryType | null;
                  return (
                    <tr key={entry.id}>
                      {isAdmin && (
                        <td>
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
                      <td data-label="Repository">{repoName(entry.repo_id)}</td>
                      <td data-label="Status">
                        <span className="ds-badge" data-intent={statusIntent(entry.status)}>{entry.status}</span>
                        {entry.status === "approved" && (
                          <span className="text-muted block text-sm">{entryTypeLabel(entry.entry_type)}</span>
                        )}
                      </td>
                      <td data-label="Created">{new Date(entry.created_at).toLocaleString()}</td>
                      {isAdmin && (
                        <td data-label="Actions">
                          {entry.status === "pending" && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button className="ds-button" data-intent="primary" type="button"
                                aria-label={`Approve learning: ${name}`}
                                disabled={busy}
                                onClick={() => {
                                  // Never classify silently: an unclassified entry asks first.
                                  if (entry.entry_type) approve(entry.id, entry.entry_type);
                                  else setChoosingId(entry.id);
                                }}>
                                Approve
                              </button>
                              <button className="ds-button" data-intent="secondary" type="button"
                                aria-label={`Reject learning: ${name}`}
                                disabled={busy}
                                onClick={() => void runAction(entry.id, () => api.rejectMemoryEntry(entry.id), "Learning rejected.")}>
                                Reject
                              </button>
                            </div>
                          )}
                          {choosingId === entry.id && entry.status === "pending" && (
                            <div className="mt-2 flex flex-col gap-2">
                              <RadioGroup
                                legend={`Classify this learning: ${name}`}
                                name={`entry-type-${entry.id}`}
                                options={ENTRY_TYPES}
                                value={type}
                                onChange={(value) => { setChosenType((prev) => ({ ...prev, [entry.id]: value })); }}
                                disabled={busy}
                              />
                              <div className="flex flex-wrap gap-1.5">
                                <button className="ds-button" data-intent="primary" type="button"
                                  disabled={busy || !type}
                                  onClick={() => { if (type) approve(entry.id, type); }}>
                                  Confirm approval
                                </button>
                                <button className="ds-button" data-intent="ghost" type="button"
                                  onClick={() => { setChoosingId(null); }}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                          {entry.status !== "pending" &&
                            (confirmingDeleteId === entry.id ? (
                              <div role="alert" className="flex flex-wrap items-center gap-1.5">
                                <span>Delete this learning permanently?</span>
                                <button className="ds-button" data-intent="danger" type="button" disabled={busy}
                                  onClick={() => void runAction(entry.id, () => api.deleteMemoryEntry(entry.id), "Learning deleted.")}>
                                  Confirm delete
                                </button>
                                <button className="ds-button" data-intent="secondary" type="button"
                                  id={`delete-cancel-${entry.id}`} disabled={busy}
                                  onClick={() => { focusBackId.current = entry.id; setConfirmingDeleteId(null); }}>
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button className="ds-button" data-intent="ghost" type="button"
                                id={`delete-${entry.id}`}
                                aria-label={`Delete learning: ${name}`}
                                disabled={busy}
                                onClick={() => { setConfirmingDeleteId(entry.id); }}>
                                Delete
                              </button>
                            ))}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        ))}
    </div>
  );
}
