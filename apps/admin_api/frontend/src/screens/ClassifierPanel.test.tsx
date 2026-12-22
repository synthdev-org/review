// Component tests for the classifier panel's disclosure gate and probe.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { ScopeSettings } from "../api/types";
import { ClassifierPanel } from "./ClassifierPanel";
import { CLASSIFIER_EGRESS_DISCLOSURE } from "./classifierCopy";

const setConfig = vi.fn();
const testClassifierConnection = vi.fn();
vi.mock("../api/endpoints", () => ({
  setConfig: (...args: unknown[]) => setConfig(...args),
  testClassifierConnection: (...args: unknown[]) => testClassifierConnection(...args),
}));
let isAdmin = true;
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin, handleSessionExpired: vi.fn() }),
}));

const support = {
  credentials: {
    status: "success" as const,
    data: [{ ref: "typesafe", allowed_hosts: ["api.typesafe.ai"] }],
  },
  onRetryCredentials: vi.fn(),
  scopeNames: {},
};
const node = (settings: ScopeSettings["settings"] = {}): ScopeSettings => ({
  id: "o1",
  name: "acme",
  scope: "org:o1",
  settings,
  using_platform_defaults: true,
});
const saved = {
  enabled: false,
  backend: "typesafe",
  endpoint_url: "https://api.typesafe.ai",
  credential_ref: "typesafe",
  model: "jev-latest",
  mode: "shadow",
  disclosure_acknowledged: false,
};

function fillForm(): void {
  fireEvent.change(screen.getByLabelText(/Endpoint URL/), {
    target: { value: "https://api.typesafe.ai" },
  });
  fireEvent.change(screen.getByLabelText(/^Credential/), { target: { value: "typesafe" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "jev-latest" } });
}

