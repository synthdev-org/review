// Component tests for the provider panel's "Advanced: tool mapping" section
// (a provider that is not a review product-knowledge contract server).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { ScopeSettings } from "../api/types";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

const setConfig = vi.fn();
const testConnection = vi.fn();

vi.mock("../api/endpoints", () => ({
  setConfig: (...args: unknown[]) => setConfig(...args),
  testProductKnowledgeConnection: (...args: unknown[]) => testConnection(...args),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: true, handleSessionExpired: vi.fn() }),
}));

const PK = "product_knowledge_provider";
const base = {
  enabled: true,
  display_name: "Acme RAG",
  endpoint_url: "https://rag.example.com/mcp",
  credential_ref: null,
  allow_public_repos: false,
  issue_key_prefixes: [],
};

function node(value: Record<string, unknown> | null): ScopeSettings {
  return {
    scope: "platform",
    settings: value ? { [PK]: value } : {},
    effective: {},
  } as unknown as ScopeSettings;
}

function renderPanel(value: Record<string, unknown> | null = base): ReturnType<typeof render> {
  return render(
    <ProductKnowledgePanel
      node={node(value)}
      support={{
        credentials: { status: "success", data: [] },
        onRetryCredentials: () => undefined,
        scopeNames: {},
      }}
      onSaved={() => undefined}
    />
  );
}

const field = (label: RegExp | string): HTMLInputElement => screen.getByLabelText(label);

