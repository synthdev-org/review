// Component tests for the org/repo/team configuration screen —
// loading/empty/error/success states, Viewer-role write-form hiding, and
// US-A13's scoped setting form.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ErrorState } from "../components/StateViews";
import type { ConfigTree, ProductKnowledgeCredential, TestConnectionStatus } from "../api/types";
import { OrganizationsScreen, PlatformConfigScreen } from "./Config";
import { organizationRoutes } from "./organizationRoutes";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";
import { SETTING_KEYS } from "../api/types";
import { ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP, PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE } from "./productKnowledgeCopy";

const getConfig = vi.fn();
const setConfig = vi.fn();
const getCredentials = vi.fn();
const testConnection = vi.fn();

vi.mock("../api/endpoints", () => ({
  getConfig: () => getConfig(),
  setConfig: (...args: unknown[]) => setConfig(...args),
  getProductKnowledgeCredentials: () => getCredentials(),
  testProductKnowledgeConnection: (...args: unknown[]) => testConnection(...args),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args) }),
}));

// A promise that never settles (in-flight request stand-in).
function never(): void {
  return undefined;
}

const ORG = "/config/organizations/o1";
const emptyTree: ConfigTree = { platform_settings: {}, orgs: [] };

function renderOrgs(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/config/organizations" element={<OrganizationsScreen />} />
        {organizationRoutes()}
      </Routes>
    </MemoryRouter>
  );
}

describe("PlatformConfigScreen", () => {
  beforeEach(() => {
    getConfig.mockReset();
    setConfig.mockReset();
    getCredentials.mockReset();
    getCredentials.mockResolvedValue([]);
    testConnection.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("shows a loading state while the config tree is being fetched", () => {
    getConfig.mockReturnValue(new Promise(never));
    render(<PlatformConfigScreen />);
    expect(screen.getByText(/loading configuration/i)).toBeInTheDocument();
  });

  it("shows an empty state when no orgs are connected", async () => {
    getConfig.mockResolvedValue(emptyTree);
    renderOrgs("/config/organizations");
    expect(await screen.findByText(/no organizations connected yet/i)).toBeInTheDocument();
    expect(screen.getByText(/Connect a GitHub App in the README/)).toBeInTheDocument();
  });

  it("shows an error state on failure", async () => {
    const { ApiError } = await import("../api/client");
    getConfig.mockRejectedValue(new ApiError(500, "db unreachable"));
    render(<PlatformConfigScreen />);
    expect(await screen.findByText("db unreachable")).toBeInTheDocument();
  });

  it("Admin: can save a setting and sees a distinct success confirmation", async () => {
    getConfig.mockResolvedValue(emptyTree);
    setConfig.mockResolvedValue({
      org_id: null,
      repo_id: null,
      team_id: null,
      key: "memory_suppression_enabled",
      value: { enabled: true },
    });
    render(<PlatformConfigScreen />);

    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    const form = screen.getByRole("form", { name: "Memory suppression" });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("platform", "memory_suppression_enabled", {
        enabled: true,
      })
    );
    expect(await within(form).findByRole("status")).toHaveTextContent("Saved.");
    expect(await screen.findByTestId("notice")).toHaveTextContent(/saved memory_suppression_enabled/i);
  });

  it("Admin: the architecture product-knowledge option is listed, shows its help, and saves {enabled:true}", async () => {
    getConfig.mockResolvedValue(emptyTree);
    setConfig.mockResolvedValue({ org_id: null, repo_id: null, team_id: null, key: "architecture_use_product_knowledge", value: { enabled: true } });
    const { container } = render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });

    const form = screen.getByRole("form", { name: "Product knowledge in architecture review" });
    const help = within(form).getByText(ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP);
    expect(help.textContent).toMatch(/configured/);
    expect(help.textContent).toMatch(/Product knowledge panel/);
    expect(help.textContent).toMatch(/review LLM endpoint/);
    expect(help.textContent).toMatch(/advisory/);
    expect(help.textContent).toMatch(/never evidence/);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("platform", "architecture_use_product_knowledge", { enabled: true })
    );
  });

  it("Admin: a 401 mid-save (expired/revoked session) routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    getConfig.mockResolvedValue(emptyTree);
    setConfig.mockRejectedValue(new ApiError(401, "session expired"));
    render(<PlatformConfigScreen />);

    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    const form = screen.getByRole("form", { name: "Memory suppression" });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
    expect(screen.queryByText(/save failed/i)).not.toBeInTheDocument();
  });

  it("Viewer: sees configuration read-only, no save control", async () => {
    mockIsAdmin = false;
    getConfig.mockResolvedValue(emptyTree);
    render(<PlatformConfigScreen />);

    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/viewers can see configuration but not change it/i).length).toBeGreaterThan(0);
  });

  it("shows h1 Platform settings and a single card without a duplicate heading", async () => {
    getConfig.mockResolvedValue(emptyTree);
    render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(screen.queryByText("Platform-wide")).not.toBeInTheDocument();
    expect(screen.queryByText(/no organizations connected yet/i)).not.toBeInTheDocument();
  });

  it("formats known settings (On/Off badge, severity label) and falls back to raw key + JSON", async () => {
    getConfig.mockResolvedValue({
      platform_settings: {
        memory_suppression_enabled: { enabled: false },
        findings_severity_threshold: { threshold: "medium" },
        mystery_key: { a: 1 },
      },
      platform_effective: {
        memory_suppression_enabled: { value: { enabled: false }, source: "platform default" },
      },
      orgs: [],
    });
    render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    const memory = screen.getByRole("form", { name: "Memory suppression" });
    expect(within(memory).getByRole("checkbox")).not.toBeChecked();
    expect(within(memory).getByText("Off")).toBeInTheDocument();
    expect(within(memory).getByText("Set here")).toBeInTheDocument();
    const severity = screen.getByRole("form", { name: "Severity threshold" });
    expect(within(severity).getByRole("radio", { name: "Medium" })).toBeChecked();
    // Unknown stored keys are not displayed anywhere in the new UI (only the closed registry gets rows).
    expect(screen.queryByText("mystery_key")).not.toBeInTheDocument();
  });

  it("shows On for an enabled memory suppression setting", async () => {
    getConfig.mockResolvedValue({
      platform_settings: { memory_suppression_enabled: { enabled: true } },
      orgs: [],
    });
    render(<PlatformConfigScreen />);
    expect(await screen.findByText("On")).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    getConfig.mockResolvedValue(emptyTree);
    const { container } = render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(await axe(container)).toHaveNoViolations();
  });
});