describe("ClassifierPanel", () => {
  beforeEach(() => {
    setConfig.mockReset().mockResolvedValue({});
    testClassifierConnection.mockReset();
    isAdmin = true;
  });
  afterEach(cleanup);

  it("states the disclosure without claiming zero retention or that no secret leaves", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);

    expect(screen.getByText(CLASSIFIER_EGRESS_DISCLOSURE)).toBeInTheDocument();
    expect(CLASSIFIER_EGRESS_DISCLOSURE).toMatch(/detectable by the vendored ruleset are redacted/);
    expect(CLASSIFIER_EGRESS_DISCLOSURE).toMatch(/shared by every organization/);
    expect(CLASSIFIER_EGRESS_DISCLOSURE).not.toMatch(/no secrets|zero retention/i);
  });

  it("shows what it is, that it is optional, and the current state", () => {
    const { unmount } = render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    expect(screen.getByText("Optional")).toBeInTheDocument();
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    unmount();
    render(<ClassifierPanel node={node({ classifier_provider: { ...saved, enabled: true } })} support={support} onSaved={vi.fn()} />);
    expect(screen.getByText("On, shadow mode")).toBeInTheDocument();
  });

  it("offers Mode as visible radios with a description, shadow by default", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Mode" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Shadow/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Active/ })).toHaveAccessibleDescription(/keeps or rejects clear cases/);
    fireEvent.click(screen.getByRole("radio", { name: /Active/ }));
    expect(screen.getByRole("radio", { name: /Active/ })).toBeChecked();
  });

  it("keeps Save enabled on a new form and explains what is missing, focusing the first problem", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));

    expect(setConfig).not.toHaveBeenCalled();
    const url = screen.getByLabelText(/Endpoint URL/);
    expect(url).toHaveFocus();
    expect(url).toBeInvalid();
    expect(url).toHaveAccessibleDescription(/must|Enter the endpoint/);
    expect(screen.getByLabelText(/^Model/)).toHaveAccessibleDescription(/Enter the model name/);
  });

  it("requires the disclosure before turning on, and focuses it", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));

    const ack = screen.getByRole("checkbox", { name: /accept this disclosure/i });
    expect(ack).toHaveFocus();
    expect(ack).toHaveAccessibleDescription(/Accept the disclosure/);
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("validates a field on blur and clears the error on input", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    const url = screen.getByLabelText(/Endpoint URL/);
    fireEvent.change(url, { target: { value: "http://x.example" } });
    fireEvent.blur(url);
    expect(url).toHaveAccessibleDescription(/must start with https/);
    fireEvent.change(url, { target: { value: "https://x.example" } });
    expect(url).not.toBeInvalid();
  });

  it("tells the admin to add a credential when none exist", () => {
    const empty = { ...support, credentials: { status: "success" as const, data: [] } };
    render(<ClassifierPanel node={node()} support={empty} onSaved={vi.fn()} />);
    expect(screen.getByText(/No credentials are set up yet/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /credential/i })).not.toBeInTheDocument();
  });

  it("saves the acknowledgement with the value, and surfaces the API's refusal", async () => {
    setConfig.mockRejectedValueOnce(new ApiError(422, "disclosure_not_acknowledged"));
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fillForm();
    fireEvent.click(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save anyway" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("disclosure_not_acknowledged");
    expect(setConfig).toHaveBeenCalledWith(
      "org:o1",
      "classifier_provider",
      expect.objectContaining({ enabled: true, disclosure_acknowledged: true, backend: "typesafe" })
    );
  });

  it("lets an admin turn a saved classifier off without accepting the disclosure", async () => {
    const onSaved = vi.fn();
    render(<ClassifierPanel node={node({ classifier_provider: { ...saved, enabled: true, disclosure_acknowledged: true } })} support={support} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Turn the classifier on" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(setConfig).toHaveBeenCalledWith("org:o1", "classifier_provider", expect.objectContaining({ enabled: false }));
  });

  it("tests the values on screen without saving, and says so", async () => {
    testClassifierConnection.mockResolvedValue({ status: "unauthorized", message: "The provider rejected the credential." });
    render(<ClassifierPanel node={node({ classifier_provider: saved })} support={support} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Credential rejected");
    expect(alert).toHaveTextContent("Tested the values on screen. Not saved yet.");
    expect(testClassifierConnection).toHaveBeenCalledWith({
      org_id: "o1",
      endpoint_url: "https://api.typesafe.ai",
      credential_ref: "typesafe",
      model: "other",
    });
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("shows a successful test as a status without the not-saved note when nothing changed", async () => {
    testClassifierConnection.mockResolvedValue({ status: "ok", message: "Reachable.", latency_ms: 42 });
    render(<ClassifierPanel node={node({ classifier_provider: saved })} support={support} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Endpoint reachable");
    expect(status).toHaveTextContent("42 ms");
    expect(status).not.toHaveTextContent("Not saved yet");
  });

  it("does not test while required values are missing", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(testClassifierConnection).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Endpoint URL/)).toHaveFocus();
  });

  it("warns when the values change after a test, and when never tested", async () => {
    testClassifierConnection.mockResolvedValue({ status: "ok", message: "Reachable." });
    render(<ClassifierPanel node={node({ classifier_provider: saved })} support={support} onSaved={vi.fn()} />);
    expect(screen.getByText(/Not tested yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("status");
    expect(screen.queryByText(/changed since this test/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "other" } });
    expect(screen.getByText(/changed since this test/)).toBeInTheDocument();
  });

  it("shows saved feedback and keeps unsaved edits when the parent reloads", async () => {
    const { rerender } = render(<ClassifierPanel node={node({ classifier_provider: saved })} support={support} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "edited" } });
    rerender(<ClassifierPanel node={node({ classifier_provider: { ...saved, endpoint_url: "https://other.example" } })} support={support} onSaved={vi.fn()} />);
    expect(screen.getByLabelText(/^Model/)).toHaveValue("edited");

    fireEvent.change(screen.getByLabelText(/Endpoint URL/), { target: { value: "https://api.typesafe.ai" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Turn the classifier on" }));
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save anyway" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Classifier settings saved.");
  });

  it("asks before turning on an untested connection, and Cancel saves nothing", async () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fillForm();
    fireEvent.click(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));
    expect(await screen.findByText(/has not been tested/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("saves without asking after a passing test of the values on screen", async () => {
    testClassifierConnection.mockResolvedValue({ status: "ok", message: "Reachable.", latency_ms: 5 });
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    fillForm();
    fireEvent.click(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Endpoint reachable");
    fireEvent.click(screen.getByRole("button", { name: "Save classifier" }));
    await waitFor(() => { expect(setConfig).toHaveBeenCalled(); });
    expect(screen.queryByRole("button", { name: "Save anyway" })).not.toBeInTheDocument();
  });

  it("keeps the turn-on checkbox with the mode and the disclosure", () => {
    render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    const group = screen.getByRole("heading", { name: "Turn it on" }).parentElement as HTMLElement;
    expect(group).toContainElement(screen.getByRole("checkbox", { name: "Turn the classifier on" }));
    expect(group).toContainElement(screen.getByRole("checkbox", { name: /accept this disclosure/i }));
    expect(group).toContainElement(screen.getByRole("group", { name: "Mode" }));
  });

  it("shows a Viewer the values read-only, with no Save, Test or turn-on controls", () => {
    isAdmin = false;
    render(<ClassifierPanel node={node({ classifier_provider: saved })} support={support} onSaved={vi.fn()} />);
    expect(screen.getByLabelText(/Endpoint URL/)).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Save classifier" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test connection" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Turn the classifier on" })).not.toBeInTheDocument();
  });

  it("has no accessibility violations", async () => {
    const { container } = render(<ClassifierPanel node={node()} support={support} onSaved={vi.fn()} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
