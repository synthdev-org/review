// Component tests for the Memory review queue screen — loading/empty/
// error/success states plus Viewer-role control hiding (US-A7-A11).
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import type { MemoryEntry } from "../api/types";
import { MemoryQueueScreen } from "./MemoryQueue";

const listMemoryEntries = vi.fn();
const approveMemoryEntry = vi.fn();
const rejectMemoryEntry = vi.fn();
const deleteMemoryEntry = vi.fn();
const bulkApproveMemoryEntries = vi.fn();
const bulkRejectMemoryEntries = vi.fn();
const getConfig = vi.fn();

vi.mock("../api/endpoints", () => ({
  listMemoryEntries: (...args: unknown[]) => listMemoryEntries(...args),
  approveMemoryEntry: (...args: unknown[]) => approveMemoryEntry(...args),
  rejectMemoryEntry: (...args: unknown[]) => rejectMemoryEntry(...args),
  deleteMemoryEntry: (...args: unknown[]) => deleteMemoryEntry(...args),
  bulkApproveMemoryEntries: (...args: unknown[]) => bulkApproveMemoryEntries(...args),
  bulkRejectMemoryEntries: (...args: unknown[]) => bulkRejectMemoryEntries(...args),
  getConfig: (...args: unknown[]) => getConfig(...args),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args) }),
}));

// Resolves list calls by limit: limit 1 is the status-count probe, the rest are pages.
function mockPages(pages: MemoryEntry[][], total = pages.flat().length) {
  listMemoryEntries.mockImplementation((p: { limit?: number; offset?: number }) =>
    p.limit === 1
      ? Promise.resolve({ entries: [], total })
      : Promise.resolve({ entries: pages[p.offset ? 1 : 0] ?? [], total })
  );
}

const pendingEntry: MemoryEntry = {
  id: "entry-1",
  repo_id: "repo-1",
  org_id: "org-1",
  team_id: null,
  entry_type: null,
  status: "pending",
  raw_signal_type: "reply",
  raw_signal_detail: { body: "Please keep flagging unused imports" },
  posted_finding_comment_id: 42,
  embedding: null,
  approved_at: null,
  approved_by: null,
  approved_by_user_id: null,
  created_at: "2026-09-30T00:00:00Z",
  updated_at: "2026-09-30T00:00:00Z",
};

const secondPendingEntry: MemoryEntry = {
  ...pendingEntry,
  id: "entry-2",
  repo_id: "repo-2",
  raw_signal_detail: { body: "Second learning" },
};

const approvedEntry: MemoryEntry = {
  ...pendingEntry,
  id: "entry-3",
  status: "approved",
  entry_type: "accepted_fix",
  raw_signal_detail: { body: "Approved learning text" },
};

