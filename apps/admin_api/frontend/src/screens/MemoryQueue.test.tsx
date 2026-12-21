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
    listMemoryEntries.mockResolvedValue({ entries: [], total: 0 });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText(/no pending learnings\. you are caught up/i)).toBeInTheDocument();
    expect(screen.getByText(/after developers react to, reply to or resolve/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Approved" }));
    expect(await screen.findByText(/no approved learnings yet/i)).toBeInTheDocument();
  });

  it("shows an error state with a retry control on failure", async () => {
    const { ApiError } = await import("../api/client");
    listMemoryEntries.mockRejectedValue(new ApiError(500, "boom"));
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("status filter is a visible radio group defaulting to Pending, which is listed first", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry], total: 1 });
    render(<MemoryQueueScreen />);
    await screen.findByText(/keep flagging unused imports/i);
    const group = screen.getByRole("group", { name: "Status" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["pending", "approved", "rejected", ""]);
    expect(radios[0]).toBeChecked();
    expect(listMemoryEntries).toHaveBeenCalledWith({ status: "pending", limit: 50 });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows what the learning says and the repository name, not ids", async () => {
    listMemoryEntries.mockResolvedValue({
      entries: [{ ...pendingEntry, raw_signal_detail: { body: "<b>bold</b> text" } }],
      total: 1,
    });
    getConfig.mockResolvedValue({ orgs: [{ name: "Acme", repos: [{ id: "repo-1", name: "api" }] }] });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("<b>bold</b> text")).toBeInTheDocument();
    expect(screen.getByText("Reply")).toBeInTheDocument();
    expect(await screen.findByText("Acme / api")).toBeInTheDocument();
  });

  it("falls back to the repo id when the config tree cannot load", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry], total: 1 });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("repo-1")).toBeInTheDocument();
    expect(await screen.findByText(/repository names could not be loaded/i)).toBeInTheDocument();
  });

  it("summarises reaction and resolution signals readably", async () => {
    listMemoryEntries.mockResolvedValue({
      entries: [
        { ...pendingEntry, id: "r", raw_signal_type: "reaction", raw_signal_detail: { emoji: "+1" } },
        { ...pendingEntry, id: "t", raw_signal_type: "thread_resolution", raw_signal_detail: { resolved: true } },
      ],
      total: 2,
    });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText("Reacted with +1")).toBeInTheDocument();
    expect(screen.getByText("Thread marked resolved")).toBeInTheDocument();
  });

  it("truncates long text with an expand control", async () => {
    const body = "x".repeat(300);
    listMemoryEntries.mockResolvedValue({ entries: [{ ...pendingEntry, raw_signal_detail: { body } }], total: 1 });
    render(<MemoryQueueScreen />);
    const more = await screen.findByRole("button", { name: "Show more" });
    expect(screen.queryByText(body)).not.toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("states how many are shown and loads more pages", async () => {
    listMemoryEntries
      .mockResolvedValueOnce({ entries: [pendingEntry], total: 2 })
      .mockResolvedValue({ entries: [pendingEntry], total: 2 })
      .mockResolvedValueOnce({ entries: [secondPendingEntry], total: 2 });
    render(<MemoryQueueScreen />);
    expect(await screen.findByText(/showing 1 of 2 learnings/i)).toBeInTheDocument();
    listMemoryEntries.mockReset();
    listMemoryEntries
      .mockResolvedValueOnce({ entries: [pendingEntry], total: 2 })
      .mockResolvedValueOnce({ entries: [secondPendingEntry], total: 2 });
    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    expect(await screen.findByText(/showing 2 of 2 learnings/i)).toBeInTheDocument();
    expect(listMemoryEntries).toHaveBeenLastCalledWith({ status: "pending", limit: 50, offset: 50 });
  });

  it("Admin: Approve is primary, names the learning, and approves an already-classified entry directly", async () => {
    const classified = { ...pendingEntry, entry_type: "correction" as const };
    listMemoryEntries.mockResolvedValue({ entries: [classified], total: 1 });
    approveMemoryEntry.mockResolvedValue({ ...classified, status: "approved" });
    render(<MemoryQueueScreen />);

    const approve = await screen.findByRole("button", { name: /^approve learning: please keep flagging/i });
    expect(approve).toHaveAttribute("data-intent", "primary");
    expect(screen.getByRole("button", { name: /^reject learning:/i })).toHaveAttribute("data-intent", "secondary");
    fireEvent.click(approve);

    await waitFor(() => expect(approveMemoryEntry).toHaveBeenCalledWith("entry-1", "correction"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/learning approved/i);
  });

  it("Admin: an unclassified entry asks for a classification with radios and never picks one silently", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry], total: 1 });
    approveMemoryEntry.mockResolvedValue({ ...pendingEntry, status: "approved" });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("button", { name: /^approve learning:/i }));
    expect(approveMemoryEntry).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: /confirm approval/i });
    expect(confirm).toBeDisabled();
    for (const radio of screen.getAllByRole("radio", { name: /finding|fix|correction/i })) {
      expect(radio).not.toBeChecked();
    }
    fireEvent.click(screen.getByRole("radio", { name: /accepted fix/i }));
    fireEvent.click(confirm);
    await waitFor(() => expect(approveMemoryEntry).toHaveBeenCalledWith("entry-1", "accepted_fix"));
  });

  it("Admin: delete is offered only for reviewed entries, needs confirm, focuses Cancel and returns focus", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry, approvedEntry], total: 2 });
    deleteMemoryEntry.mockResolvedValue({ deleted: true, entry_id: "entry-3" });
    render(<MemoryQueueScreen />);

    await screen.findByText("Approved learning text");
    expect(screen.getAllByRole("button", { name: /^delete learning:/i })).toHaveLength(1);
    const del = screen.getByRole("button", { name: /^delete learning: approved learning text/i });
    fireEvent.click(del);
    expect(deleteMemoryEntry).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/delete this learning permanently/i);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();

    fireEvent.click(cancel);
    expect(screen.getByRole("button", { name: /^delete learning:/i })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: /^delete learning:/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm delete/i }));
    await waitFor(() => expect(deleteMemoryEntry).toHaveBeenCalledWith("entry-3"));
  });

  it("Admin: a 401 mid-action (expired/revoked session) routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    const classified = { ...pendingEntry, entry_type: "correction" as const };
    listMemoryEntries.mockResolvedValue({ entries: [classified], total: 1 });
    approveMemoryEntry.mockRejectedValue(new ApiError(401, "session expired"));
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("button", { name: /^approve learning:/i }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("Viewer: hides every mutating control (not just disables it)", async () => {
    mockIsAdmin = false;
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry, approvedEntry], total: 2 });
    render(<MemoryQueueScreen />);

    await screen.findAllByText("repo-1");
    expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reject/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /actions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("Admin: bulk approve states the count, needs a classification, and says it cannot be undone", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry, secondPendingEntry], total: 2 });
    bulkApproveMemoryEntries.mockResolvedValue({
      results: [
        { entry_id: "entry-1", success: true, error: null },
        { entry_id: "entry-2", success: true, error: null },
      ],
    });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /select learning: please keep flagging/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /select learning: second learning/i }));
    expect(screen.getByRole("button", { name: "Approve 2 selected" })).toBeEnabled();
    expect(screen.getByText(/cannot be undone from this screen/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/choose how to classify/i);
    expect(bulkApproveMemoryEntries).not.toHaveBeenCalled();
    expect(screen.getAllByRole("radio", { name: /dismissed finding/i })[0]).toHaveFocus();

    fireEvent.click(screen.getByRole("radio", { name: /dismissed finding/i }));
    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));

    await waitFor(() =>
      expect(bulkApproveMemoryEntries).toHaveBeenCalledWith(["entry-1", "entry-2"], "dismissed_finding")
    );
    expect(await screen.findByTestId("notice")).toHaveTextContent(/2 approved/i);
    expect(screen.queryByRole("region", { name: /bulk actions/i })).not.toBeInTheDocument();
  });

  it("Admin: bulk bar preselects a type only when every selected entry already shares it", async () => {
    const a = { ...pendingEntry, entry_type: "correction" as const };
    const b = { ...secondPendingEntry, entry_type: "correction" as const };
    listMemoryEntries.mockResolvedValue({ entries: [a, b], total: 2 });
    render(<MemoryQueueScreen />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /select all loaded pending/i }));
    expect(screen.getByRole("radio", { name: "Correction" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Approve 2 selected" })).toBeEnabled();
  });

  it("Admin: a bulk action's partial failure is surfaced, not swallowed", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry, secondPendingEntry], total: 2 });
    bulkRejectMemoryEntries.mockResolvedValue({
      results: [
        { entry_id: "entry-1", success: true, error: null },
        { entry_id: "entry-2", success: false, error: "memory entry 'entry-2' not found" },
      ],
    });
    render(<MemoryQueueScreen />);

    fireEvent.click(await screen.findByRole("checkbox", { name: /select all loaded pending/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reject 2 selected" }));

    await waitFor(() => expect(bulkRejectMemoryEntries).toHaveBeenCalledWith(["entry-1", "entry-2"]));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/1 rejected, 1 failed/i);
  });

  it("Admin: the bulk action bar only appears once an entry is selected", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry], total: 1 });
    render(<MemoryQueueScreen />);

    const box = await screen.findByRole("checkbox", { name: /select learning:/i });
    expect(screen.queryByRole("button", { name: /approve \d+ selected/i })).not.toBeInTheDocument();
    fireEvent.click(box);
    expect(screen.getByRole("button", { name: /approve 1 selected/i })).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    listMemoryEntries.mockResolvedValue({ entries: [pendingEntry, approvedEntry], total: 2 });
    const { container } = render(<MemoryQueueScreen />);
    await screen.findByText("Approved learning text");
    expect(await axe(container)).toHaveNoViolations();
  });
});
