// Component tests for the Architecture rules screen (US-A18, US-A19, US-A20).
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import type { ArchitectureRule } from "../api/types";
import { ArchitectureRulesScreen } from "./ArchitectureRules";

const listArchitectureRules = vi.fn();
const createArchitectureRule = vi.fn();
const editArchitectureRule = vi.fn();
const setArchitectureRuleStatus = vi.fn();
const deleteArchitectureRule = vi.fn();
const getConfig = vi.fn();

vi.mock("../api/endpoints", () => ({
  listArchitectureRules: (...a: unknown[]) => listArchitectureRules(...a),
  createArchitectureRule: (...a: unknown[]) => createArchitectureRule(...a),
  editArchitectureRule: (...a: unknown[]) => editArchitectureRule(...a),
  setArchitectureRuleStatus: (...a: unknown[]) => setArchitectureRuleStatus(...a),
  deleteArchitectureRule: (...a: unknown[]) => deleteArchitectureRule(...a),
  getConfig: (...a: unknown[]) => getConfig(...a),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: () => { handleSessionExpired(); } }),
}));

const base: ArchitectureRule = {
  id: "r-1", org_id: "org-1", repo_id: "repo-1", team_id: null, kind: "boundary",
  source: "authored", status: "approved", source_pattern: "app/domain", target_pattern: "app/infra",
  guidance_text: null, evidence_import_count: null, evidence_file_count: null,
  created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z",
};
const pending: ArchitectureRule = {
  ...base, id: "r-2", source: "inferred", status: "pending", source_pattern: "pkg/a", target_pattern: "pkg/b",
  evidence_file_count: 7, evidence_import_count: 3,
};
const pending2: ArchitectureRule = { ...pending, id: "r-3", source_pattern: "pkg/c" };

