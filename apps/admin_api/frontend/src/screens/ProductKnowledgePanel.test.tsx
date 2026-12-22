// Component tests for the product knowledge panel: overview, steps, mapping, write risk, pinning and tool discovery.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { ProductKnowledgeCredential, ScopeSettings } from "../api/types";
import type { AsyncState } from "../hooks/useAsyncData";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

const setConfig = vi.fn();
const testConnection = vi.fn();
const deleteConfig = vi.fn();

vi.mock("../api/endpoints", () => ({
  setConfig: (...args: unknown[]) => setConfig(...args),
  deleteConfig: (...args: unknown[]) => deleteConfig(...args),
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

function renderPanel(
  value: Record<string, unknown> | null = base,
  { edit = true, credentials = { status: "success", data: [] } as AsyncState<ProductKnowledgeCredential[]> } = {}
): ReturnType<typeof render> {
  const view = render(
    <ProductKnowledgePanel
      node={node(value)}
      support={{
        credentials,
        onRetryCredentials: () => undefined,
        scopeNames: {},
      }}
      onSaved={() => undefined}
    />
  );
  if (edit) fireEvent.click(screen.getByRole("button", { name: /^(Edit|Set up provider)$/ }));
  return view;
}

const step = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^\\d\\. ${name}$`) }));
};
const saveButton = (): HTMLElement => {
  step("Review and save");
  return screen.getByRole("button", { name: "Save provider" });
};

const field = (label: RegExp | string): HTMLInputElement => screen.getByLabelText(label);
const SEARCH = /^Search tool name$/;
const QUERY = /^Search text argument/;
const COUNT = /^Result count argument/;


const mapped = { search_tool: "kb_search", query_arg: "q", top_k_arg: null };
const LIVE = "ab".repeat(32);
const OLD = "cd".repeat(32);
const ACK = /I accept that this tool may change data/;

describe("ProductKnowledgePanel", () => {
  beforeEach(() => {
    setConfig.mockReset();
    setConfig.mockResolvedValue(undefined);
    deleteConfig.mockReset();
    deleteConfig.mockResolvedValue(undefined);
    testConnection.mockReset();
  });
  afterEach(cleanup);

  describe("overview", () => {
    it("shows the saved values read-only with Edit and Remove override", () => {
      renderPanel(base, { edit: false });
      expect(screen.getByText("Acme RAG")).toBeInTheDocument();
      expect(screen.getByText("https://rag.example.com/mcp")).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Display name/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Remove override" })).toBeInTheDocument();
    });

    it("offers set-up when nothing is saved and no remove action", () => {
      renderPanel(null, { edit: false });
      expect(screen.getByText("Not configured")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Set up provider" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Remove override" })).not.toBeInTheDocument();
    });

    it("removes the override only after confirming", async () => {
      renderPanel(base, { edit: false });
      fireEvent.click(screen.getByRole("button", { name: "Remove override" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(deleteConfig).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Remove override" }));
      const dialog = screen.getByRole("dialog", { hidden: true });
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove override", hidden: true }));
      await waitFor(() => expect(deleteConfig).toHaveBeenCalledWith("platform", PK));
      expect(await screen.findByText("Override removed.")).toBeInTheDocument();
    });

    it("has no accessibility violations", async () => {
      const view = renderPanel(base, { edit: false });
      expect(await axe(view.container)).toHaveNoViolations();
    });
  });

  describe("steps", () => {
    it("starts on Connect and test and moves with Next, Back and the step buttons", () => {
      renderPanel(null);
      expect(screen.getByRole("button", { name: /^1\./ })).toHaveAttribute("aria-current", "step");
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByRole("heading", { name: "Search tool" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(field(/^Display name/)).toBeInTheDocument();
    });

    it("puts the enable switch at the top of Scope and rules, on for a new provider", () => {
      renderPanel(null);
      step("Scope and rules");
      expect(screen.getByRole("checkbox", { name: /Use this provider in reviews/ })).toBeChecked();
      cleanup();
      renderPanel({ ...base, enabled: false });
      step("Scope and rules");
      expect(screen.getByRole("checkbox", { name: /Use this provider in reviews/ })).not.toBeChecked();
    });

    it("saves a new provider enabled and shows the unsaved cue while editing", async () => {
      renderPanel(null);
      expect(screen.queryByText("Unsaved changes")).toBeNull();
      fireEvent.change(field(/^Display name/), { target: { value: "Wiki" } });
      fireEvent.change(field(/^Endpoint URL/), { target: { value: "https://wiki.example.com/mcp" } });
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2]).toMatchObject({ enabled: true });
      expect(setConfig.mock.calls[0][2]).not.toHaveProperty("tool_mapping");
      expect(await screen.findByText("Product knowledge provider saved.")).toBeInTheDocument();
    });

    it("asks before discarding edits on Cancel", () => {
      renderPanel(base);
      fireEvent.change(field(/^Display name/), { target: { value: "Other" } });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Discard changes", hidden: true }));
      expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(field(/^Display name/).value).toBe("Acme RAG");
    });
  });

  describe("field errors", () => {
    it("blocks a save without a display name, jumps to the field and focuses it", async () => {
      renderPanel(null);
      fireEvent.click(saveButton());
      expect(await screen.findByText("Display name is required.")).toBeInTheDocument();
      expect(field(/^Display name/)).toHaveAttribute("aria-invalid", "true");
      expect(field(/^Display name/)).toHaveFocus();
      expect(setConfig).not.toHaveBeenCalled();
      fireEvent.change(field(/^Display name/), { target: { value: "W" } });
      expect(field(/^Display name/)).not.toHaveAttribute("aria-invalid");
    });

    it("validates the web address on blur and on save", async () => {
      renderPanel(base);
      fireEvent.change(field(/^Endpoint URL/), { target: { value: "not a url" } });
      fireEvent.blur(field(/^Endpoint URL/));
      expect(screen.getByText(/Enter a full web address/)).toBeInTheDocument();
      fireEvent.click(saveButton());
      expect((await screen.findAllByText(/Enter a full web address/)).length).toBeGreaterThan(0);
      expect(setConfig).not.toHaveBeenCalled();
    });

    it("links the egress disclosure and sets identifier hints on the URL field", () => {
      renderPanel(null);
      const url = field(/^Endpoint URL/);
      expect(document.getElementById(url.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/Never sent: code/);
      expect(url).toHaveAttribute("autocapitalize", "none");
      expect(url).toHaveAttribute("spellcheck", "false");
    });

    it("shows the server's 422 on the search tool field and returns to its step", async () => {
      setConfig.mockRejectedValue(new ApiError(422, "tool_mapping.search_tool: String should match pattern"));
      renderPanel();
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "bad name" } });
      fireEvent.click(saveButton());
      expect(await screen.findByText(/should match pattern/)).toBeInTheDocument();
      expect(screen.getByText(/Not saved\. Fix the marked field/)).toBeInTheDocument();
      expect(field(SEARCH)).toHaveAttribute("aria-invalid", "true");
    });

    it("shows a credential error on the credential field", async () => {
      setConfig.mockRejectedValue(new ApiError(422, "credential_host_not_bound"));
      renderPanel();
      fireEvent.click(saveButton());
      expect(await screen.findByText("credential_host_not_bound")).toBeInTheDocument();
      expect(field(/^Credential/)).toHaveAttribute("aria-invalid", "true");
    });
  });

  describe("credentials", () => {
    it("disables the select while loading and when the list failed, with a retry", () => {
      renderPanel(null, { credentials: { status: "loading" } });
      expect(field(/^Credential/)).toBeDisabled();
      cleanup();
      renderPanel(null, { credentials: { status: "error", message: "boom" } as AsyncState<ProductKnowledgeCredential[]> });
      expect(field(/^Credential/)).toBeDisabled();
      expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
    });

    it("says how credentials are provisioned when none exist", () => {
      renderPanel(null);
      expect(screen.getByText(/REVIEW_WORKER_PRODUCT_KNOWLEDGE_CREDENTIALS/)).toBeInTheDocument();
      expect(field(/^Credential/)).toBeEnabled();
    });
  });

  describe("test connection", () => {
    it("tests unsaved values and says they are not saved", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel(null);
      fireEvent.change(field(/^Endpoint URL/), { target: { value: "https://wiki.example.com/mcp" } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText("Tested the values on screen. Not saved yet.")).toBeInTheDocument();
      expect(testConnection.mock.calls[0][0]).toBe("https://wiki.example.com/mcp");
      expect(setConfig).not.toHaveBeenCalled();
    });

    it("disables the test button until there is an endpoint and says why", () => {
      renderPanel(null);
      expect(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
      expect(screen.getByText("Enter an endpoint URL to test it.")).toBeInTheDocument();
    });

    it("keeps the result after an unrelated edit and marks it stale after a connection edit", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel(base);
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Connected/)).toBeInTheDocument();
      fireEvent.change(field(/^Display name/), { target: { value: "Renamed" } });
      expect(screen.getByText(/Connected/)).toBeInTheDocument();
      expect(screen.queryByText(/changed after this test/)).not.toBeInTheDocument();
      fireEvent.change(field(/^Endpoint URL/), { target: { value: "https://other.example.com/mcp" } });
      expect(screen.getByText(/changed after this test/)).toBeInTheDocument();
    });

    it("keeps the result after saving and shows it on the overview", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel(base);
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await screen.findByText(/Connected/);
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(await screen.findByText("Tested")).toBeInTheDocument();
    });

    it("warns on the review step when the connection was never tested, and still allows saving", async () => {
      renderPanel(base);
      step("Review and save");
      expect(screen.getByTestId("pk-not-tested")).toHaveTextContent(/Not tested/);
      fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
    });

    it("reports a failed test as an error and rate limiting as an alert", async () => {
      testConnection.mockResolvedValue({ status: "unreachable", message: "Cannot connect" });
      renderPanel(base);
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Cannot connect");
      testConnection.mockRejectedValue(new ApiError(429, "slow down"));
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Too many connection tests/)).toBeInTheDocument();
    });

    it("does not name a review contract version after a successful mapped test", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", negotiated_version: "1", latency_ms: 73 });
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      const text = await screen.findByText(/Connected/);
      expect(text.closest("[role=status]")).toHaveTextContent("(73 ms)");
      expect(text.closest("[role=status]")).not.toHaveTextContent(/contract v1/);
    });

    it("tests a saved mapped provider with its mapping", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
      expect(testConnection.mock.calls[0][0]).toBe("https://rag.example.com/mcp");
      expect(testConnection.mock.calls[0][3]).toEqual(mapped);
    });
  });

  describe("tool mapping", () => {
    it("hides the argument fields until a search tool is named", () => {
      renderPanel(null);
      step("Search tool");
      expect(screen.queryByLabelText(QUERY)).not.toBeInTheDocument();
      fireEvent.change(field(SEARCH), { target: { value: "kb_search" } });
      expect(field(QUERY).value).toBe("query");
      expect(field(COUNT).value).toBe("top_k");
    });

    it("saves the mapping with null for an empty count name", async () => {
      renderPanel();
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "kb_search" } });
      fireEvent.change(field(QUERY), { target: { value: "q" } });
      fireEvent.change(field(COUNT), { target: { value: "" } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2]).toMatchObject({
        tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: null },
      });
    });

    it("prefills from a saved mapping and clearing the tool drops it", async () => {
      renderPanel({ ...base, tool_mapping: { search_tool: "kb_search", query_arg: "q", top_k_arg: "limit" } });
      step("Search tool");
      expect(field(SEARCH).value).toBe("kb_search");
      expect(field(QUERY).value).toBe("q");
      expect(field(COUNT).value).toBe("limit");
      fireEvent.change(field(SEARCH), { target: { value: "" } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2]).not.toHaveProperty("tool_mapping");
    });

    it("ties the fields to their help and says saving checks the name only", () => {
      renderPanel({ ...base, tool_mapping: { ...mapped, top_k_arg: "limit" } });
      step("Search tool");
      for (const label of [SEARCH, QUERY, COUNT]) {
        const ids = (field(label).getAttribute("aria-describedby") ?? "").split(" ");
        expect(ids.length).toBeGreaterThan(0);
        for (const i of ids) expect(document.getElementById(i)).not.toBeNull();
      }
      expect(screen.getByText(/Saving checks the tool name only/)).toBeInTheDocument();
    });

    it("has no accessibility violations on the tool step", async () => {
      const view = renderPanel({ ...base, tool_mapping: { ...mapped, top_k_arg: "limit", pinned_definition_sha256: OLD } });
      step("Search tool");
      expect(await axe(view.container)).toHaveNoViolations();
    });
  });

  describe("write risk", () => {
    const REFUSED = new ApiError(422, "mapped_tool_looks_like_write");

    it("offers no acknowledge checkbox for an unflagged tool", () => {
      renderPanel({ ...base, tool_mapping: mapped });
      step("Search tool");
      expect(screen.queryByLabelText(ACK)).not.toBeInTheDocument();
    });

    it("shows the refusal, groups the checkbox in a callout, and saves the acknowledgement", async () => {
      setConfig.mockRejectedValueOnce(REFUSED);
      renderPanel();
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "delete_docs" } });
      fireEvent.click(saveButton());
      expect(await screen.findByText(/Refused: this tool's name, description or server hints/)).toBeInTheDocument();
      expect(field(SEARCH)).toHaveAttribute("aria-invalid", "true");
      const callout = screen.getByRole("group", { name: "Write risk" });
      expect(callout).toContainElement(field(ACK));
      expect(callout).toHaveTextContent(/recorded in the audit log with your name/);
      fireEvent.click(field(ACK));
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalledTimes(2));
      expect(setConfig.mock.calls[1][2]).toMatchObject({
        tool_mapping: { search_tool: "delete_docs", acknowledged_write_risk_tool: "delete_docs" },
      });
    });

    it("blocks the save on the client after a refusal until the risk is accepted", async () => {
      setConfig.mockRejectedValueOnce(REFUSED);
      renderPanel();
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "delete_docs" } });
      fireEvent.click(saveButton());
      await screen.findByText(/Refused:/);
      fireEvent.click(saveButton());
      expect(await screen.findByText(/Tick the box to accept/)).toBeInTheDocument();
      expect(setConfig).toHaveBeenCalledTimes(1);
    });

    it("shows the same refusal when Test connection is refused", async () => {
      testConnection.mockRejectedValue(REFUSED);
      renderPanel({ ...base, tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Refused: this tool's name/)).toBeInTheDocument();
      expect(field(ACK)).not.toBeChecked();
    });

    it("round-trips a saved acknowledgement, sends it with Test connection and drops it for another tool", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected" });
      const acked = { search_tool: "delete_docs", query_arg: "q", top_k_arg: null, acknowledged_write_risk_tool: "delete_docs" };
      renderPanel({ ...base, tool_mapping: acked });
      step("Search tool");
      expect(field(ACK)).toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
      expect(testConnection.mock.calls[0][3]).toEqual(acked);
      fireEvent.change(field(SEARCH), { target: { value: "kb_search" } });
      expect(screen.queryByLabelText(ACK)).not.toBeInTheDocument();
    });

    it("has no accessibility violations with the callout shown", async () => {
      const view = renderPanel({
        ...base,
        tool_mapping: { search_tool: "delete_docs", query_arg: "q", top_k_arg: null, acknowledged_write_risk_tool: "delete_docs" },
      });
      step("Search tool");
      expect(await axe(view.container)).toHaveNoViolations();
    });
  });

  describe("tool pinning", () => {
    it("pre-fills the pin from a successful test, says saving pins it, and saves it", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: LIVE });
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Saving pins it/)).toBeInTheDocument();
      step("Review and save");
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

    it("leaves a matching pin alone and shows no pin for an unpinned mapping", async () => {
      testConnection.mockResolvedValue({ status: "ok", message: "Connected", mapped_tool_sha256: LIVE });
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: LIVE } });
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(testConnection).toHaveBeenCalled());
      expect(screen.queryByText(/Saving pins it|different from the one you pinned/)).not.toBeInTheDocument();
      cleanup();
      renderPanel({ ...base, tool_mapping: mapped });
      step("Search tool");
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
    });

    it("removes the pin only after confirming, and drops it when a different tool is typed", () => {
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      step("Search tool");
      fireEvent.click(screen.getByRole("button", { name: "Remove pin" }));
      fireEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Cancel", hidden: true }));
      expect(screen.getByRole("button", { name: "Remove pin" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Remove pin" }));
      fireEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Remove pin", hidden: true }));
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
      cleanup();
      renderPanel({ ...base, tool_mapping: { ...mapped, pinned_definition_sha256: OLD } });
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "other_search" } });
      expect(screen.queryByRole("button", { name: "Remove pin" })).not.toBeInTheDocument();
    });

    it("drops the acknowledgement on the wire when the tool changes", async () => {
      renderPanel({ ...base, tool_mapping: { ...mapped, search_tool: "delete_docs", acknowledged_write_risk_tool: "delete_docs" } });
      step("Search tool");
      fireEvent.change(field(SEARCH), { target: { value: "kb_search" } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(setConfig).toHaveBeenCalled());
      expect(setConfig.mock.calls[0][2].tool_mapping).not.toHaveProperty("acknowledged_write_risk_tool");
    });

    it("shows the server's mismatch and missing-pin refusals on the search tool", async () => {
      setConfig.mockRejectedValueOnce(new ApiError(422, "acknowledgement_tool_mismatch"));
      renderPanel({ ...base, tool_mapping: mapped });
      fireEvent.click(saveButton());
      expect(await screen.findByText(/acceptance was given for a different tool/)).toBeInTheDocument();
      setConfig.mockRejectedValueOnce(new ApiError(422, "acknowledgement_requires_pin"));
      fireEvent.click(saveButton());
      expect(await screen.findByText(/needs a pinned definition/)).toBeInTheDocument();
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
      await screen.findByText(/No contract/);
      step("Search tool");
    }

    it("explains the next step after no_contract and offers a shortcut to the tool step", async () => {
      testConnection.mockResolvedValue({ status: "no_contract", message: "No contract", discovery: discovery() });
      renderPanel();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText(/Choose its search tool in the Search tool step/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Go to Search tool" }));
      expect(await screen.findByText("Tools on this server")).toBeInTheDocument();
    });

    it("asks for discovery and lists the tools", async () => {
      await runTest(discovery());
      expect(await screen.findByText("Tools on this server")).toBeInTheDocument();
      expect(testConnection.mock.calls[0][4]).toEqual({ discoverTools: true });
      expect(screen.getByText("3 tools found")).toBeInTheDocument();
      expect(screen.getByText("kb_search")).toBeInTheDocument();
      expect(screen.getByText("Might change data")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Use bad name" })).toBeDisabled();
    });

    it("Use suggestion fills the unsaved fields, announces it next to the list and never saves", async () => {
      await runTest(discovery());
      fireEvent.click(await screen.findByRole("button", { name: "Use suggestion: kb_search" }));
      expect(field(SEARCH).value).toBe("kb_search");
      expect(field(QUERY).value).toBe("q");
      expect(field(COUNT).value).toBe("limit");
      expect(screen.getByText("Search tool set to kb_search. Not saved.")).toBeInTheDocument();
      expect(setConfig).not.toHaveBeenCalled();
      expect(screen.getByText("Tools on this server")).toBeInTheDocument();
      expect(screen.getByText("Best match")).toBeInTheDocument();
    });

    it("choosing a candidate offers param dropdowns and marks it pressed", async () => {
      await runTest(discovery({ suggestion: null }));
      expect(screen.getByText("No single clear search tool. Pick one from the list.")).toBeInTheDocument();
      fireEvent.click(await screen.findByRole("button", { name: "Use kb_search" }));
      expect(field(QUERY).tagName).toBe("SELECT");
      expect(field(QUERY).value).toBe("q");
      expect(screen.getByRole("button", { name: "Use kb_search" })).toHaveAttribute("aria-pressed", "true");
    });

    it("asks in a dialog before choosing a write-risk tool, then groups the warning", async () => {
      await runTest(discovery());
      fireEvent.click(await screen.findByRole("button", { name: "Use delete_doc" }));
      expect(field(SEARCH).value).toBe("");
      fireEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Use anyway", hidden: true }));
      expect(field(SEARCH).value).toBe("delete_doc");
      expect(screen.getByRole("group", { name: "Write risk" })).toHaveTextContent(/only choose a tool that only reads/);
    });

    it("blocks saving a discovered write-risk tool until it is accepted", async () => {
      await runTest(discovery());
      fireEvent.click(await screen.findByRole("button", { name: "Use delete_doc" }));
      fireEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Use anyway", hidden: true }));
      fireEvent.click(saveButton());
      expect(await screen.findByText(/Tick the box to accept/)).toBeInTheDocument();
      expect(setConfig).not.toHaveBeenCalled();
    });

    it("renders hostile provider text as plain text", async () => {
      const evil = '<img src=x onerror="alert(1)"><b>x</b>';
      await runTest(discovery({ tools: [tool({ name: "kb_search", description: evil })], suggestion: null }));
      expect(document.querySelector("img")).toBeNull();
      expect(screen.getByText(evil)).toBeInTheDocument();
    });

    it("shows truncated, empty, failed and contract states", async () => {
      await runTest(discovery({ truncated: true, total_tools: 90 }));
      expect(await screen.findByText(/Only the first 3 of 90 tools are shown/)).toBeInTheDocument();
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

    it("has no a11y violations when the list is shown", async () => {
      await runTest(discovery());
      await screen.findByText("Tools on this server");
      expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations();
    });
  });
});
