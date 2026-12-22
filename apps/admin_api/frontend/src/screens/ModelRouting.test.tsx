// Component tests for the model-routing screen — loading/error/success
// states, Viewer-role write-form hiding, and form validation (empty model
// name disables submit).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import type { ModelRoutingView } from "../api/types";
import { ModelRoutingScreen } from "./ModelRouting";

const getModelRouting = vi.fn();
const setModelRouting = vi.fn();
const getConfig = vi.fn();

vi.mock("../api/endpoints", () => ({
  getModelRouting: (...args: unknown[]) => getModelRouting(...args),
  setModelRouting: (...args: unknown[]) => setModelRouting(...args),
  getConfig: (...args: unknown[]) => getConfig(...args),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args) }),
}));

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

const view: ModelRoutingView = {
  org_id: null,
  stages: [
    { stage: "intent_summary", model_name: "local-model", source: "static_default" },
    { stage: "review_generation", model_name: "local-model", source: "static_default" },
    { stage: "verification", model_name: "local-model", source: "static_default" },
  ],
};

async function openChange(stageName: string, model: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: `Change model for ${stageName}` }));
  fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: model } });
}

describe("ModelRoutingScreen", () => {
  beforeEach(() => {
    getModelRouting.mockReset();
    setModelRouting.mockReset();
    getConfig.mockReset();
    getConfig.mockResolvedValue({ platform_settings: {}, orgs: [{ id: ORG_A, name: "Acme", scope: "org", settings: {}, using_platform_defaults: true, repos: [], teams: [] }, { id: ORG_B, name: "Globex", scope: "org", settings: {}, using_platform_defaults: true, repos: [], teams: [] }] });
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("shows a loading state while routing is being fetched", () => {
    getModelRouting.mockReturnValue(new Promise(() => {}));
    render(<ModelRoutingScreen />);
    expect(screen.getByText(/loading model routing/i)).toBeInTheDocument();
  });

  it("shows an error state on failure", async () => {
    const { ApiError } = await import("../api/client");
    getModelRouting.mockRejectedValue(new ApiError(500, "routing unavailable"));
    render(<ModelRoutingScreen />);
    expect(await screen.findByText("routing unavailable")).toBeInTheDocument();
  });

  it("shows populated stage data on success", async () => {
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    expect(await screen.findByRole("cell", { name: /Write findings/ })).toBeInTheDocument();
    expect(screen.getAllByText("local-model").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("cell", { name: "Default" }).length).toBe(3);
    expect(screen.queryByText("static_default")).not.toBeInTheDocument();
  });

  it("Admin: Change opens a dialog showing the current model, saves, and names the scope", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockResolvedValue({});
    render(<ModelRoutingScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Change model for Summarise the change" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Current model: local-model");
    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "gpt-new" } });
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(setModelRouting).toHaveBeenCalledWith("intent_summary", "gpt-new", null));
    expect(await screen.findByTestId("notice")).toHaveTextContent("Summarise the change now uses gpt-new for Platform-wide.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Admin: a 401 mid-save routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockRejectedValue(new ApiError(401, "session expired"));
    render(<ModelRoutingScreen />);
    await openChange("Summarise the change", "gpt-new");
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("Viewer: sees the table and a read-only notice but no Change buttons", async () => {
    mockIsAdmin = false;
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: /Write findings/ });
    expect(screen.getByTestId("read-only-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /change model/i })).not.toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    getModelRouting.mockResolvedValue(view);
    const { container } = render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: /Write findings/ });
    expect(await axe(container)).toHaveNoViolations();
  });

  it("the scope select drives the table and the saved scope", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockResolvedValue({});
    render(<ModelRoutingScreen />);
    const select = await screen.findByRole("combobox", { name: /settings for/i });
    await screen.findByRole("option", { name: "Globex" });
    fireEvent.change(select, { target: { value: ORG_B } });
    await waitFor(() => expect(getModelRouting).toHaveBeenLastCalledWith(ORG_B));
    await openChange("Check findings", "big-model");
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(setModelRouting).toHaveBeenCalledWith("verification", "big-model", ORG_B));
    expect(await screen.findByTestId("notice")).toHaveTextContent("Check findings now uses big-model for Globex.");
  });

  it("uses a select for the scope even with few organizations, and says what the scope means", async () => {
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    expect(await screen.findByRole("combobox", { name: /settings for/i })).toBeInTheDocument();
    expect(screen.getByText(/every organization without its own setting/i)).toBeInTheDocument();
  });

  it("falls back to platform-wide only when the org list cannot load", async () => {
    getConfig.mockRejectedValue(new Error("boom"));
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    expect(await screen.findByText(/organizations could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /settings for/i })).toHaveValue("platform");
  });

  it("humanises the Source column", async () => {
    getModelRouting.mockResolvedValue({
      org_id: ORG_A,
      stages: [
        { stage: "intent_summary", model_name: "a", source: "org" },
        { stage: "review_generation", model_name: "b", source: "platform" },
        { stage: "verification", model_name: "c", source: "static_default" },
      ],
    });
    render(<ModelRoutingScreen />);
    expect(await screen.findByRole("cell", { name: "This organization" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Platform setting" })).toBeInTheDocument();
  });

  it("model name: prefilled with the current model; empty submit focuses it instead of saving", async () => {
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Change model for Write findings" }));
    const input = screen.getByLabelText(/model name/i);
    expect(input).toHaveValue("local-model");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("spellcheck", "false");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(await screen.findByRole("alert")).toHaveTextContent(/enter a model name/i);
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(setModelRouting).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it("shows a readable message when saving fails without detail", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockRejectedValue(new Error("net"));
    render(<ModelRoutingScreen />);
    await openChange("Write findings", "m");
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/could not save the model/i);
  });
});
