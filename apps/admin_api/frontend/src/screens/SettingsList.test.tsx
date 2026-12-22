// Component tests for the per-setting rows (US-A13): every setting visible without opening
// anything, one form with one Save, dirty markers, inherited vs set-here, confirmed reset, Viewer read-only.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { ScopeSettings } from "../api/types";
import { SettingsList } from "./SettingsList";

const setConfig = vi.fn();
const deleteConfig = vi.fn();
vi.mock("../api/endpoints", () => ({
  deleteConfig: (...args: unknown[]) => deleteConfig(...args),
  setConfig: (...args: unknown[]) => setConfig(...args),
}));

let mockIsAdmin = true;
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: vi.fn() }),
}));

const MEMORY = "Memory suppression";
const SEVERITY = "Severity threshold";
const NITS = "Show nit findings";
const PK = "Product knowledge in architecture review";

function node(scope: string, over: Partial<ScopeSettings> = {}): ScopeSettings {
  return { id: "x", name: "x", scope, settings: {}, using_platform_defaults: true, ...over };
}

function renderList(n: ScopeSettings) {
  return render(<SettingsList node={n} onSaved={vi.fn()} />);
}

const row = (name: string): HTMLElement => screen.getByRole("region", { name });
const save = (): HTMLElement => screen.getByRole("button", { name: "Save changes" });
const sw = (name: string): HTMLElement => within(row(name)).getByRole("switch");

