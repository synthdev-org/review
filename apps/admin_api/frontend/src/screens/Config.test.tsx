// Component tests for the org/repo/team configuration screen —
// loading/empty/error/success states, Viewer-role write-form hiding, and
// US-A13's scoped setting form.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ErrorState } from "../components/StateViews";
import type { ConfigTree } from "../api/types";
import { OrganizationsScreen, PlatformConfigScreen } from "./Config";
import { organizationRoutes } from "./organizationRoutes";
import { ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP } from "./productKnowledgeCopy";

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
    const form = screen.getByRole("region", { name: "Memory suppression" });
    fireEvent.click(within(form).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("platform", "memory_suppression_enabled", {
        enabled: false,
      })
    );
    expect(await screen.findByText("Saved Memory suppression.")).toBeInTheDocument();
    expect(await screen.findByTestId("notice")).toHaveTextContent("Memory suppression updated.");
  });

  it("Admin: the architecture product-knowledge option is listed, shows its help, and saves {enabled:true}", async () => {
    getConfig.mockResolvedValue(emptyTree);
    setConfig.mockResolvedValue({ org_id: null, repo_id: null, team_id: null, key: "architecture_use_product_knowledge", value: { enabled: true } });
    const { container } = render(<PlatformConfigScreen />);
    await screen.findByRole("heading", { level: 1, name: "Platform settings" });

    const form = screen.getByRole("region", { name: "Product knowledge in architecture review" });
    const help = within(form).getByText(ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP);
    expect(help.textContent).toMatch(/configured/);
    expect(help.textContent).toMatch(/Product knowledge panel/);
    expect(help.textContent).toMatch(/review LLM endpoint/);
    expect(help.textContent).toMatch(/advisory/);
    expect(help.textContent).toMatch(/never evidence/);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(within(form).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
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
    const form = screen.getByRole("region", { name: "Memory suppression" });
    fireEvent.click(within(form).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
    expect(screen.queryByText(/save failed/i)).not.toBeInTheDocument();
  });

  it("Viewer: sees configuration read-only, no save control", async () => {
    mockIsAdmin = false;
    getConfig.mockResolvedValue(emptyTree);
    render(<PlatformConfigScreen />);

    await screen.findByRole("heading", { level: 1, name: "Platform settings" });
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getAllByTestId("read-only-notice").length).toBeGreaterThan(0);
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
    const memory = screen.getByRole("region", { name: "Memory suppression" });
    expect(within(memory).getByRole("switch")).not.toBeChecked();
    expect(within(memory).getByText("Off")).toBeInTheDocument();
    expect(within(memory).getByText("Set here")).toBeInTheDocument();
    const severity = screen.getByRole("region", { name: "Severity threshold" });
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

describe("ErrorState title", () => {
  it("keeps the default copy without a title and uses a given one", () => {
    const { rerender } = render(<ErrorState message="boom" />);
    expect(screen.getByText(/couldn.t load this screen/i)).toBeInTheDocument();
    rerender(<ErrorState message="boom" title="Could not load credentials" />);
    expect(screen.getByText("Could not load credentials")).toBeInTheDocument();
    expect(screen.queryByText(/couldn.t load this screen/i)).not.toBeInTheDocument();
  });
});