// --- ProductKnowledgePanel (US-PK8/PK10/PK15) ---

const PK = "product_knowledge_provider";
const savedProvider = {
  enabled: true,
  display_name: "Acme Wiki",
  endpoint_url: "https://wiki.example.com/mcp",
  credential_ref: "wiki-prod",
  allow_public_repos: false,
  issue_key_prefixes: ["HR"],
};
const credentials: ProductKnowledgeCredential[] = [
  { ref: "wiki-prod", allowed_hosts: ["wiki.example.com"] },
  { ref: "other", allowed_hosts: ["other.example.com"] },
];

function platformTree(value: Record<string, unknown> | null = savedProvider): ConfigTree {
  return {
    platform_settings: value ? { [PK]: value } : {},
    platform_effective: value ? { [PK]: { value, source: "platform" } } : {},
    orgs: [],
  };
}

function orgTree(): ConfigTree {
  return {
    platform_settings: { [PK]: savedProvider },
    platform_effective: { [PK]: { value: savedProvider, source: "platform" } },
    orgs: [
      {
        id: "o1",
        name: "payments",
        scope: "org:o1",
        settings: {},
        using_platform_defaults: true,
        effective: { [PK]: { value: savedProvider, source: "platform" } },
        repos: [
          {
            id: "r1",
            name: "ledger",
            scope: "repo:o1:r1",
            settings: {},
            using_platform_defaults: true,
            effective: {
              [PK]: { value: { ...savedProvider, display_name: "Org Wiki" }, source: "org:o1" },
            },
          },
        ],
        teams: [
          { id: "t1", name: "core", scope: "team:o1:t1", settings: {}, using_platform_defaults: true },
        ],
      },
    ],
  };
}

