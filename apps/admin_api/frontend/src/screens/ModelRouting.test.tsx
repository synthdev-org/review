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
    expect(await screen.findByRole("cell", { name: "Write findings" })).toBeInTheDocument();
    expect(screen.getAllByText("local-model").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("cell", { name: "Default" }).length).toBe(3);
    expect(screen.queryByText("static_default")).not.toBeInTheDocument();
  });

  it("Admin: saves the model and shows a notice naming the scope on success on save", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockResolvedValue({});
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });

    const saveButton = screen.getByRole("button", { name: /save model/i });

    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "gpt-new" } });
    fireEvent.click(saveButton);
    await waitFor(() => expect(setModelRouting).toHaveBeenCalledWith("intent_summary", "gpt-new", null));
    expect(await screen.findByTestId("notice")).toHaveTextContent("Summarise the change now uses gpt-new for Platform-wide.");
  });

  it("Admin: a 401 mid-save (expired/revoked session) routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockRejectedValue(new ApiError(401, "session expired"));
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });

    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "gpt-new" } });
    fireEvent.click(screen.getByRole("button", { name: /save model/i }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("Viewer: sees the table but no write form", async () => {
    mockIsAdmin = false;
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    expect(screen.queryByRole("button", { name: /save model/i })).not.toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    getModelRouting.mockResolvedValue(view);
    const { container } = render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    expect(await axe(container)).toHaveNoViolations();
  });

  it("one scope control from the org list drives the table and the form", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockResolvedValue({});
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    expect(screen.getByText("Saving for:").parentElement).toHaveTextContent("Saving for: Platform-wide");

    fireEvent.click(await screen.findByRole("radio", { name: "Globex" }));
    await waitFor(() => expect(getModelRouting).toHaveBeenLastCalledWith(ORG_B));
    expect(screen.getByText("Saving for:").parentElement).toHaveTextContent("Saving for: Globex");

    fireEvent.click(screen.getByRole("radio", { name: /check findings/i }));
    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "big-model" } });
    fireEvent.click(screen.getByRole("button", { name: /save model/i }));
    await waitFor(() => expect(setModelRouting).toHaveBeenCalledWith("verification", "big-model", ORG_B));
    expect(await screen.findByTestId("notice")).toHaveTextContent("Check findings now uses big-model for Globex.");
    expect(screen.getByRole("radio", { name: "Globex" })).toBeChecked();
  });

  it("uses a select for the scope when there are more than five options", async () => {
    getConfig.mockResolvedValue({
      platform_settings: {},
      orgs: [1, 2, 3, 4, 5].map((n) => ({ id: `${n}`.repeat(8) + "-1111-4111-8111-111111111111", name: `Org ${n}`, scope: "org", settings: {}, using_platform_defaults: true, repos: [], teams: [] })),
    });
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    expect(await screen.findByRole("combobox", { name: /settings for/i })).toBeInTheDocument();
  });

  it("falls back to platform-wide only when the org list cannot load", async () => {
    getConfig.mockRejectedValue(new Error("boom"));
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    expect(await screen.findByText(/organizations could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /platform-wide/i })).toBeChecked();
  });

  it("stage is a visible radio group that sends the stage id, with descriptions", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockResolvedValue({});
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    expect(screen.getByRole("radio", { name: /write findings/i })).toHaveAccessibleDescription(/drafts the findings/i);
    fireEvent.click(screen.getByRole("radio", { name: /write findings/i }));
    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "m" } });
    fireEvent.click(screen.getByRole("button", { name: /save model/i }));
    await waitFor(() => expect(setModelRouting).toHaveBeenCalledWith("review_generation", "m", null));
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

  it("model name: hints, blur validation, and submit with an empty name focuses it instead of saving", async () => {
    getModelRouting.mockResolvedValue(view);
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    const input = screen.getByLabelText(/model name/i);
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toHaveAttribute("placeholder", "gpt-4o");
    fireEvent.blur(input);
    expect(await screen.findByRole("alert")).toHaveTextContent(/enter a model name/i);
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(input, { target: { value: "x" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /save model/i }));
    expect(setModelRouting).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it("shows a readable message when saving fails without detail", async () => {
    getModelRouting.mockResolvedValue(view);
    setModelRouting.mockRejectedValue(new Error("net"));
    render(<ModelRoutingScreen />);
    await screen.findByRole("cell", { name: "Write findings" });
    fireEvent.change(screen.getByLabelText(/model name/i), { target: { value: "m" } });
    fireEvent.click(screen.getByRole("button", { name: /save model/i }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/could not save the model/i);
  });
});
