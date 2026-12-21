// Component tests for the Dashboard screen — loading/error/empty/success
// states for its stats section.
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { axe } from "vitest-axe";

import type { AdminStatsView } from "../api/types";
import { DashboardScreen } from "./Dashboard";

const getStats = vi.fn();
const render = (ui: React.ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
const populated: AdminStatsView = {
  queue_depth: { depth: 1234, window: "current" },
  llm_token_usage: {
    entries: [{ stage: "review_generation", model: "gpt-x", token_type: "output", tokens: 12345 }],
    window: "1h",
  },
  verification_funnel: { judged: 8, rejected: 2, unmatched: 1, window: "1h" },
  findings_by_severity: {
    entries: [
      { severity: "low", source: "llm", count: 3 },
      { severity: "critical", source: "static", count: 1 },
    ],
    window: "1h",
  },
};

vi.mock("../api/endpoints", () => ({
  getStats: () => getStats(),
}));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ handleSessionExpired: vi.fn() }),
}));

const emptyStats: AdminStatsView = {
  queue_depth: { depth: 0, window: "now" },
  llm_token_usage: { entries: [], window: "24h" },
  verification_funnel: { judged: 0, rejected: 0, unmatched: 0, window: "24h" },
  findings_by_severity: { entries: [], window: "24h" },
};

describe("DashboardScreen", () => {
  beforeEach(() => {
    getStats.mockReset();
  });

  it("shows a loading state while the request is in flight", () => {
    getStats.mockReturnValue(new Promise(() => {}));
    render(<DashboardScreen />);

    expect(screen.getByText(/loading pipeline stats/i)).toBeInTheDocument();
  });

  it("shows one first-run card with a link when everything is empty", async () => {
    getStats.mockResolvedValue(emptyStats);
    render(<DashboardScreen />);

    expect(await screen.findByTestId("first-run")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect a repository/i })).toHaveAttribute("href", "/config/organizations");
  });

  it("explains empty sections with a description and a link when only some data is missing", async () => {
    getStats.mockResolvedValue({ ...populated, llm_token_usage: { entries: [], window: "1h" } });
    render(<DashboardScreen />);

    expect(await screen.findByText(/no llm token usage recorded yet/i)).toBeInTheDocument();
    expect(screen.getByText(/appears after the first review runs/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect a repository/i })).toBeInTheDocument();
  });

  it("shows a specific error with a next step", async () => {
    const { ApiError } = await import("../api/client");
    getStats.mockRejectedValue(new ApiError(502, "prometheus unreachable"));
    render(<DashboardScreen />);

    expect(await screen.findByText(/prometheus unreachable/i)).toBeInTheDocument();
    expect(screen.getByText("Pipeline stats unavailable")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /platform settings/i })).toHaveAttribute("href", "/config/platform");
  });

  it("shows windows, definitions, rejection percentage, sorted severities and grouped numbers", async () => {
    getStats.mockResolvedValue(populated);
    render(<DashboardScreen />);

    expect(await screen.findByRole("heading", { name: /queue depth \(right now\)/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /verification funnel \(last 1h\)/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /findings by severity \(last 1h\)/i })).toBeInTheDocument();
    expect(screen.getByText(/25% of judged/)).toBeInTheDocument();
    expect(screen.getByText(/no verdict, rejected to be safe/i)).toBeInTheDocument();
    expect(screen.getByText((1234).toLocaleString())).toBeInTheDocument();
    expect(screen.getByText((12345).toLocaleString())).toBeInTheDocument();
    const rows = screen.getAllByRole("row").map((r) => r.textContent);
    expect(rows.findIndex((t) => t?.startsWith("critical"))).toBeLessThan(rows.findIndex((t) => t?.startsWith("low")));
  });

  it("refreshes in place, keeping the numbers on screen, and shows when it last updated", async () => {
    getStats.mockResolvedValueOnce(populated).mockReturnValueOnce(new Promise(() => {}));
    render(<DashboardScreen />);
    await screen.findByText(/last updated/i);

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(await screen.findByRole("button", { name: /refreshing/i })).toBeDisabled();
    expect(screen.getByText("gpt-x")).toBeInTheDocument();
  });

  it("moves focus to the section heading when Retry is used", async () => {
    const { ApiError } = await import("../api/client");
    getStats.mockRejectedValueOnce(new ApiError(502, "down")).mockReturnValueOnce(new Promise(() => {}));
    render(<DashboardScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    expect(screen.getByRole("heading", { name: "Pipeline stats" })).toHaveFocus();
  });

  it("renders populated data on success", async () => {
    getStats.mockResolvedValue({
      ...emptyStats,
      queue_depth: { depth: 7, window: "now" },
      llm_token_usage: {
        entries: [{ stage: "review_generation", model: "gpt-x", token_type: "output", tokens: 123 }],
        window: "24h",
      },
    });
    render(<DashboardScreen />);

    expect(await screen.findByText("7")).toBeInTheDocument();
    expect(screen.getByText("gpt-x")).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    getStats.mockResolvedValue(populated);
    const { container } = render(<DashboardScreen />);
    await screen.findByText(/last updated/i);
    expect(await axe(container)).toHaveNoViolations();
  });
});