describe("SettingsList", () => {
  beforeEach(() => {
    setConfig.mockReset();
    setConfig.mockResolvedValue({});
    deleteConfig.mockReset();
    deleteConfig.mockResolvedValue(undefined);
    mockIsAdmin = true;
  });

  it("shows every setting without opening anything: switches for toggles, radios for severity, no dropdowns", () => {
    renderList(node("platform"));
    for (const name of [MEMORY, NITS, PK]) expect(sw(name)).toBeInTheDocument();
    expect(within(row(SEVERITY)).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual([
      "low",
      "medium",
      "high",
      "critical",
    ]);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("is one form with one Save and a headed section per setting, plus the inheritance note", () => {
    renderList(node("platform"));
    for (const name of [MEMORY, SEVERITY, NITS, PK]) {
      expect(within(row(name)).getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole("form")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Save changes" })).toHaveLength(1);
    expect(screen.getByText(/inherits these values/)).toBeInTheDocument();
  });

  it("marks an edited row as unsaved, counts changes, and does not save with no changes", () => {
    renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: true } } }));
    expect(screen.getByText("No unsaved changes.")).toBeInTheDocument();
    fireEvent.click(save());
    expect(setConfig).not.toHaveBeenCalled();
    fireEvent.click(sw(MEMORY));
    expect(within(row(MEMORY)).getByText("Unsaved change")).toBeInTheDocument();
    expect(screen.getByText("1 unsaved change.")).toBeInTheDocument();
    fireEvent.click(sw(MEMORY));
    expect(screen.queryByText("Unsaved change")).not.toBeInTheDocument();
  });

  it("saves every changed row with one Save and reports the labels", async () => {
    const onSaved = vi.fn();
    render(<SettingsList node={node("org:o1", { settings: { findings_show_nits: { enabled: false } } })} onSaved={onSaved} />);
    fireEvent.click(sw(NITS));
    fireEvent.click(within(row(SEVERITY)).getByRole("radio", { name: "High" }));
    fireEvent.click(save());
    await waitFor(() => expect(setConfig).toHaveBeenCalledWith("org:o1", "findings_show_nits", { enabled: true }));
    expect(setConfig).toHaveBeenCalledWith("org:o1", "findings_severity_threshold", { threshold: "high" });
    expect(setConfig).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("status")).toHaveTextContent("Saved Severity threshold, Show nit findings.");
    expect(onSaved).toHaveBeenCalledWith("org:o1", "findings_show_nits");
    expect(onSaved).toHaveBeenCalledWith("org:o1", "findings_severity_threshold");
  });

  it("keeps other rows' unsaved edits when a reload changes one row", async () => {
    const base = node("org:o1", { settings: { findings_show_nits: { enabled: false } } });
    const { rerender } = render(<SettingsList node={base} onSaved={vi.fn()} />);
    fireEvent.click(sw(NITS));
    fireEvent.click(within(row(SEVERITY)).getByRole("radio", { name: "Low" }));
    rerender(<SettingsList node={{ ...base, settings: { findings_show_nits: { enabled: true } } }} onSaved={vi.fn()} />);
    expect(within(row(SEVERITY)).getByRole("radio", { name: "Low" })).toBeChecked();
    expect(within(row(NITS)).queryByText("Unsaved change")).not.toBeInTheDocument();
  });

  it("unset severity has no selected radio and shows the default badge", () => {
    renderList(node("platform"));
    const radios = within(row(SEVERITY)).getAllByRole("radio");
    expect(radios.filter((r) => (r as HTMLInputElement).checked)).toHaveLength(0);
    expect(within(row(SEVERITY)).getByText("Not set, default applies")).toBeInTheDocument();
  });

  it("shows an inherited value with its source and lets a changed value be pinned here", async () => {
    renderList(
      node("repo:o1:r1", {
        effective: { findings_severity_threshold: { value: { threshold: "medium" }, source: "org:o1" } },
      })
    );
    expect(within(row(SEVERITY)).getByText("Inherited from org:o1")).toBeInTheDocument();
    expect(within(row(SEVERITY)).getByRole("radio", { name: "Medium" })).toBeChecked();
    fireEvent.click(within(row(SEVERITY)).getByRole("radio", { name: "High" }));
    fireEvent.click(save());
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("repo:o1:r1", "findings_severity_threshold", { threshold: "high" })
    );
  });

  it("names the inherited source with the scope names when given", () => {
    render(
      <SettingsList
        node={node("repo:o1:r1", { effective: { findings_severity_threshold: { value: { threshold: "low" }, source: "org:o1" } } })}
        onSaved={vi.fn()}
        scopeNames={{ "org:o1": "org payments" }}
      />
    );
    expect(within(row(SEVERITY)).getByText("Inherited from org payments")).toBeInTheDocument();
  });

  it("badges a value stored at this scope as Set here", () => {
    renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: false } } }));
    expect(within(row(MEMORY)).getByText("Set here")).toBeInTheDocument();
    expect(within(row(MEMORY)).queryByText(/^inherited from/i)).not.toBeInTheDocument();
  });

  it("a failed save shows the error on that row and keeps the user's draft", async () => {
    setConfig.mockRejectedValue(new ApiError(422, "threshold is invalid"));
    renderList(node("platform"));
    fireEvent.click(within(row(SEVERITY)).getByRole("radio", { name: "High" }));
    fireEvent.click(save());
    expect(await within(row(SEVERITY)).findByRole("alert")).toHaveTextContent("threshold is invalid");
    expect(within(row(SEVERITY)).getByRole("radio", { name: "High" })).toBeChecked();
    expect(within(row(SEVERITY)).getByText("Unsaved change")).toBeInTheDocument();
  });

  it("Viewer sees the read-only banner, no Save, and disabled controls", () => {
    mockIsAdmin = false;
    renderList(node("platform"));
    expect(screen.getByTestId("read-only-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    for (const box of screen.getAllByRole("switch")) expect(box).toBeDisabled();
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });

  it("offers the nits row only at platform and organization scope", () => {
    for (const [scope, expected] of [
      ["platform", true],
      ["org:o1", true],
      ["repo:o1:r1", false],
      ["team:o1:t1", false],
    ] as const) {
      const { unmount } = renderList(node(scope));
      expect(screen.queryByRole("region", { name: NITS }) !== null, scope).toBe(expected);
      unmount();
    }
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: true } } }));
    expect(await axe(container)).toHaveNoViolations();
  });

  const reset = (name: string): HTMLElement => within(row(name)).getByRole("button", { name: "Reset to inherited" });
  const setHereNode = node("org:o1", { settings: { findings_show_nits: { enabled: true } } });

  it("Reset asks first, showing the value being removed and what applies afterwards, then calls DELETE", async () => {
    const onSaved = vi.fn();
    render(
      <SettingsList
        node={{ ...setHereNode, effective: { findings_show_nits: { value: { enabled: false }, source: "platform" } } }}
        onSaved={onSaved}
      />
    );
    fireEvent.click(reset(NITS));
    const dialog = await screen.findByRole("dialog", { name: "Reset Show nit findings?" });
    expect(dialog).toHaveTextContent("(On)");
    expect(dialog).toHaveTextContent("platform gives Off");
    expect(deleteConfig).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset to inherited" }));
    await waitFor(() => expect(deleteConfig).toHaveBeenCalledWith("org:o1", "findings_show_nits"));
    expect(onSaved).toHaveBeenCalledWith("org:o1", "findings_show_nits");
    expect(await screen.findByRole("status")).toHaveTextContent("Reset Show nit findings. It is now inherited.");
  });

  it("cancelling the reset dialog changes nothing", async () => {
    renderList(setHereNode);
    fireEvent.click(reset(NITS));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteConfig).not.toHaveBeenCalled();
  });

  it("offers Reset only for values set at this scope", () => {
    renderList(setHereNode);
    expect(within(row(NITS)).getByRole("button", { name: "Reset to inherited" })).toBeInTheDocument();
    expect(within(row(MEMORY)).queryByRole("button", { name: "Reset to inherited" })).not.toBeInTheDocument();
  });

  it("a failed reset shows the reason and keeps the value", async () => {
    deleteConfig.mockRejectedValue(new ApiError(404, "setting_not_set_at_scope"));
    renderList(setHereNode);
    fireEvent.click(reset(NITS));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reset to inherited" }));
    expect(await within(row(NITS)).findByRole("alert")).toHaveTextContent("setting_not_set_at_scope");
    expect(within(row(NITS)).getByText("Set here")).toBeInTheDocument();
  });

  it("Viewer: no Reset button", () => {
    mockIsAdmin = false;
    renderList(setHereNode);
    expect(screen.queryByRole("button", { name: "Reset to inherited" })).not.toBeInTheDocument();
  });
});