// With `path` the panel renders on that organization sub-page; otherwise on the platform page.
async function renderPanel(tree: ConfigTree = platformTree(), path?: string): Promise<HTMLElement> {
  getConfig.mockResolvedValue(tree);
  getCredentials.mockResolvedValue(credentials);
  const view = path ? renderOrgs(path) : render(<PlatformConfigScreen />);
  await screen.findByRole("heading", { level: 1, name: path ? "payments" : "Platform settings" });
  await screen.findAllByRole("option", { name: /wiki-prod/ });
  return view.container;
}

const endpointField = (): HTMLInputElement => screen.getByLabelText("Endpoint URL");
const testButton = (): HTMLElement => screen.getByRole("button", { name: /test connection|save changes to test/i });

describe("ErrorState title", () => {
  it("keeps the default copy without a title and uses a given one", () => {
    const { rerender } = render(<ErrorState message="boom" />);
    expect(screen.getByText(/couldn.t load this screen/i)).toBeInTheDocument();
    rerender(<ErrorState message="boom" title="Could not load credentials" />);
    expect(screen.getByText("Could not load credentials")).toBeInTheDocument();
    expect(screen.queryByText(/couldn.t load this screen/i)).not.toBeInTheDocument();
  });
});

describe("ProductKnowledgePanel", () => {
  beforeEach(() => {
    getConfig.mockReset();
    setConfig.mockReset();
    getCredentials.mockReset();
    testConnection.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("shows the shared egress disclosure inline, tied to the endpoint field", async () => {
    await renderPanel();
    const disclosure = screen.getByText(PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE);
    expect(disclosure.tagName).toBe("P");
    expect(endpointField().getAttribute("aria-describedby")).toContain(disclosure.id);
  });

  it("disclosure literal is non-empty and says what is sent, independent of the import", () => {
    expect(PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE.length).toBeGreaterThan(0);
    expect(PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE.startsWith("Sent to this endpoint")).toBe(true);
  });

  it("disclosure pins the safety claim: what is Never sent (code, diff, description)", () => {
    // Asserted against hard-coded words, not derived from the constant, so a
    // copy edit that weakens the promise fails here.
    const [, never] = PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE.split("Never sent");
    expect(never).toBeDefined();
    expect(never).toMatch(/\bcode\b/);
    expect(never).toMatch(/\bdiff\b/);
    expect(never).toMatch(/\bdescription\b/);
  });

  it("the generic setting select and SETTING_KEYS omit product_knowledge_provider", async () => {
    expect(SETTING_KEYS).not.toContain(PK);
    await renderPanel();
    const labels = [
      "Memory suppression",
      "Severity threshold",
      "Show nit findings",
      "Product knowledge in architecture review",
    ];
    for (const name of labels) expect(screen.getByRole("form", { name })).toBeInTheDocument();
    expect(screen.queryByLabelText("Setting")).not.toBeInTheDocument();
    expect(screen.queryByText(PK)).not.toBeInTheDocument();
  });

  it("the credential select stays enabled and None selectable while credentials load", async () => {
    getConfig.mockResolvedValue(platformTree(null));
    getCredentials.mockReturnValue(new Promise(never));
    render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(await screen.findByText(/loading credentials/i)).toBeInTheDocument();
    const select = screen.getByLabelText("Credential");
    expect(select).toBeEnabled();
    fireEvent.change(select, { target: { value: "" } });
    expect(select).toHaveValue("");
  });

  it("credentials dropdown shows None and bound hosts", async () => {
    await renderPanel();
    expect(screen.getByRole("option", { name: "None (unauthenticated)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /wiki-prod \(bound to wiki\.example\.com\)/ })).toBeInTheDocument();
  });

  it("a stored credential_ref missing from the operator map is a disabled 'removed' option", async () => {
    getConfig.mockResolvedValue(platformTree({ ...savedProvider, credential_ref: "gone" }));
    getCredentials.mockResolvedValue(credentials);
    render(<PlatformConfigScreen />);
    const option = await screen.findByRole("option", { name: /unknown credential .gone. \(removed by operator\)/i });
    expect(option).toBeDisabled();
    expect(screen.getByLabelText("Credential")).toHaveValue("gone");
  });

  it("a Viewer's credential list (no hosts) shows names only", async () => {
    mockIsAdmin = false;
    getConfig.mockResolvedValue(platformTree());
    getCredentials.mockResolvedValue([{ ref: "wiki-prod", allowed_hosts: null }]);
    render(<PlatformConfigScreen />);
    expect(await screen.findByRole("option", { name: "wiki-prod" })).toBeInTheDocument();
    expect(screen.queryByText(/bound to/)).not.toBeInTheDocument();
  });

  it("a credentials fetch failure renders inline with retry and does not blank the form", async () => {
    const { ApiError } = await import("../api/client");
    getConfig.mockResolvedValue(platformTree());
    getCredentials.mockRejectedValueOnce(new ApiError(500, "creds down"));
    render(<PlatformConfigScreen />);
    expect(await screen.findByText("Couldn\u2019t load credentials")).toBeInTheDocument();
    expect(screen.getByText("creds down")).toBeInTheDocument();
    expect(endpointField()).toHaveValue("https://wiki.example.com/mcp");

    getCredentials.mockResolvedValue(credentials);
    const errorRegion = screen.getByText("creds down").closest<HTMLElement>("[role=alert]");
    expect(errorRegion).not.toBeNull();
    fireEvent.click(within(errorRegion!).getByRole("button", { name: /retry/i }));
    expect(await screen.findByRole("option", { name: /wiki-prod \(bound/ })).toBeInTheDocument();
    expect(getCredentials).toHaveBeenCalledTimes(2);
  });

  it("effective preview names the inheriting source and 'Not configured'", async () => {
    await renderPanel(orgTree(), `${ORG}/product-knowledge`);
    expect(screen.getByTestId("pk-effective-preview")).toHaveTextContent("Using: Acme Wiki (inherited from platform)");
    cleanup();
    await renderPanel(orgTree(), `${ORG}/repositories/r1`);
    expect(screen.getByTestId("pk-effective-preview")).toHaveTextContent("Using: Org Wiki (inherited from org payments)");
  });

  it("shows 'Not configured' with no provider, and no panel at team scope", async () => {
    await renderPanel(platformTree(null));
    expect(screen.getByTestId("pk-effective-preview")).toHaveTextContent(
      "Not configured yet \u2014 reviews use the codebase only until you save a provider."
    );
    cleanup();
    await renderPanel(orgTree(), `${ORG}/repositories/r1`);
    expect(screen.getAllByTestId("pk-effective-preview")).toHaveLength(1);
    cleanup();
    // team scope has none.
    getConfig.mockResolvedValue(orgTree());
    renderOrgs(`${ORG}/teams/t1`);
    await screen.findByRole("heading", { level: 2, name: "core" });
    expect(screen.queryByTestId("pk-effective-preview")).not.toBeInTheDocument();
  });

  it("the team scope card does not offer the architecture product-knowledge setting", async () => {
    getConfig.mockResolvedValue(orgTree());
    getCredentials.mockResolvedValue(credentials);
    renderOrgs(`${ORG}/teams/t1`);
    await screen.findByRole("heading", { level: 2, name: "core" });
    const name = "Product knowledge in architecture review";
    expect(screen.getByRole("form", { name: "Memory suppression" })).toBeInTheDocument();
    expect(screen.queryByRole("form", { name })).not.toBeInTheDocument();
    cleanup();
    await renderPanel(orgTree(), `${ORG}/repositories/r1`);
    expect(screen.getByRole("form", { name })).toBeInTheDocument();
  });

  it("saves the form value and maps a 422 to the field with focus + aria", async () => {
    const { ApiError } = await import("../api/client");
    await renderPanel(platformTree(null));
    const enabled = within(screen.getAllByRole("group", { name: "Product knowledge" })[0]).getByRole("checkbox", { name: "Use this provider in reviews" });
    expect(enabled).toBeChecked(); // saving a new provider expresses intent to use it
    fireEvent.click(enabled);
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Wiki" } });
    fireEvent.change(endpointField(), { target: { value: "https://wiki.example.com/mcp" } });
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "other" } });
    setConfig.mockRejectedValueOnce(new ApiError(422, "credential_host_not_bound"));
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));

    await waitFor(() => expect(setConfig).toHaveBeenCalledWith("platform", PK, {
      enabled: false,
      display_name: "Wiki",
      endpoint_url: "https://wiki.example.com/mcp",
      credential_ref: "other",
      allow_public_repos: false,
      issue_key_prefixes: [],
    }));
    const select = screen.getByLabelText("Credential");
    await waitFor(() => expect(select).toHaveAttribute("aria-invalid", "true"));
    await waitFor(() => expect(select).toHaveFocus());
    const describedBy = select.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy!)).toHaveTextContent("credential_host_not_bound");
  });

  it("blocks save with an empty Display name and shows a clear message", async () => {
    await renderPanel(platformTree(null));
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    expect(await screen.findByText("Display name is required.")).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toHaveAttribute("aria-invalid", "true");
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("maps unauthenticated_host_not_allowed to the endpoint field on save, with friendly copy", async () => {
    const { ApiError } = await import("../api/client");
    await renderPanel(platformTree(null));
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Wiki" } });
    fireEvent.change(endpointField(), { target: { value: "https://wiki.example.com/mcp" } });
    setConfig.mockRejectedValueOnce(new ApiError(422, "unauthenticated_host_not_allowed"));
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(endpointField()).toHaveAttribute("aria-invalid", "true"));
    await waitFor(() => expect(endpointField()).toHaveFocus());
    const describedBy = endpointField().getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    const errorEl = document.getElementById(describedBy!.split(" ").pop()!);
    expect(errorEl).toHaveTextContent(/isn't allowed without a credential/i);
    expect(errorEl).not.toHaveTextContent("unauthenticated_host_not_allowed");
    expect(screen.getByLabelText("Credential")).toHaveAttribute("aria-invalid", "false");
  });

  it("maps unauthenticated_host_not_allowed to the endpoint field on test-connection", async () => {
    const { ApiError } = await import("../api/client");
    testConnection.mockRejectedValue(new ApiError(422, "unauthenticated_host_not_allowed"));
    await renderPanel();
    fireEvent.click(testButton());
    await waitFor(() => expect(endpointField()).toHaveAttribute("aria-invalid", "true"));
    await waitFor(() => expect(endpointField()).toHaveFocus());
    expect(endpointField().getAttribute("aria-describedby")).toMatch(/endpoint_url-error/);
    expect(screen.getByText(/isn't allowed without a credential/i)).toBeInTheDocument();
  });

  it("maps registry '<field>: <message>' details to their fields", async () => {
    const { ApiError } = await import("../api/client");
    await renderPanel(platformTree(null));
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Wiki" } });
    fireEvent.change(endpointField(), { target: { value: "https://wiki.example.com/mcp" } });
    setConfig.mockRejectedValueOnce(new ApiError(422, "endpoint_url: Value error, bad; display_name: too short"));
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(endpointField()).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByLabelText("Display name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Display name")).toHaveAttribute("aria-describedby");
    // focus lands on the first invalid field in form order
    await waitFor(() => expect(screen.getByLabelText("Display name")).toHaveFocus());
  });

  it("reports a successful save through the shared notice", async () => {
    await renderPanel(platformTree(null));
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Wiki" } });
    fireEvent.change(endpointField(), { target: { value: "https://wiki.example.com/mcp" } });
    setConfig.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(`Saved ${PK}.`);
  });

  it("test-connection disabled reasons are tied to the button via aria-describedby", async () => {
    await renderPanel(platformTree());
    expect(screen.getByRole("button", { name: "Save provider" })).toHaveAttribute("data-intent", "primary");
    expect(testButton()).not.toHaveAttribute("aria-describedby");
    fireEvent.change(endpointField(), { target: { value: "" } });
    const reason = screen.getByText("Enter an endpoint URL to test it.");
    expect(testButton()).toBeDisabled();
    expect(testButton()).toHaveAttribute("aria-describedby", reason.id);
    cleanup();
    mockIsAdmin = false;
    await renderPanel(platformTree());
    const viewerReason = screen.getAllByText("Viewers can't test the connection.")[0];
    expect(testButton()).toHaveAttribute("aria-describedby", viewerReason.id);
    mockIsAdmin = true;
  });

  it("test-connection stays available while the form is dirty and says the test was not saved", async () => {
    testConnection.mockResolvedValue({ status: "ok", message: "Connected: fine." });
    await renderPanel();
    fireEvent.change(endpointField(), { target: { value: "https://other.example.com/mcp" } });
    expect(testButton()).toBeEnabled();
    fireEvent.click(testButton());
    expect(await screen.findByText("Tested the values on screen. Not saved yet.")).toBeInTheDocument();
    expect(testConnection).toHaveBeenCalledWith(
      "https://other.example.com/mcp", "wiki-prod", expect.any(AbortSignal), undefined, { discoverTools: true }
    );
  });

  it("test-connection walks idle -> pending -> result and back to idle when the form goes dirty", async () => {
    let resolve: (value: unknown) => void = never;
    testConnection.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      })
    );
    await renderPanel();
    const statusRegion = screen.getAllByRole("status").find((n) => n.className.includes("pk-test-result"))!;
    expect(statusRegion).toHaveTextContent("");

    fireEvent.click(testButton());
    expect(statusRegion).toHaveTextContent(/testing connection/i);
    expect(screen.getByRole("button", { name: /testing/i })).toBeDisabled();
    expect(testConnection).toHaveBeenCalledWith(
      "https://wiki.example.com/mcp", "wiki-prod", expect.any(AbortSignal), undefined, { discoverTools: true }
    );

    resolve({ status: "ok", message: "Connected: fine.", negotiated_version: "1", latency_ms: 12 });
    await waitFor(() => expect(statusRegion).toHaveTextContent("Connected: fine."));
    expect(statusRegion).toHaveTextContent("ok");

    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Changed" } });
    await waitFor(() => expect(statusRegion).toHaveTextContent(""));
  });

  it("aborts the in-flight probe when the form goes dirty", async () => {
    let signal: AbortSignal | undefined;
    testConnection.mockImplementation((...args: [string, string | null, AbortSignal]) => {
      signal = args[2];
      return new Promise(never);
    });
    await renderPanel();
    fireEvent.click(testButton());
    fireEvent.change(endpointField(), { target: { value: "https://x.example.com/mcp" } });
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it("test-connection 422 moves focus to the first invalid field", async () => {
    const { ApiError } = await import("../api/client");
    testConnection.mockRejectedValue(
      new ApiError(422, "issue_key_prefixes: bad; endpoint_url: Value error, bad")
    );
    await renderPanel();
    fireEvent.click(testButton());
    await waitFor(() => expect(endpointField()).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByLabelText(/issue key prefixes/i)).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(endpointField()).toHaveFocus());
  });

  it("clears the test result and aborts the probe when the scope changes under the panel", async () => {
    let signal: AbortSignal | undefined;
    testConnection.mockImplementation((...args: [string, string | null, AbortSignal]) => {
      signal = args[2];
      return Promise.resolve({ status: "ok", message: "Connected: fine." });
    });
    const support = { credentials: { status: "success" as const, data: credentials }, onRetryCredentials: never, scopeNames: {} };
    const node = (scope: string) => ({ id: "x", name: "x", scope, settings: { [PK]: savedProvider }, using_platform_defaults: false });
    const { rerender } = render(<ProductKnowledgePanel node={node("org:o1")} support={support} onSaved={never} />);
    fireEvent.click(testButton());
    expect(await screen.findByText("Connected: fine.")).toBeInTheDocument();
    rerender(<ProductKnowledgePanel node={node("org:o2")} support={support} onSaved={never} />);
    await waitFor(() => expect(screen.queryByText("Connected: fine.")).not.toBeInTheDocument());
    expect(signal?.aborted).toBe(true);
  });

  it("aborts the in-flight probe when the panel unmounts", async () => {
    let signal: AbortSignal | undefined;
    testConnection.mockImplementation((...args: [string, string | null, AbortSignal]) => {
      signal = args[2];
      return new Promise(never);
    });
    await renderPanel();
    fireEvent.click(testButton());
    expect(signal?.aborted).toBe(false);
    cleanup();
    expect(signal?.aborted).toBe(true);
  });

  it.each<[TestConnectionStatus, string]>([
    ["blocked_by_policy", "Blocked by policy message"],
    ["unreachable", "Unreachable message"],
    ["malformed", "Malformed message"],
    ["auth_failed", "Auth failed message"],
    ["unsupported_version", "Unsupported message"],
    ["timeout", "Timeout message"],
  ])("renders the server message for failing status %s as an alert", async (status, message) => {
    testConnection.mockResolvedValue({ status, message });
    await renderPanel();
    fireEvent.click(testButton());
    const shown = await screen.findByText(message);
    expect(shown.closest("[role=alert]")).not.toBeNull();
    expect(shown.closest("[role=alert]")).toHaveTextContent(status.replace(/_/g, " "));
  });

  it("shows no_contract as a plain status (a normal result for a plain MCP server), not an alert", async () => {
    testConnection.mockResolvedValue({ status: "no_contract", message: "No contract message" });
    await renderPanel();
    fireEvent.click(testButton());
    const shown = await screen.findByText(/No contract message/);
    expect(shown.closest("[role=alert]")).toBeNull();
    expect(shown.closest("[role=status]")).toHaveTextContent("no contract");
  });

  it("renders deprecated_version as a success in the status region, not an alert", async () => {
    testConnection.mockResolvedValue({
      status: "deprecated_version",
      message: "Connected on a deprecated contract version.",
      negotiated_version: "1",
      latency_ms: 7,
    });
    await renderPanel();
    fireEvent.click(testButton());
    const text = await screen.findByText(/deprecated contract version/i);
    expect(text.closest("[role=status]")).not.toBeNull();
    expect(text.closest("[role=alert]")).toBeNull();
    expect(text.closest("[role=status]")).toHaveTextContent("deprecated version");
  });

  it("renders a non-422/429 failure of the test request as a generic alert", async () => {
    const { ApiError } = await import("../api/client");
    testConnection.mockRejectedValue(new ApiError(500, "internal_error"));
    await renderPanel();
    fireEvent.click(testButton());
    const shown = await screen.findByText("internal_error");
    expect(shown.closest("[role=alert]")).not.toBeNull();
    expect(screen.queryByText(/too many connection tests/i)).not.toBeInTheDocument();
    expect(testButton()).toBeEnabled();
  });

  it("renders the 'disabled' status in the status region", async () => {
    testConnection.mockResolvedValue({ status: "disabled", message: "Kill switch is off." });
    await renderPanel();
    fireEvent.click(testButton());
    const text = await screen.findByText(/kill switch is off/i);
    expect(text.closest("[role=status]")).not.toBeNull();
  });

  it("renders a 429 as its own rate-limited state, distinct from probe statuses", async () => {
    const { ApiError } = await import("../api/client");
    testConnection.mockRejectedValue(new ApiError(429, "rate_limited"));
    await renderPanel();
    fireEvent.click(testButton());
    const shown = await screen.findByText(/too many connection tests/i);
    expect(shown.closest("[role=alert]")).not.toBeNull();
  });

  it("renders a display name containing markup as text", async () => {
    const markupName = "<" + "script>alert(1)<" + "/script>";
    const hostile = { ...savedProvider, display_name: markupName };
    getConfig.mockResolvedValue(platformTree(hostile));
    getCredentials.mockResolvedValue(credentials);
    const { container } = render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByTestId("pk-effective-preview")).toHaveTextContent(markupName);
    expect(screen.getByLabelText("Display name")).toHaveValue(markupName);
  });

  it("Viewer: controls are disabled but values and preview still render", async () => {
    mockIsAdmin = false;
    await renderPanel();
    expect(endpointField()).toHaveAttribute("readonly");
    expect(endpointField()).toHaveValue("https://wiki.example.com/mcp");
    expect(screen.getByRole("button", { name: "Save provider" })).toBeDisabled();
    expect(testButton()).toBeDisabled();
    expect(screen.getByTestId("pk-effective-preview")).toHaveTextContent("Using: Acme Wiki");
  });

  it("has no detectable accessibility violations with a populated panel", async () => {
    const container = await renderPanel(orgTree(), `${ORG}/repositories/r1`);
    expect(await axe(container)).toHaveNoViolations();
  });
});