describe("ProductKnowledgePanel tool mapping", () => {
  beforeEach(() => {
    setConfig.mockReset();
    setConfig.mockResolvedValue(undefined);
    testConnection.mockReset();
  });
  afterEach(cleanup);

  it("is collapsed and leaves the saved value untouched when no mapping is set", async () => {
    renderPanel(null);
    expect(screen.getByText("Advanced: tool mapping").closest("details")).not.toHaveAttribute("open");
    fireEvent.change(field("Display name"), { target: { value: "Acme RAG" } });
    fireEvent.change(field("Endpoint URL"), { target: { value: "https://rag.example.com/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(setConfig).toHaveBeenCalled());
    expect(setConfig.mock.calls[0][2]).not.toHaveProperty("tool_mapping");
  });

  it("saves the mapping with defaults for the argument names and null for an empty count name", async () => {
    renderPanel();
    fireEvent.change(field("Search tool name"), { target: { value: "kb_search" } });
    fireEvent.change(field("Query argument name"), { target: { value: "q" } });
    fireEvent.change(field(/Result-count argument name/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(setConfig).toHaveBeenCalled());
    expect(setConfig.mock.calls[0][2]).toMatchObject({
      tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null },
    });
  });

  it("opens by itself and prefills when a mapping is saved, and clearing the tool drops it", async () => {
    renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: "limit" } });
    expect(screen.getByText("Advanced: tool mapping").closest("details")).toHaveAttribute("open");
    expect(field("Search tool name").value).toBe("kb_search");
    expect(field("Query argument name").value).toBe("q");
    expect(field(/Result-count argument name/).value).toBe("limit");
    fireEvent.change(field("Search tool name"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(setConfig).toHaveBeenCalled());
    expect(setConfig.mock.calls[0][2]).not.toHaveProperty("tool_mapping");
  });

  it("shows the server's 422 on the search tool field and opens the section", async () => {
    setConfig.mockRejectedValue(
      new ApiError(422, "tool_mapping.search_tool: String should match pattern")
    );
    renderPanel();
    fireEvent.change(field("Search tool name"), { target: { value: "bad name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    expect(await screen.findByText(/should match pattern/)).toBeInTheDocument();
    expect(field("Search tool name")).toHaveAttribute("aria-invalid", "true");
  });

  it("repeats a refused save next to the Save button, which the collapsed section hides", async () => {
    setConfig.mockRejectedValue(new ApiError(422, "tool_mapping.search_tool: String should match pattern"));
    renderPanel();
    fireEvent.change(field("Search tool name"), { target: { value: "bad name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    expect(await screen.findByText(/Not saved\. Fix the marked field/)).toBeInTheDocument();
  });

  it("does not name a review contract version after a successful mapped test", async () => {
    testConnection.mockResolvedValue({ status: "ok", message: "Connected", negotiated_version: "1", latency_ms: 73 });
    renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    const text = await screen.findByText(/Connected/);
    expect(text.closest("[role=status]")).toHaveTextContent("(73 ms)");
    expect(text.closest("[role=status]")).not.toHaveTextContent(/contract v1/);
  });

  it("tests a saved mapped provider with its mapping", async () => {
    testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
    renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(testConnection).toHaveBeenCalled());
    expect(testConnection.mock.calls[0][0]).toBe("https://rag.example.com/mcp");
    expect(testConnection.mock.calls[0][3]).toEqual({ search_tool: "kb_search", query_arg: "q", top_k_arg: null });
  });

  describe("mapping fields are described (a11y)", () => {
    const described = (el: HTMLElement): string =>
      (el.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((i) => document.getElementById(i)?.textContent ?? "MISSING")
        .join(" | ");
    const ARGS = ["Query argument name", "Result-count argument name (empty = not sent)"];

    it("ties the tool and both argument fields to the help text", () => {
      renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: "limit" } });
      for (const label of ["Search tool name", ...ARGS]) {
        expect(described(field(label))).toMatch(/^\S.*/);
        expect(described(field(label))).not.toMatch(/MISSING|Refused/);
        expect(field(label)).toHaveAttribute("aria-invalid", "false");
      }
    });

    it("adds the refusal and the acknowledgement copy while the error shows, keeping the help", async () => {
      setConfig.mockRejectedValueOnce(new ApiError(422, "mapped_tool_looks_like_write"));
      renderPanel();
      fireEvent.change(field("Search tool name"), { target: { value: "delete_docs" } });
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await screen.findByText(/Refused: this tool's name/);
      const help = described(field(ARGS[0])).split(" | ")[0];
      for (const label of ["Search tool name", ...ARGS]) {
        expect(field(label)).toHaveAttribute("aria-invalid", "true");
        expect(described(field(label))).toContain(help);
        expect(described(field(label))).toMatch(/Refused: this tool's name/);
        expect(described(field(label))).not.toContain("MISSING");
      }
      expect(described(field("Search tool name"))).toMatch(/recorded in the audit log/);
    });
  });

  describe("write-risk refusal (US-PK26)", () => {
    const REFUSED = new ApiError(422, "mapped_tool_looks_like_write");
    const ACK = /I accept that this tool may change data/;

    it("offers no acknowledge checkbox for an unflagged tool", () => {
      renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null } });
      expect(screen.queryByLabelText(ACK)).not.toBeInTheDocument();
    });

    it("shows the refusal on the search tool, reveals the checkbox, and saves the acknowledgement", async () => {
      setConfig.mockRejectedValueOnce(REFUSED);
      renderPanel();
      fireEvent.change(field("Search tool name"), { target: { value: "delete_docs" } });
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      expect(await screen.findByText(/Refused: this tool's name, description or server hints/)).toBeInTheDocument();
      expect(field("Search tool name")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText(/recorded in the audit log with your name/)).toBeInTheDocument();

      fireEvent.click(field(ACK));
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await waitFor(() => expect(setConfig).toHaveBeenCalledTimes(2));
      expect(setConfig.mock.calls[1][2]).toMatchObject({
        tool_mapping: { search_tool: "delete_docs", acknowledged_write_risk_tool: "delete_docs" },
      });
    });

    it("shows the same refusal when Test connection is refused", async () => {
      testConnection.mockRejectedValue(REFUSED);
      renderPanel({ ...base, tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Refused: this tool's name/)).toBeInTheDocument();
      expect(field(ACK)).not.toBeChecked();
    });

    it("round-trips a saved acknowledgement and sends it with Test connection", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel({
        ...base,
        tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null, acknowledged_write_risk_tool: "delete_docs" },
      });
      expect(field(ACK)).toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
      expect(testConnection.mock.calls[0][3]).toEqual({
        search_tool: "delete_docs",
        query_arg: "q",
        top_k_arg: null,
        acknowledged_write_risk_tool: "delete_docs",
      });
    });

    it("drops the acknowledgement when a different tool is typed", () => {
      renderPanel({
        ...base,
        tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null, acknowledged_write_risk_tool: "delete_docs" },
      });
      fireEvent.change(field("Search tool name"), { target: { value: "kb_search" } });
      expect(screen.queryByLabelText(ACK)).not.toBeInTheDocument();
    });

    it("has no accessibility violations with the checkbox shown", async () => {
      const view = renderPanel({
        ...base,
        tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null, acknowledged_write_risk_tool: "delete_docs" },
      });
      expect(await axe(view.container)).toHaveNoViolations();
    });
  });

  it("has no accessibility violations with the section open", async () => {
    const view = renderPanel({
      ...base,
      tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: "limit" },
    });
    expect(await axe(view.container)).toHaveNoViolations();
  });

  describe("tool pinning (US-PK28)", () => {
    const LIVE = "ab".repeat(32);
    const OLD = "cd".repeat(32);
    const mapped = { search_tool: "kb_search", query_arg: "q", top_k_arg: null };

    it("pre-fills the pin from a successful test, says saving pins it, and saves it", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: LIVE });
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Saving pins it/)).toBeInTheDocument();
      expect(screen.getByText(LIVE.slice(0, 12))).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2]).toMatchObject({
        tool_mapping: { search_tool: "kb_search", pinned_definition_sha256: LIVE },
      });
    });

    it("warns when the live definition differs from the saved pin", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: LIVE });
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/different from the one you pinned/)).toBeInTheDocument();
    });

    it("leaves a matching pin alone and sends no pin for an unpinned mapping", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: LIVE });
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: LIVE } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
      expect(screen.queryByText(/Saving pins it|different from the one you pinned/)).not.toBeInTheDocument();
      cleanup();
      renderPanel({ ...base, tool_mapping: mapped });
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
    });

    it("drops the pin when a different tool is typed, and on Remove pin", () => {
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      fireEvent.click(screen.getByRole("button", { name: "Remove pin" }));
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
      cleanup();
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      fireEvent.change(field("Search tool name"), { target: { value: "other_search" } });
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
    });

    it("binds the acknowledgement to the tool on the wire and drops it when the tool changes", async () => {
      renderPanel({
        ...base,
        tool_mapping: { ...mapped, search_tool: "delete_docs", acknowledged_write_risk_tool: "delete_docs" },
      });
      fireEvent.change(field("Search tool name"), { target: { value: "kb_search" } });
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2].tool_mapping).not.toHaveProperty("acknowledged_write_risk_tool");
    });

    it("shows the server's mismatch refusal on the search tool", async () => {
      setConfig.mockRejectedValueOnce(new ApiError(422, "acknowledgement_tool_mismatch"));
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.change(field("Query argument name"), { target: { value: "z" } });
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      expect(await screen.findByText(/acceptance was given for a different tool/)).toBeInTheDocument();
    });

    it("shows the refusal to save an acknowledgement without a pin", async () => {
      setConfig.mockRejectedValueOnce(new ApiError(422, "acknowledgement_requires_pin"));
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.change(field("Query argument name"), { target: { value: "z" } });
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      expect(await screen.findByText(/needs a pinned definition/)).toBeInTheDocument();
    });

    it("says that saving checks the tool name only", () => {
      renderPanel({ ...base, tool_mapping: mapped });
      expect(screen.getByText(/Saving checks the tool name only/)).toBeInTheDocument();
    });

    it("has no accessibility violations with a pin shown", async () => {
      const view = renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      expect(await axe(view.container)).toHaveNoViolations();
    });
  });

  describe("tool discovery", () => {
    const tool = (over: Record<string, unknown>): Record<string, unknown> => ({
      name: "kb_search",
      description: "Search the knowledge base",
      params: [
        { name: "q", type: "string", required: true, description: null, selectable: true },
        { name: "limit", type: "integer", required: false, description: null, selectable: true },
      ],
      params_truncated: false,
      write_risk: false,
      score: 80,
      reasons: ["name_search_word"],
      selectable: true,
      query_arg: "q",
      top_k_arg: "limit",
      definition_sha256: "ab".repeat(32),
      ...over,
    });
    const discovery = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
      status: "ok",
      tools: [
        tool({}),
        tool({ name: "delete_doc", description: "Delete a doc", write_risk: true, score: 10, query_arg: "text", top_k_arg: null, params: [
          { name: "text", type: "string", required: true, description: null, selectable: true },
        ] }),
        tool({ name: "bad name", selectable: false, score: 1 }),
      ],
      total_tools: 3,
      truncated: false,
      suggestion: { search_tool: "kb_search", query_arg: "q", top_k_arg: "limit", confidence: "high" },
      ...over,
    });
    async function runTest(d: Record<string, unknown> | null): Promise<void> {
      testConnection.mockResolvedValue({ status: "no_contract", message: "No contract", discovery: d });
      renderPanel();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
    }

    it("asks for discovery and lists the tools", async () => {
      await runTest(discovery());
      expect(await screen.findByText("Tools on this server")).toBeInTheDocument();
      expect(testConnection.mock.calls[0][4]).toEqual({ discoverTools: true });
      expect(screen.getByText("3 tools found")).toBeInTheDocument();
      expect(screen.getByText("kb_search")).toBeInTheDocument();
      expect(screen.getByText("Might change data")).toBeInTheDocument();
      expect(screen.getByText("Name not allowed in a mapping.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Use bad name as the search tool" })).toBeDisabled();
    });

    it("Use suggestion fills the unsaved fields and never saves", async () => {
      await runTest(discovery());
      fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: kb_search \(high\)/ }));
      expect(field("Search tool name").value).toBe("kb_search");
      expect(field("Query argument name").value).toBe("q");
      expect(field(/Result-count argument name/).value).toBe("limit");
      expect(screen.getByText("Search tool set to kb_search. Not saved.")).toBeInTheDocument();
      expect(screen.getByText("Advanced: tool mapping").closest("details")).toHaveAttribute("open");
      expect(setConfig).not.toHaveBeenCalled();
      // the discovery stays visible although the form is now unsaved
      expect(screen.getByText("Tools on this server")).toBeInTheDocument();
    });

    it("choosing a candidate offers param dropdowns", async () => {
      await runTest(discovery({ suggestion: null }));
      expect(screen.getByText("No single clear search tool. Pick one from the list.")).toBeInTheDocument();
      fireEvent.click(await screen.findByRole("button", { name: "Use kb_search as the search tool" }));
      expect(field("Query argument name").tagName).toBe("SELECT");
      expect(field("Query argument name").value).toBe("q");
      expect(field(/Result-count argument name/).value).toBe("limit");
      expect(screen.getByRole("button", { name: "Use kb_search as the search tool" })).toHaveAttribute("aria-current", "true");
    });

    it("needs a second step to choose a write-risk tool and then warns", async () => {
      await runTest(discovery());
      fireEvent.click(await screen.findByRole("button", { name: "Use delete_doc as the search tool" }));
      expect(field("Search tool name").value).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Choose delete_doc anyway" }));
      expect(field("Search tool name").value).toBe("delete_doc");
      expect(screen.getAllByText(/only choose a tool that only reads/).length).toBeGreaterThan(0);
    });

    it("renders hostile provider text as plain text", async () => {
      const evil = '<img src=x onerror="alert(1)"><b>x</b>';
      await runTest(discovery({ tools: [tool({ name: "kb_search", description: evil })], suggestion: null }));
      expect(document.querySelector("img")).toBeNull();
      expect(screen.getByText(evil)).toBeInTheDocument();
    });

    it("shows truncated, empty, failed and contract states", async () => {
      await runTest(discovery({ truncated: true, total_tools: 90 }));
      expect(await screen.findByText(/Only the first 3 tools are shown/)).toBeInTheDocument();
      cleanup();
      await runTest(discovery({ status: "empty", tools: [], total_tools: 0, suggestion: null }));
      expect(await screen.findByText("The server lists no tools.")).toBeInTheDocument();
      cleanup();
      await runTest(discovery({ status: "failed", tools: [], total_tools: 0, suggestion: null }));
      expect(await screen.findByText("The connection works but the tool list could not be read.")).toBeInTheDocument();
      cleanup();
      await runTest(discovery({ tools: [tool({ name: "product_knowledge_contract" })], suggestion: null }));
      expect(await screen.findByText(/speaks the review contract/)).toBeInTheDocument();
    });

    it("shows no section when discovery is absent and has no a11y violations when shown", async () => {
      await runTest(null);
      expect(screen.queryByText("Tools on this server")).toBeNull();
      cleanup();
      await runTest(discovery());
      await screen.findByText("Tools on this server");
      expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations();
    });
  });

  describe("first-time setup flow", () => {
    it("starts a new provider enabled, with the switch next to Save, and keeps a saved off value", async () => {
      renderPanel(null);
      const use = screen.getByRole("checkbox", { name: "Use this provider in reviews" });
      expect(use).toBeChecked();
      expect(screen.getByRole("button", { name: "Save provider" }).closest("form")).toContainElement(use);
      cleanup();
      renderPanel({ ...base, enabled: false });
      expect(screen.getByRole("checkbox", { name: "Use this provider in reviews" })).not.toBeChecked();
    });

    it("saves an enabled new provider and shows the unsaved cue while editing", async () => {
      renderPanel(null);
      expect(screen.queryByText("Unsaved changes")).toBeNull();
      fireEvent.change(field("Display name"), { target: { value: "Wiki" } });
      fireEvent.change(field("Endpoint URL"), { target: { value: "https://wiki.example.com/mcp" } });
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2]).toMatchObject({ enabled: true });
    });

    it("tests unsaved values, keeps the button label, and says they are not saved", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel(null);
      fireEvent.change(field("Endpoint URL"), { target: { value: "https://wiki.example.com/mcp" } });
      const button = screen.getByRole("button", { name: "Test connection" });
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(await screen.findByText("Tested the values on screen. Not saved yet.")).toBeInTheDocument();
      expect(testConnection.mock.calls[0][0]).toBe("https://wiki.example.com/mcp");
      expect(setConfig).not.toHaveBeenCalled();
    });

    it("keeps a successful test visible although the pin is pre-filled", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: "cd".repeat(32) });
      renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Connected/)).toBeInTheDocument();
    });

    it("is a real form: a missing required field blocks the save and is announced on the field", async () => {
      renderPanel(null);
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      expect(await screen.findByText("Display name is required.")).toBeInTheDocument();
      expect(field("Display name")).toHaveAttribute("aria-invalid", "true");
      expect(field("Display name")).toHaveFocus();
      expect(setConfig).not.toHaveBeenCalled();
      fireEvent.change(field("Display name"), { target: { value: "W" } });
      expect(field("Display name")).toHaveAttribute("aria-invalid", "false");
    });

    it("validates the web address on blur", () => {
      renderPanel(null);
      fireEvent.change(field("Endpoint URL"), { target: { value: "not a url" } });
      fireEvent.blur(field("Endpoint URL"));
      expect(screen.getByText(/Enter a full web address/)).toBeInTheDocument();
    });

    it("groups the fields and renders no empty status paragraph", () => {
      renderPanel(null);
      for (const name of ["Connection", "When to use it"]) expect(screen.getByRole("group", { name })).toBeInTheDocument();
      expect(screen.getByText("Optional: gives reviewers context from tickets and docs.")).toBeInTheDocument();
      expect(document.querySelectorAll("[role=status]:empty:not(.pk-test-result)").length).toBe(0);
    });

    it("explains the next step after no_contract and keeps the suggestion secondary", async () => {
      testConnection.mockResolvedValue({
        status: "no_contract",
        message: "No contract",
        discovery: { status: "ok", tools: [{ name: "kb_search", description: null, params: [], params_truncated: false, write_risk: false, score: 9, reasons: [], selectable: true, query_arg: "q", top_k_arg: null }], total_tools: 1, truncated: false, suggestion: { search_tool: "kb_search", query_arg: "q", top_k_arg: null, confidence: "high" } },
      });
      renderPanel();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Choose its search tool below, then save/)).toBeInTheDocument();
      const suggest = screen.getByRole("button", { name: /Use suggestion/ });
      expect(suggest).toHaveAttribute("data-intent", "secondary");
      fireEvent.click(suggest);
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
      expect(screen.getByText("Best match")).toBeInTheDocument();
    });

    it("says how credentials are provisioned when none exist, without backticks", () => {
      renderPanel(null);
      expect(screen.getByText(/REVIEW_WORKER_PRODUCT_KNOWLEDGE_CREDENTIALS/)).toBeInTheDocument();
    });

    it("sets identifier hints on the URL and tool fields", () => {
      renderPanel();
      for (const el of [field("Endpoint URL"), field("Search tool name")]) {
        expect(el).toHaveAttribute("autocapitalize", "none");
        expect(el).toHaveAttribute("autocorrect", "off");
        expect(el).toHaveAttribute("spellcheck", "false");
      }
    });
  });
});
