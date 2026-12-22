import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { ArchitectureRule } from "../api/types";
import { ListFilter } from "../components/ListFilter";
import { ProductKnowledgeOverview } from "./ProductKnowledgeOverview";
import { RuleRow } from "./RuleRow";

const rule = (over: Partial<ArchitectureRule> = {}): ArchitectureRule => ({
  id: "r1", org_id: "o", repo_id: null, team_id: null, kind: "guidance", source: "authored", status: "pending",
  source_pattern: null, target_pattern: null, guidance_text: "Keep adapters thin", evidence_import_count: null,
  evidence_file_count: null, created_at: "", updated_at: "", ...over,
});

function row(r: ArchitectureRule, isAdmin = true) {
  const handlers = { onSelect: vi.fn(), onAction: vi.fn(), onAskDelete: vi.fn() };
  render(
    <MemoryRouter>
      <table><tbody>
        <RuleRow rule={r} scope="Org" isAdmin={isAdmin} busy={false} selected={false} {...handlers} />
      </tbody></table>
    </MemoryRouter>,
  );
  return handlers;
}

describe("ListFilter", () => {
  it("is a labelled search box that reports typing", () => {
    const onChange = vi.fn();
    render(<ListFilter label="Filter things" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Filter things"), { target: { value: "abc" } });
    expect(onChange).toHaveBeenCalledWith("abc");
  });
});

describe("RuleRow", () => {
  it("offers the next step for a pending authored rule, with edit and delete in the menu", () => {
    const h = row(rule());
    fireEvent.click(screen.getByRole("button", { name: /^Approve rule/ }));
    expect(h.onAction).toHaveBeenCalledWith("approve");
    fireEvent.click(screen.getByRole("button", { name: /^Reject rule/ }));
    expect(h.onAction).toHaveBeenCalledWith("reject");
    fireEvent.click(screen.getByRole("button", { name: /^Delete rule/ }));
    expect(h.onAskDelete).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /^Edit rule/ })).toHaveAttribute("href", "/rules/r1/edit");
    fireEvent.click(screen.getByRole("checkbox", { name: /^Select rule/ }));
    expect(h.onSelect).toHaveBeenCalled();
  });

  it("never offers delete, edit or select for a decided inferred rule, and shows its evidence", () => {
    row(rule({ source: "inferred", status: "approved", evidence_file_count: 4, evidence_import_count: 9 }));
    expect(screen.getByRole("button", { name: /^Disable rule/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Delete rule/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Edit rule/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText("Evidence: 4 files, 9 imports")).toBeInTheDocument();
    expect(screen.getByText("No other actions")).toBeInTheDocument();
  });

  it("shows a Viewer no actions", () => {
    row(rule(), false);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("ProductKnowledgeOverview", () => {
  const base = { status: "active" as const, preview: "Jira via Acme", details: null, tested: false, isAdmin: true, inherited: false };

  it("labels the setup action by whether this scope has its own saved values", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<ProductKnowledgeOverview {...base} inherited onEdit={onEdit} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Override for this scope" }));
    expect(onEdit).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Remove override" })).toBeNull();
    rerender(<ProductKnowledgeOverview {...base} status="none" onEdit={onEdit} onRemove={vi.fn()} />);
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set up provider" })).toBeInTheDocument();
  });

  it("lists saved values and lets an Admin edit or remove them", () => {
    const onRemove = vi.fn();
    render(
      <ProductKnowledgeOverview {...base} tested details={[{ label: "Endpoint", value: "https://x" }]}
        onEdit={vi.fn()} onRemove={onRemove} />,
    );
    expect(screen.getByText("Endpoint")).toBeInTheDocument();
    expect(screen.getByText("Tested")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove override" }));
    expect(onRemove).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("shows a Viewer the state read-only, with no actions", () => {
    render(<ProductKnowledgeOverview {...base} status="disabled" isAdmin={false} onEdit={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
