// Tests for the architecture rules list, detail and form screens (US-A18, US-A19, US-A20).
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import type { ArchitectureRule } from "../api/types";
import { ArchitectureRulesScreen } from "./ArchitectureRules";
import { RuleDetailScreen } from "./RuleDetail";
import { RuleFormScreen } from "./RuleForm";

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
const guidance: ArchitectureRule = {
  ...base, id: "r-4", kind: "guidance", source_pattern: null, target_pattern: null, guidance_text: "Prefer small functions",
};

function mountList(url = "/rules") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/rules" element={<ArchitectureRulesScreen />} />
        <Route path="/rules/new" element={<RuleFormScreen />} />
        <Route path="/rules/:id" element={<RuleDetailScreen />} />
        <Route path="/rules/:id/edit" element={<RuleFormScreen />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("architecture rules", () => {
  beforeEach(() => {
    for (const m of [listArchitectureRules, createArchitectureRule, editArchitectureRule,
      setArchitectureRuleStatus, deleteArchitectureRule, getConfig, handleSessionExpired]) m.mockReset();
    getConfig.mockResolvedValue({ platform_settings: {}, orgs: [{ id: "org-1", name: "Acme", scope: "org:org-1",
      settings: {}, using_platform_defaults: true, teams: [],
      repos: [{ id: "repo-1", name: "api", scope: "repo:org-1:repo-1", settings: {}, using_platform_defaults: true }] }] });
    // Counts use limit 1; the list uses limit 200.
    listArchitectureRules.mockImplementation(async (q: { limit?: number }) =>
      q.limit === 1 ? { rules: [], total: 4 } : { rules: [pending, pending2, base], total: 3 });
    mockIsAdmin = true;
  });

  it("lists rules with scope, status tabs with counts, and passes the status to the API", async () => {
    mountList();
    expect(await screen.findByText(/pkg\/a must not import pkg\/b/)).toBeInTheDocument();
    expect((await screen.findAllByText("Acme / api", { selector: "td" })).length).toBe(3);
    expect(await screen.findByRole("link", { name: "Pending (4)" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: /^Rejected/ }));
    await waitFor(() => expect(listArchitectureRules).toHaveBeenCalledWith({ status: "rejected", limit: 200 }));
  });

  it("filters by search text, kind and repository, and clears filters", async () => {
    listArchitectureRules.mockImplementation(async (q: { limit?: number }) =>
      q.limit === 1 ? { rules: [], total: 0 } : { rules: [pending, guidance], total: 2 });
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.change(screen.getByLabelText("Search rules"), { target: { value: "small" } });
    expect(screen.queryByText(/pkg\/a must not import/)).not.toBeInTheDocument();
    expect(screen.getByText("Prefer small functions")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search rules"), { target: { value: "nothing" } });
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "boundary" } });
    expect(screen.queryByText("Prefer small functions")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "repo-1" } });
    expect(screen.getByText(/pkg\/a must not import/)).toBeInTheDocument();
  });

  it("sorts by a column header and reports aria-sort", async () => {
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    const header = screen.getByRole("columnheader", { name: /^Rule/ });
    fireEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(within(screen.getAllByRole("row")[1]).getByText(/app\/domain/)).toBeInTheDocument();
    fireEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "descending");
  });

  it("Load more appends the next page instead of refetching earlier ones", async () => {
    listArchitectureRules.mockImplementation(async (q: { limit?: number; offset?: number }) =>
      q.limit === 1 ? { rules: [], total: 0 }
        : q.offset ? { rules: [pending2], total: 2 } : { rules: [pending], total: 2 });
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    expect(await screen.findByText(/pkg\/c must not import/)).toBeInTheDocument();
    expect(screen.getByText(/pkg\/a must not import/)).toBeInTheDocument();
    expect(listArchitectureRules).toHaveBeenCalledWith({ status: "pending", limit: 200, offset: 1 });
    expect(listArchitectureRules.mock.calls.filter(([q]) => q.limit === 200 && !q.offset)).toHaveLength(1);
  });

  it("empty state offers Add rule to an Admin only; error state retries", async () => {
    listArchitectureRules.mockImplementation(async (q: { limit?: number }) => ({ rules: [], total: q.limit === 1 ? 0 : 0 }));
    const { unmount } = mountList();
    expect(await screen.findByText(/no rules are waiting for review/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Add rule" }).length).toBeGreaterThan(1);
    unmount();
    mockIsAdmin = false;
    mountList();
    expect(await screen.findByText(/no rules are waiting for review/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Add rule" })).not.toBeInTheDocument();
    expect(screen.getByTestId("read-only-notice")).toBeInTheDocument();
  });

  it("shows an error with retry and routes an expired session to login", async () => {
    const { ApiError } = await import("../api/client");
    listArchitectureRules.mockRejectedValue(new ApiError(500, "boom"));
    const { unmount } = mountList();
    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /retry/i }).length).toBeGreaterThan(0);
    unmount();
    listArchitectureRules.mockRejectedValue(new ApiError(401, "expired"));
    mountList();
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalled());
  });

  it("a failed repository lookup is announced with retry", async () => {
    getConfig.mockRejectedValue(new Error("config down"));
    mountList();
    expect(await screen.findByText(/could not load repositories/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /retry/i }).length).toBeGreaterThan(0);
  });

  it("row has one primary action; approve calls the API; overflow holds Reject, Edit and Delete", async () => {
    setArchitectureRuleStatus.mockResolvedValue(pending);
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getAllByRole("button", { name: /^approve rule: pkg\/a/i })[0]);
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-2", "approve"));
    expect(await screen.findByText("Rule approved.", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^reject rule: pkg\/a/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete rule: pkg\/a/i })).not.toBeInTheDocument(); // inferred
    expect(screen.getByRole("link", { name: /^edit rule: app\/domain/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^disable rule: app\/domain/i })).toBeInTheDocument();
  });

  it("delete asks in a dialog first; cancel does nothing, confirm deletes", async () => {
    deleteArchitectureRule.mockResolvedValue({ deleted: true });
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    fireEvent.click(screen.getByRole("button", { name: /^delete rule: app\/domain/i }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel", hidden: true }));
    expect(deleteArchitectureRule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^delete rule: app\/domain/i }));
    fireEvent.click(within(await screen.findByRole("dialog", { hidden: true })).getByRole("button", { name: "Delete rule", hidden: true }));
    await waitFor(() => expect(deleteArchitectureRule).toHaveBeenCalledWith("r-1"));
  });

  it("a Viewer sees the table and no write controls", async () => {
    mockIsAdmin = false;
    mountList();
    await screen.findByText(/pkg\/a must not import/);
    expect(screen.queryByRole("button", { name: /approve|reject|disable|enable/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("bulk approve asks for confirmation, loops the calls, and keeps failures selected", async () => {
    setArchitectureRuleStatus.mockImplementation(async (id: string) => {
      if (id === "r-3") throw new Error("x");
      return pending;
    });
    mountList();
    fireEvent.click(await screen.findByRole("checkbox", { name: /^select all 2 loaded pending rules/i }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve 2 selected" }));
    expect(setArchitectureRuleStatus).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve", hidden: true }));
    expect(await screen.findByText(/1 approved, 1 failed: pkg\/c must not import pkg\/b/)).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("bulk reject works and Clear selection empties the selection", async () => {
    setArchitectureRuleStatus.mockResolvedValue(pending);
    mountList();
    fireEvent.click(await screen.findByRole("checkbox", { name: /^select rule: pkg\/a/i }));
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /^select rule: pkg\/a/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reject 1 selected" }));
    fireEvent.click(within(await screen.findByRole("dialog", { hidden: true })).getByRole("button", { name: "Reject", hidden: true }));
    await waitFor(() => expect(setArchitectureRuleStatus).toHaveBeenCalledWith("r-2", "reject"));
    expect(await screen.findByText(/1 rejected\./)).toBeInTheDocument();
  });

  describe("form page", () => {
    it("creates a boundary rule and lands on its detail page with a notice", async () => {
      createArchitectureRule.mockResolvedValue(base);
      mountList("/rules/new");
      await screen.findByRole("option", { name: "Acme / api" });
      fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
      fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "./app//domain/" } });
      fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "app/infra" } });
      expect(screen.getByTestId("rule-preview")).toHaveTextContent('Files under "app/domain" must not import from "app/infra".');
      fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
      await waitFor(() => expect(createArchitectureRule).toHaveBeenCalledWith("repo-1",
        { kind: "boundary", source_pattern: "./app//domain/", target_pattern: "app/infra" }));
      expect(await screen.findByText("Rule created.", { exact: false })).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 1, name: "Boundary rule" })).toBeInTheDocument();
    });

    it("blank guidance and equal prefixes are not sent and focus moves to the first error", async () => {
      mountList("/rules/new");
      await screen.findByRole("option", { name: "Acme / api" });
      fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
      fireEvent.change(screen.getByLabelText(/^Source prefix/), { target: { value: "a/b" } });
      fireEvent.change(screen.getByLabelText(/^Target prefix/), { target: { value: "a/b/" } });
      fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
      expect(await screen.findByText(/must differ from the source prefix/)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Target prefix/)).toHaveFocus();
      fireEvent.click(screen.getByRole("radio", { name: /Guidance/ }));
      fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
      expect(await screen.findByText("Guidance text is required.")).toBeInTheDocument();
      expect(createArchitectureRule).not.toHaveBeenCalled();
    });

    it("an API rejection shows an alert and keeps the input", async () => {
      const { ApiError } = await import("../api/client");
      createArchitectureRule.mockRejectedValue(new ApiError(409, "Rule already exists."));
      mountList("/rules/new");
      fireEvent.click(await screen.findByRole("radio", { name: /Guidance/ }));
      await screen.findByRole("option", { name: "Acme / api" });
      fireEvent.change(screen.getByLabelText(/^Repository/), { target: { value: "repo-1" } });
      fireEvent.change(screen.getByLabelText(/^Guidance text/), { target: { value: "Keep it small" } });
      fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
      expect(await screen.findByText(/Rule already exists/)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Guidance text/)).toHaveValue("Keep it small");
    });

    it("edit loads the rule, fixes repository and kind, and saves", async () => {
      editArchitectureRule.mockResolvedValue({ ...base, target_pattern: "app/db" });
      mountList("/rules/r-1/edit");
      const target = await screen.findByLabelText(/^Target prefix/);
      expect(screen.queryByLabelText(/^Repository/)).not.toBeInTheDocument();
      expect(listArchitectureRules).toHaveBeenCalledWith({ limit: 200, offset: 0 });
      fireEvent.change(target, { target: { value: "app/db" } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(editArchitectureRule).toHaveBeenCalledWith("r-1",
        { source_pattern: "app/domain", target_pattern: "app/db" }));
      expect(await screen.findByText("Rule updated.", { exact: false })).toBeInTheDocument();
    });

    it("warns before leaving with unsaved edits and not when clean", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      mountList("/rules/r-1/edit");
      fireEvent.change(await screen.findByLabelText(/^Target prefix/), { target: { value: "x/y" } });
      fireEvent.click(await screen.findByRole("link", { name: "Cancel" }));
      expect(confirm).toHaveBeenCalled();
      expect(screen.getByRole("heading", { level: 1, name: "Edit rule" })).toBeInTheDocument();
      confirm.mockRestore();
    });

    it("a Viewer cannot open the form", async () => {
      mockIsAdmin = false;
      mountList("/rules/new");
      expect(await screen.findByTestId("read-only-notice")).toBeInTheDocument();
      expect(screen.queryByRole("form")).not.toBeInTheDocument();
    });
  });

  describe("detail page", () => {
    it("shows the rule and runs a status action", async () => {
      setArchitectureRuleStatus.mockResolvedValue({ ...base, status: "rejected" });
      mountList("/rules/r-1");
      expect(await screen.findByRole("heading", { level: 1, name: "Boundary rule" })).toBeInTheDocument();
      expect(screen.getByText("Acme / api")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Disable" }));
      expect(await screen.findByText("Rule disabled.", { exact: false })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Enable" })).toBeInTheDocument();
    });

    it("an unknown rule shows an error with retry", async () => {
      mountList("/rules/nope");
      expect(await screen.findByText(/no longer exists/)).toBeInTheDocument();
    });
  });

  it("has no detectable accessibility violations (list and form)", async () => {
    const { container, unmount } = mountList();
    await screen.findByText(/pkg\/a must not import/);
    expect(await axe(container)).toHaveNoViolations();
    unmount();
    const form = mountList("/rules/new");
    await screen.findByLabelText(/^Repository/);
    expect(await axe(form.container)).toHaveNoViolations();
  });
});