describe("MemoryQueueScreen", () => {
  beforeEach(() => {
    listMemoryEntries.mockReset();
    approveMemoryEntry.mockReset();
    rejectMemoryEntry.mockReset();
    deleteMemoryEntry.mockReset();
    bulkApproveMemoryEntries.mockReset();
    bulkRejectMemoryEntries.mockReset();
    handleSessionExpired.mockReset();
    getConfig.mockReset();
    getConfig.mockRejectedValue(new Error("no config"));
    mockIsAdmin = true;
  });

  it("shows a loading state while the queue is being fetched", () => {
    listMemoryEntries.mockReturnValue(new Promise(() => {}));
    render(<MemoryQueueScreen />);
    expect(screen.getByText(/loading memory queue/i)).toBeInTheDocument();
  });

  it("shows a filter-specific empty state that says where learnings come from", async () => {
    mockPages([[]]);
    render(<MemoryQueueScreen />);
    expect(await screen.findByText(/no pending learnings\. you are caught up/i)).toBeInTheDocument();
    expect(screen.getByText(/after developers react to, reply to or resolve/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /^Approved/ }));
    expect(await screen.findByText(/no approved learnings yet/i)).toBeInTheDocument();
  });

  it("shows an error state with a retry control, using the API's own message", async () => {
    const { ApiError } = await import("../api/client");
    listMemoryEntries.mockRejectedValue(new ApiError(500, "boom"));
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("status filter is a radio group defaulting to Pending, with a count on each status", async () => {
    mockPages([[pendingEntry]], 7);
    render(<MemoryQueueScreen />);
    await screen.findByText(/keep flagging unused imports/i);
    const group = screen.getByRole("group", { name: "Status" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["pending", "approved", "rejected", ""]);
    expect(radios[0]).toBeChecked();
    expect(await screen.findByRole("radio", { name: "Pending (7)" })).toBeInTheDocument();
    expect(listMemoryEntries).toHaveBeenCalledWith({ status: "pending", limit: 50 });
  });

  it("shows what the learning says, its type and the repository name, not ids", async () => {
    mockPages([[{ ...pendingEntry, raw_signal_detail: { body: "<b>bold</b> text" } }]]);
    getConfig.mockResolvedValue({ orgs: [{ name: "Acme", repos: [{ id: "repo-1", name: "api" }] }] });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("<b>bold</b> text")).toBeInTheDocument();
    expect(screen.getByText("Reply")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Type" })).toBeInTheDocument();
    expect(screen.getByText("Not classified yet")).toBeInTheDocument();
    expect(await screen.findAllByText("Acme / api")).not.toHaveLength(0);
  });

  it("falls back to the repo id when the config tree cannot load", async () => {
    mockPages([[pendingEntry]]);
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("repo-1")).toBeInTheDocument();
    expect(await screen.findByText(/repository names could not be loaded/i)).toBeInTheDocument();
  });

  it("filters by repository through the API", async () => {
    mockPages([[pendingEntry]]);
    getConfig.mockResolvedValue({ orgs: [{ name: "Acme", repos: [{ id: "repo-1", name: "api" }] }] });
    render(<MemoryQueueScreen />);
    fireEvent.change(await screen.findByLabelText("Repository"), { target: { value: "repo-1" } });
    await waitFor(() =>
      expect(listMemoryEntries).toHaveBeenCalledWith({ status: "pending", repoId: "repo-1", limit: 50 })
    );
  });

  it("searches the loaded learnings", async () => {
    mockPages([[pendingEntry, secondPendingEntry]]);
    render(<MemoryQueueScreen />);
    await screen.findByText("Second learning");
    fireEvent.change(screen.getByLabelText("Search loaded learnings"), { target: { value: "second" } });
    expect(screen.queryByText(/unused imports/)).not.toBeInTheDocument();
    expect(screen.getByText(/showing 1 matching of 2 loaded of 2 learnings/i)).toBeInTheDocument();
  });

  it("summarises reaction and resolution signals readably", async () => {
    mockPages([[
      { ...pendingEntry, id: "r", raw_signal_type: "reaction", raw_signal_detail: { emoji: "+1" } },
      { ...pendingEntry, id: "t", raw_signal_type: "thread_resolution", raw_signal_detail: { resolved: true } },
    ]]);
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("Reacted with +1")).toBeInTheDocument();
    expect(screen.getByText("Thread marked resolved")).toBeInTheDocument();
  });

  it("truncates long text with an expand control", async () => {
    const body = "x".repeat(300);
    mockPages([[{ ...pendingEntry, raw_signal_detail: { body } }]]);
    render(<MemoryQueueScreen />);
    const more = await screen.findByRole("button", { name: "Show more" });
    expect(screen.queryByText(body)).not.toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("appends the next page without refetching the first, and the count line is not a live region", async () => {
    mockPages([[pendingEntry], [secondPendingEntry]], 2);
    render(<MemoryQueueScreen />);
    expect(await screen.findByText(/showing 1 of 2 learnings/i)).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    listMemoryEntries.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    expect(await screen.findByText(/showing 2 of 2 learnings/i)).toBeInTheDocument();
    expect(listMemoryEntries).toHaveBeenCalledTimes(1);
    expect(listMemoryEntries).toHaveBeenCalledWith({ status: "pending", limit: 50, offset: 1 });
    expect(screen.getByText("Second learning")).toBeInTheDocument();
    expect(screen.getByText(/unused imports/)).toBeInTheDocument();
  });

  it("Admin: Review opens a detail dialog; an unclassified entry never gets a silent classification", async () => {
    mockPages([[pendingEntry]]);
    approveMemoryEntry.mockResolvedValue({ ...pendingEntry, status: "approved" });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("button", { name: /^review: please keep flagging/i }));
    const dialog = screen.getByRole("dialog", { name: /learning details/i });
    for (const radio of within(dialog).getAllByRole("radio")) expect(radio).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(approveMemoryEntry).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/choose a classification/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: /accepted fix/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approveMemoryEntry).toHaveBeenCalledWith("entry-1", "accepted_fix"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/learning approved/i);
  });

  it("Admin: an already-classified entry is preselected in the dialog", async () => {
    mockPages([[{ ...pendingEntry, entry_type: "correction" as const }]]);
    approveMemoryEntry.mockResolvedValue({});
    render(<MemoryQueueScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^review:/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: /correction/i })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approveMemoryEntry).toHaveBeenCalledWith("entry-1", "correction"));
  });

  it("Admin: reject asks for confirmation first", async () => {
    mockPages([[pendingEntry]]);
    rejectMemoryEntry.mockResolvedValue({});
    render(<MemoryQueueScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^review:/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reject" }));
    expect(rejectMemoryEntry).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Reject 1 learning" }));
    await waitFor(() => expect(rejectMemoryEntry).toHaveBeenCalledWith("entry-1"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/learning rejected/i);
  });

  it("Admin: delete is offered only for reviewed entries and needs a confirm dialog", async () => {
    mockPages([[pendingEntry, approvedEntry]]);
    deleteMemoryEntry.mockResolvedValue({ deleted: true, entry_id: "entry-3" });
    render(<MemoryQueueScreen />);

    await screen.findByText("Approved learning text");
    expect(screen.getAllByRole("button", { name: /^delete learning:/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^delete learning: approved learning text/i }));
    expect(deleteMemoryEntry).not.toHaveBeenCalled();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^delete learning:/i }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteMemoryEntry).toHaveBeenCalledWith("entry-3"));
  });

  it("Admin: a 401 mid-action routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    mockPages([[{ ...pendingEntry, entry_type: "correction" as const }]]);
    approveMemoryEntry.mockRejectedValue(new ApiError(401, "session expired"));
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("button", { name: /^review:/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("Viewer: sees a read-only notice, no mutating controls, and can open details", async () => {
    mockIsAdmin = false;
    mockPages([[pendingEntry, approvedEntry]]);
    render(<MemoryQueueScreen />);

    await screen.findAllByText("repo-1");
    expect(screen.getByTestId("read-only-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(approve|reject|delete|review)/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /^view details:/i })[0]);
    const dialog = screen.getByRole("dialog", { name: /learning details/i });
    expect(within(dialog).queryByRole("button", { name: /approve|reject/i })).not.toBeInTheDocument();
  });

  it("Admin: bulk approve needs a classification, then a confirm, and the bar is sticky", async () => {
    mockPages([[pendingEntry, secondPendingEntry]]);
    bulkApproveMemoryEntries.mockResolvedValue({
      results: [
        { entry_id: "entry-1", success: true, error: null },
        { entry_id: "entry-2", success: true, error: null },
      ],
    });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /select learning: please keep flagging/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /select learning: second learning/i }));
    expect(screen.getByRole("region", { name: /bulk actions/i })).toHaveClass("ds-bulkbar");

    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/choose how to classify/i);
    expect(bulkApproveMemoryEntries).not.toHaveBeenCalled();
    expect(screen.getAllByRole("radio", { name: /dismissed finding/i })[0]).toHaveFocus();

    fireEvent.click(screen.getByRole("radio", { name: /dismissed finding/i }));
    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));
    expect(screen.getByText(/cannot be undone from this screen/i)).toBeInTheDocument();
    expect(bulkApproveMemoryEntries).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve 2 learnings" }));

    await waitFor(() =>
      expect(bulkApproveMemoryEntries).toHaveBeenCalledWith(["entry-1", "entry-2"], "dismissed_finding")
    );
    expect(await screen.findByTestId("notice")).toHaveTextContent(/2 approved/i);
    expect(screen.queryByRole("region", { name: /bulk actions/i })).not.toBeInTheDocument();
  });

  it("Admin: bulk bar preselects a type only when every selected entry already shares it", async () => {
    mockPages([[
      { ...pendingEntry, entry_type: "correction" as const },
      { ...secondPendingEntry, entry_type: "correction" as const },
    ]]);
    render(<MemoryQueueScreen />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /select all loaded pending/i }));
    expect(screen.getByRole("radio", { name: "Correction" })).toBeChecked();
  });

  it("Admin: select-all says it covers only loaded rows and offers to load the rest", async () => {
    mockPages([[pendingEntry], [secondPendingEntry]], 2);
    render(<MemoryQueueScreen />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /select all loaded pending/i }));
    expect(screen.getByText(/1 more are not loaded and will not be included/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /load more to include them/i }));
    await screen.findByText("Second learning");
  });

  it("Admin: a bulk reject partial failure lists the failed learnings and keeps them selected", async () => {
    mockPages([[pendingEntry, secondPendingEntry]]);
    bulkRejectMemoryEntries.mockResolvedValue({
      results: [
        { entry_id: "entry-1", success: true, error: null },
        { entry_id: "entry-2", success: false, error: "memory entry 'entry-2' not found" },
      ],
    });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /select all loaded pending/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reject 2 selected" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject 2 learnings" }));

    await waitFor(() => expect(bulkRejectMemoryEntries).toHaveBeenCalledWith(["entry-1", "entry-2"]));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/1 rejected, 1 failed/i);
    expect(screen.getByRole("list", { name: /failed/i })).toHaveTextContent(/second learning: memory entry 'entry-2' not found/i);
    expect(screen.getByRole("button", { name: "Reject 1 selected" })).toBeInTheDocument();
  });

  it("Admin: the bulk action bar only appears once an entry is selected", async () => {
    mockPages([[pendingEntry]]);
    render(<MemoryQueueScreen />);

    const box = await screen.findByRole("checkbox", { name: /select learning:/i });
    expect(screen.queryByRole("button", { name: /approve \d+ selected/i })).not.toBeInTheDocument();
    fireEvent.click(box);
    expect(screen.getByRole("button", { name: /approve 1 selected/i })).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    mockPages([[pendingEntry, approvedEntry]]);
    const { container } = render(<MemoryQueueScreen />);
    await screen.findByText("Approved learning text");
    expect(await axe(container)).toHaveNoViolations();
  });
});
