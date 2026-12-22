import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ToolDiscovery } from "../api/types";
import { ToolDiscoverySection } from "./ToolDiscoverySection";

const tool = (name: string, over: Record<string, unknown> = {}): ToolDiscovery["tools"][number] =>
  ({
    name, description: `${name} desc`, params: [], params_truncated: false, write_risk: false,
    score: 5, reasons: [], selectable: true, query_arg: "q", top_k_arg: null, definition_sha256: "x", ...over,
  }) as ToolDiscovery["tools"][number];

const make = (tools: ToolDiscovery["tools"], over: Partial<ToolDiscovery> = {}): ToolDiscovery =>
  ({ status: "ok", tools, total_tools: tools.length, truncated: false, suggestion: null, ...over }) as ToolDiscovery;

function show(d: ToolDiscovery, extra: { idPrefix?: string; headingLevel?: 2 | 3 | 4 | 5; onChoose?: () => void } = {}): void {
  render(<ToolDiscoverySection discovery={d} selected="" disabled={false} onChoose={extra.onChoose ?? vi.fn()} idPrefix={extra.idPrefix ?? "a"} headingLevel={extra.headingLevel} />);
}

describe("ToolDiscoverySection", () => {
  afterEach(cleanup);

  it("scopes the heading id and honours the heading level", () => {
    show(make([tool("a")]), { idPrefix: "pk-org", headingLevel: 5 });
    const heading = screen.getByRole("heading", { level: 5, name: "Tools on this server" });
    expect(heading.id).toBe("pk-org-tools-heading");
  });

  it("labels every cell for the narrow layout", () => {
    show(make([tool("a")]));
    const labels = Array.from(document.querySelectorAll("tbody td")).map((td) => td.getAttribute("data-label"));
    expect(labels).toEqual(["Tool", "Flags", "Action"]);
  });

  it("shows the top few, collapses the rest, and filters across all", () => {
    const tools = Array.from({ length: 8 }, (_, i) => tool(`tool_${i}`, { score: 100 - i }));
    show(make(tools));
    expect(screen.getByText("Show 3 more tools")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter tools by name or description"), { target: { value: "tool_7" } });
    expect(screen.queryByText(/more tools/)).toBeNull();
    expect(screen.getByRole("button", { name: "Use tool_7" })).toBeInTheDocument();
    expect(screen.getByText("1 of 8 tools match.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter tools by name or description"), { target: { value: "zzz" } });
    expect(screen.getByText("No tool matches this filter.")).toBeInTheDocument();
  });

  it("badges the best match and cancelling the write-risk dialog chooses nothing", () => {
    const onChoose = vi.fn();
    show(make([tool("kb", { write_risk: true })], { suggestion: { search_tool: "kb", query_arg: "q", top_k_arg: null, confidence: "high" } }), { onChoose });
    expect(screen.getByText("Best match")).toBeInTheDocument();
    expect(screen.getByText(/Match confidence: high/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use kb" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true }));
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("says '1 tool found' in the singular and marks the chosen tool pressed", () => {
    render(<ToolDiscoverySection discovery={make([tool("kb")])} selected="kb" disabled={false} onChoose={vi.fn()} idPrefix="a" />);
    expect(screen.getByText("1 tool found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use kb" })).toHaveAttribute("aria-pressed", "true");
  });
});