describe("ArchitectureRulesScreen", () => {
  beforeEach(() => {
    for (const m of [listArchitectureRules, createArchitectureRule, editArchitectureRule,
      setArchitectureRuleStatus, deleteArchitectureRule, getConfig, handleSessionExpired]) m.mockReset();
    getConfig.mockResolvedValue({ platform_settings: {}, orgs: [{ id: "org-1", name: "Acme", scope: "org:org-1",
      settings: {}, using_platform_defaults: true, teams: [],
      repos: [{ id: "repo-1", name: "api", scope: "repo:org-1:repo-1", settings: {}, using_platform_defaults: true }] }] });
    mockIsAdmin = true;
  });

  it("US-A18: lists rules with badges and scope; filter passes status to the API", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 1 });
    render(<ArchitectureRulesScreen />);
    expect(await screen.findByText(/app\/domain must not import app\/infra/)).toBeInTheDocument();
    expect(await screen.findByText("Acme / api")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("Approved")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("Authored")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Rejected" }));
    await waitFor(() => expect(listArchitectureRules).toHaveBeenLastCalledWith({ status: "rejected", limit: 200 }));
  });

  it("US-A18: empty state offers Add rule to an Admin only", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    const { unmount } = render(<ArchitectureRulesScreen />);
    expect(await screen.findByText(/no rules are waiting for review/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add rule/i })).toBeInTheDocument();
    unmount();
    mockIsAdmin = false;
    render(<ArchitectureRulesScreen />);
    expect(await screen.findByText(/no rules are waiting for review/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add rule/i })).not.toBeInTheDocument();
  });

  it("US-A18: error state with retry; expired session redirects", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockRejectedValue(new ApiError(500, "boom"));
    render(<ArchitectureRulesScreen />);
    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("US-A18: an expired session on the initial load routes to login", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockRejectedValue(new ApiError(401, "expired"));
    render(<ArchitectureRulesScreen />);
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalled());
  });

  it("US-A18: a failed repository lookup is announced and a truncated list says so", async () => {
    getConfig.mockRejectedValue(new Error("config down"));
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 250 });
    render(<ArchitectureRulesScreen />);
    expect(await screen.findByText(/could not load repositories/i)).toBeInTheDocument();
    expect(screen.getByText(/showing 1 of 250 rules/i)).toBeInTheDocument();
  });

  it("US-A20: Load more fetches the next page so pending rules beyond the first 200 are reachable", async () => {
    listArchitectureRules
      .mockResolvedValueOnce({ rules: [base], total: 201 })
      .mockResolvedValueOnce({ rules: [base], total: 201 })
      .mockResolvedValueOnce({ rules: [pending], total: 201 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /load more/i }));
    await waitFor(() =>
      expect(listArchitectureRules).toHaveBeenLastCalledWith({ status: "pending", limit: 200, offset: 200 })
    );
    expect(await screen.findByRole("button", { name: /^approve rule:/i })).toBeInTheDocument();
  });

  it("US-A20: Load all pending fetches every pending page so select-all reaches every pending rule", async () => {
    listArchitectureRules.mockImplementation(async (q: { status?: string; offset?: number }) =>
      q.status === "pending"
        ? {
            rules: Array.from({ length: Math.min(200, 450 - (q.offset ?? 0)) }, (_, i) => ({
              ...pending,
              id: `p-${(q.offset ?? 0) + i}`,
            })),
            total: 450,
          }
        : { rules: [base], total: 900 }
    );
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("radio", { name: "All" }));
    fireEvent.click(await screen.findByRole("button", { name: /load all pending/i }));
    await waitFor(() =>
      expect(listArchitectureRules).toHaveBeenCalledWith({ status: "pending", limit: 200, offset: 400 })
    );
    expect(listArchitectureRules).not.toHaveBeenCalledWith({ status: "pending", limit: 200, offset: 600 });
    expect(await screen.findByRole("radio", { name: "Pending" })).toBeChecked();
    fireEvent.click(await screen.findByRole("checkbox", { name: /^select all \d+ loaded pending rules/i }));
    expect(await screen.findByText("450 selected")).toBeInTheDocument();
  });

  it("US-A19: an open Edit form keeps its input when Load more reloads the list", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 201 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^edit rule:/i }));
    fireEvent.change(await screen.findByLabelText(/^Target prefix/), { target: { value: "typed/draft" } });
    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    await waitFor(() =>
      expect(listArchitectureRules).toHaveBeenLastCalledWith({ status: "pending", limit: 200, offset: 200 })
    );
    expect(await screen.findByLabelText(/^Target prefix/)).toHaveValue("typed/draft");
  });

  it("US-A20: changing the filter after Load more fetches the new filter once, from page one", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 201 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /load more/i }));
    await waitFor(() => expect(listArchitectureRules).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: /load more/i });
    listArchitectureRules.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    await screen.findByRole("button", { name: /load more/i });
    listArchitectureRules.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: "Pending" }));
    await screen.findByRole("button", { name: /load more/i });
    expect(listArchitectureRules.mock.calls.map(([q]) => q)).toEqual([{ status: "pending", limit: 200 }]);
  });

  it("US-A19: an inferred rule offers no Delete in any status (disable it instead)", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [pending, { ...pending, id: "r-3", status: "rejected" as const }], total: 2 });
    render(<ArchitectureRulesScreen />);
    await screen.findAllByText(/pkg\/a must not import/);
    expect(screen.queryByRole("button", { name: /^delete rule:/i })).toBeNull();
  });

  it("US-A19: inferred rules offer disable/enable too; a rejected authored rule can be enabled and edited", async () => {
    const inferred = { ...pending, status: "approved" as const };
    const rejected = { ...base, id: "r-9", status: "rejected" as const, source_pattern: "x/y" };
    listArchitectureRules.mockResolvedValue({ rules: [inferred, rejected, base], total: 3 });
    setArchitectureRuleStatus.mockResolvedValue(base);
    editArchitectureRule.mockResolvedValue(base);
    render(<ArchitectureRulesScreen />);
    const disables = await screen.findAllByRole("button", { name: /^disable rule:/i });
    expect(disables).toHaveLength(2); // the approved inferred rule and the approved authored rule
    fireEvent.click(screen.getByRole("button", { name: /^enable rule:/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-9", "enable"));
    fireEvent.click(screen.getAllByRole("button", { name: /^edit rule:/i })[0]);
    fireEvent.change(await screen.findByLabelText(/^Target prefix/), { target: { value: "new/target" } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    await waitFor(() => expect(editArchitectureRule).toHaveBeenCalledWith("r-9",
      { source_pattern: "x/y", target_pattern: "new/target" }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/rule updated/i);
  });

  it("US-A18: an expired session mid-action routes to login", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 1 });
    setArchitectureRuleStatus.mockRejectedValue(new ApiError(401, "expired"));
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^disable rule:/i }));
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("US-A18: a Viewer sees the table and no write controls", async () => {
    mockIsAdmin = false;
    listArchitectureRules.mockResolvedValue({ rules: [base, pending], total: 2 });
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/app\/domain must not import/);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("US-A19: creates a boundary rule and shows a success notice", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    createArchitectureRule.mockResolvedValue(base);
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    await screen.findByRole("option", { name: "Acme / api" });
    fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
    fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "app/domain" } });
    fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "app/infra" } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    await waitFor(() => expect(createArchitectureRule).toHaveBeenCalledWith("repo-1",
      { kind: "boundary", source_pattern: "app/domain", target_pattern: "app/infra" }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/rule created/i);
  });

  it("US-A19: guidance shows a character count; blank or over-cap input is not sent and focus moves", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    await screen.findByRole("option", { name: "Acme / api" });
    fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Guidance/ }));
    expect(screen.getByText(/0 \/ 2000 characters/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Guidance text/), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    expect(await screen.findByText(/guidance text is required/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Guidance text/)).toHaveFocus();
    fireEvent.change(screen.getByLabelText(/^Guidance text/), { target: { value: "x".repeat(2001) } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    expect(await screen.findByText(/at most 2000/i)).toBeInTheDocument();
    expect(createArchitectureRule).not.toHaveBeenCalled();
  });

  it("US-A19: a boundary whose source and target are the same is not sent", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    await screen.findByRole("option", { name: "Acme / api" });
    fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
    fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "app/domain" } });
    fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "./app//domain/" } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    expect(await screen.findByText(/must differ from the source/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Target prefix/)).toHaveFocus();
    expect(createArchitectureRule).not.toHaveBeenCalled();
  });

  it("US-A19: an API rejection shows an alert and keeps the input", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    createArchitectureRule.mockRejectedValue(new ApiError(409, "an identical rule already exists"));
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    await screen.findByRole("option", { name: "Acme / api" });
    fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
    fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: /create rule|save changes/i }));
    expect(await screen.findByText(/identical rule already exists/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Source prefix/)).toHaveValue("a");
  });

  it("US-A19: disable updates via the API; delete asks for confirmation first", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 1 });
    setArchitectureRuleStatus.mockResolvedValue({ ...base, status: "rejected" });
    deleteArchitectureRule.mockResolvedValue({ deleted: true });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^disable rule:/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-1", "disable"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/rule disabled/i);
    fireEvent.click(await screen.findByRole("button", { name: /^delete rule:/i }));
    expect(deleteArchitectureRule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^confirm delete rule/i }));
    await waitFor(() => expect(deleteArchitectureRule).toHaveBeenCalledWith("r-1"));
  });

  it("US-A20: pending inferred rules are listed first with evidence; approve and reject call the API", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base, pending], total: 2 });
    setArchitectureRuleStatus.mockResolvedValue(pending);
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/pkg\/a must not import/);
    const rows = screen.getAllByRole("row");
    expect(within(rows[1]).getByText(/pkg\/a must not import/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/7 files, 3 imports/)).toBeInTheDocument();
    fireEvent.click(within(rows[1]).getByRole("button", { name: /^approve rule:/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-2", "approve"));
    fireEvent.click(await screen.findByRole("button", { name: /^reject rule:/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-2", "reject"));
  });

  it("US-A20: bulk approve loops the per-row calls and reports partial failure", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockResolvedValue({ rules: [pending, pending2], total: 2 });
    setArchitectureRuleStatus
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(new ApiError(409, "not allowed"));
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getByRole("checkbox", { name: /^select all \d+ loaded pending rules/i }));
    fireEvent.click(screen.getByRole("button", { name: /^approve 2 selected/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("notice")).toHaveTextContent("1 approved, 1 failed: pkg/c must not import pkg/b");
  });

  it("US-A20: bulk reject works and Clear selection empties the selection", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [pending, pending2], total: 2 });
    setArchitectureRuleStatus.mockResolvedValue(pending);
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getByRole("checkbox", { name: /^select all \d+ loaded pending rules/i }));
    fireEvent.click(screen.getByRole("button", { name: /clear selection/i }));
    expect(screen.queryByRole("button", { name: /^reject 2 selected/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /^select all \d+ loaded pending rules/i }));
    fireEvent.click(screen.getByRole("button", { name: /^reject 2 selected/i }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-3", "reject"));
    expect(await screen.findByTestId("notice")).toHaveTextContent("2 rejected.");
  });

  it("US-A18: Status is a radio group defaulting to Pending, not a select", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/no rules are waiting/i);
    expect(screen.getByRole("group", { name: "Status" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Pending" })).toBeChecked();
    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
    expect(listArchitectureRules).toHaveBeenCalledWith({ status: "pending", limit: 200 });
  });

  it("US-A19: Kind is a radio group with descriptions; guidance shows its field", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    expect(screen.getByRole("radio", { name: /Boundary/ })).toHaveAccessibleDescription(/must not import from the target path/);
    fireEvent.click(screen.getByRole("radio", { name: /Guidance/ }));
    expect(screen.getByRole("radio", { name: /Guidance/ })).toHaveAccessibleDescription(/free-text instruction/);
    expect(screen.getByLabelText(/^Guidance text/)).toBeInTheDocument();
  });

  it("US-A18: badges and kind are humanised and rejected is danger", async () => {
    const rejected = { ...pending, id: "r-7", status: "rejected" as const };
    listArchitectureRules.mockResolvedValue({ rules: [rejected], total: 1 });
    render(<ArchitectureRulesScreen />);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Rejected")).toHaveAttribute("data-intent", "danger");
    expect(within(table).getByText("Inferred")).toBeInTheDocument();
    expect(within(table).getByText("Boundary")).toBeInTheDocument();
  });

  it("US-A18: long guidance wraps in a capped cell and has an expand control", async () => {
    const long = { ...base, kind: "guidance" as const, guidance_text: "g".repeat(500), source_pattern: null, target_pattern: null };
    listArchitectureRules.mockResolvedValue({ rules: [long], total: 1 });
    render(<ArchitectureRulesScreen />);
    const more = await screen.findByRole("button", { name: /^show more/i });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("cell", { name: /g{500}/ })).toHaveClass("whitespace-normal", "max-w-md");
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: /^show less/i })).toHaveAttribute("aria-expanded", "true");
  });

  it("US-A19: form has hints, required markers, input hints; validates on blur and clears on input", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    expect(screen.getByRole("heading", { name: "Add rule" })).toHaveFocus();
    const source = screen.getByLabelText(/^Source prefix/);
    expect(source).toBeRequired();
    expect(source).toHaveAttribute("autocapitalize", "none");
    expect(source).toHaveAttribute("autocorrect", "off");
    expect(source).toHaveAttribute("spellcheck", "false");
    expect(source).toHaveAccessibleDescription(/e\.g\. apps\/web/);
    fireEvent.blur(source);
    expect(await screen.findByText(/source prefix is required/i)).toBeInTheDocument();
    expect(source).toBeInvalid();
    fireEvent.change(source, { target: { value: "a" } });
    expect(screen.queryByText(/source prefix is required/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Create rule" })).toBeInTheDocument();
  });

  it("US-A19: submit shows Saving... while busy; Cancel returns focus to Add rule", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    createArchitectureRule.mockReturnValue(new Promise(() => {}));
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    await screen.findByRole("option", { name: "Acme / api" });
    fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
    fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
    expect(await screen.findByRole("button", { name: "Saving..." })).toBeDisabled();
  });

  it("US-A19: closing the form returns focus to the Add rule button", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [], total: 0 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /add rule/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /add rule/i })).toHaveFocus());
  });

  it("US-A19: closing the Edit form returns focus to that rule's Edit button", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [{ ...base, status: "rejected" as const }], total: 1 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^edit rule:/i }));
    expect(screen.getByRole("heading", { name: "Edit rule" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^edit rule:/i })).toHaveFocus());
  });

  it("US-A20: bulk shows progress, names failures and keeps them selected for retry", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockResolvedValue({ rules: [pending, pending2], total: 2 });
    let release: () => void = () => {};
    setArchitectureRuleStatus
      .mockReturnValueOnce(new Promise((r) => { release = () => { r(pending); }; }))
      .mockRejectedValueOnce(new ApiError(409, "nope"));
    render(<ArchitectureRulesScreen />);
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getByRole("checkbox", { name: /^select all 2 loaded pending rules/i }));
    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));
    expect(await screen.findByText("Approving 1 of 2…")).toBeInTheDocument();
    release();
    expect(await screen.findByTestId("notice")).toHaveTextContent(/1 failed: pkg\/c must not import pkg\/b.*stay selected/);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /select rule: pkg\/c/i })).toBeChecked();
    expect(screen.getByRole("button", { name: "Approve 1 selected" })).toBeInTheDocument();
  });

  it("US-A19: delete confirm takes focus on Cancel, is announced, and Cancel returns focus to Delete", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base], total: 1 });
    render(<ArchitectureRulesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^delete rule:/i }));
    expect(screen.getByRole("alert")).toHaveTextContent("Delete this rule?");
    const cancel = screen.getByRole("button", { name: /^cancel deleting rule/i });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.getByRole("button", { name: /^delete rule:/i })).toHaveFocus());
  });

  it("US-A18: row controls are named after the rule, never its id, with 44px checkbox targets", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [pending], total: 1 });
    render(<ArchitectureRulesScreen />);
    expect(await screen.findByRole("button", { name: "Approve rule: pkg/a must not import pkg/b" })).toBeInTheDocument();
    const box = screen.getByRole("checkbox", { name: "Select rule: pkg/a must not import pkg/b" });
    expect(box.closest("label")).toHaveClass("min-h-11", "min-w-11");
    expect(screen.queryByLabelText(/r-2/)).toBeNull();
  });

  it("has no detectable accessibility violations (list and form)", async () => {
    listArchitectureRules.mockResolvedValue({ rules: [base, pending], total: 2 });
    const { container } = render(<ArchitectureRulesScreen />);
    await screen.findByText(/pkg\/a must not import/);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole("button", { name: /add rule/i }));
    fireEvent.click(await screen.findByRole("button", { name: /create rule|save changes/i }));
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getAllByRole("button", { name: /^delete rule:/i })[0]);
    expect(await axe(container)).toHaveNoViolations();
  });
});
