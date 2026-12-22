// Rule detail page: delete flow, failed writes, Viewer, and the inferred/guidance layouts (US-A18–A20).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import type { ArchitectureRule } from "../api/types";
import { RuleDetailScreen } from "./RuleDetail";

const setArchitectureRuleStatus = vi.fn();
const deleteArchitectureRule = vi.fn();
vi.mock("../api/endpoints", () => ({
  setArchitectureRuleStatus: (...a: unknown[]) => setArchitectureRuleStatus(...a),
  deleteArchitectureRule: (...a: unknown[]) => deleteArchitectureRule(...a),
  getConfig: () => Promise.resolve({ platform_settings: {}, orgs: [] }),
  listArchitectureRules: () => Promise.reject(new Error("unreachable")),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: () => { handleSessionExpired(); } }),
}));

const authored: ArchitectureRule = {
  id: "r1", org_id: "o", repo_id: null, team_id: null, kind: "guidance", source: "authored", status: "approved",
  source_pattern: null, target_pattern: null, guidance_text: "Prefer small functions", evidence_import_count: null,
  evidence_file_count: null, created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z",
};
const inferred: ArchitectureRule = {
  ...authored, id: "r2", kind: "boundary", source: "inferred", status: "pending", guidance_text: null,
  source_pattern: "pkg/a", target_pattern: "pkg/b", evidence_file_count: 7, evidence_import_count: 3,
};

async function mount(rule: ArchitectureRule, notice?: string) {
  render(
    <MemoryRouter initialEntries={[{ pathname: `/rules/${rule.id}`, state: { rule, notice } }]}>
      <Routes>
        <Route path="/rules" element={<p>Rules list</p>} />
        <Route path="/rules/:id" element={<RuleDetailScreen />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { level: 1 });
}

describe("RuleDetailScreen", () => {
  beforeEach(() => {
    setArchitectureRuleStatus.mockReset();
    deleteArchitectureRule.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("shows a notice handed over from the form", async () => {
    await mount(authored, "Rule saved.");
    expect(screen.getByText("Rule saved.", { exact: false })).toBeInTheDocument();
  });

  it("shows inferred evidence, and offers Approve and Reject but no Edit or Delete", async () => {
    await mount(inferred);
    expect(screen.getByText("7 files, 3 imports")).toBeInTheDocument();
    expect(screen.getByText("Files under pkg/a must not import from pkg/b.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reject" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("deletes only after the confirm step, then returns to the list with a notice", async () => {
    deleteArchitectureRule.mockResolvedValue(undefined);
    await mount(authored);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteArchitectureRule).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Delete rule" }));
    await waitFor(() => { expect(screen.getByText("Rules list")).toBeInTheDocument(); });
    expect(deleteArchitectureRule).toHaveBeenCalledWith("r1");
  });

  it("cancelling the confirm step deletes nothing", async () => {
    await mount(authored);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Delete rule" })).toBeNull();
    expect(deleteArchitectureRule).not.toHaveBeenCalled();
  });

  it("a failed delete closes the dialog and shows the server's reason", async () => {
    deleteArchitectureRule.mockRejectedValue(new ApiError(409, "Rule is in use."));
    await mount(authored);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete rule" }));
    expect(await screen.findByText("Rule is in use.", { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete rule" })).toBeNull();
  });

  it("a failed status change shows an error and keeps the old status", async () => {
    setArchitectureRuleStatus.mockRejectedValue(new Error("boom"));
    await mount(authored);
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    expect(await screen.findByText("The action failed. Try again.", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable" })).toBeEnabled();
  });

  it("gives a Viewer the facts and no actions", async () => {
    mockIsAdmin = false;
    await mount(authored);
    expect(screen.getByText("Guidance")).toBeInTheDocument();
    expect(screen.getByTestId("read-only-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disable" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });
});
