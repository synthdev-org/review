// Component tests for the per-setting rows (US-A13): every setting visible without opening
// anything, one form per setting, per-row Save, inherited vs set-here, Viewer read-only.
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

const form = (name: string): HTMLElement => screen.getByRole("form", { name });
const save = (name: string): HTMLElement => within(form(name)).getByRole("button", { name: "Save" });

describe("SettingsList", () => {
  beforeEach(() => {
    setConfig.mockReset();
    setConfig.mockResolvedValue({});
    deleteConfig.mockReset();
    deleteConfig.mockResolvedValue(undefined);
    mockIsAdmin = true;
  });

  it("shows every setting without opening anything: checkboxes for toggles, radios for severity, no dropdowns", () => {
    renderList(node("platform"));
    for (const name of [MEMORY, NITS, PK]) expect(within(form(name)).getByRole("checkbox")).toBeInTheDocument();
    expect(within(form(SEVERITY)).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual([
      "low",
      "medium",
      "high",
      "critical",
    ]);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("each setting is its own named form with a heading", () => {
    renderList(node("platform"));
    for (const name of [MEMORY, SEVERITY, NITS, PK]) {
      expect(form(name)).toBeInTheDocument();
      expect(within(form(name)).getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole("form")).toHaveLength(4);
  });

  it("keeps Save enabled and explains a no-op save for a value set here", async () => {
    renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: true } } }));
    expect(save(MEMORY)).toBeEnabled();
    fireEvent.click(save(MEMORY));
    expect(await within(form(MEMORY)).findByRole("alert")).toHaveTextContent("No changes to save.");
    expect(setConfig).not.toHaveBeenCalled();
    fireEvent.click(within(form(MEMORY)).getByRole("checkbox"));
    expect(within(form(MEMORY)).getByText("Off")).toBeInTheDocument();
  });

  it("keeps the Saved. status and keyboard focus in the row after the reloaded value remounts it", async () => {
    const onSaved = vi.fn();
    const base = node("org:o1", { settings: { findings_show_nits: { enabled: false } } });
    const { rerender } = render(<SettingsList node={base} onSaved={onSaved} />);
    fireEvent.click(within(form(NITS)).getByRole("checkbox"));
    fireEvent.click(save(NITS));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    rerender(<SettingsList node={{ ...base, settings: { findings_show_nits: { enabled: true } } }} onSaved={onSaved} />);
    expect(within(form(NITS)).getByRole("status")).toHaveTextContent("Saved.");
    expect(form(NITS).contains(document.activeElement)).toBe(true);
  });

  it("saves a toggle as {enabled} and confirms with Saved.", async () => {
    renderList(node("org:o1", { settings: { findings_show_nits: { enabled: false } } }));
    fireEvent.click(within(form(NITS)).getByRole("checkbox"));
    fireEvent.click(save(NITS));
    await waitFor(() => expect(setConfig).toHaveBeenCalledWith("org:o1", "findings_show_nits", { enabled: true }));
    expect(await within(form(NITS)).findByRole("status")).toHaveTextContent("Saved.");
  });

  it("saves severity as {threshold}", async () => {
    renderList(node("repo:o1:r1", { settings: { findings_severity_threshold: { threshold: "low" } } }));
    fireEvent.click(within(form(SEVERITY)).getByRole("radio", { name: "High" }));
    fireEvent.click(save(SEVERITY));
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("repo:o1:r1", "findings_severity_threshold", { threshold: "high" })
    );
  });

  it("unset severity has no selected radio, and saving without a choice says to choose one", async () => {
    renderList(node("platform"));
    const radios = within(form(SEVERITY)).getAllByRole("radio");
    expect(radios.filter((r) => (r as HTMLInputElement).checked)).toHaveLength(0);
    expect(within(form(SEVERITY)).getByText("Not set, default applies")).toBeInTheDocument();
    fireEvent.click(save(SEVERITY));
    expect(await within(form(SEVERITY)).findByRole("alert")).toHaveTextContent("Choose a value first");
    expect(setConfig).not.toHaveBeenCalled();
    fireEvent.click(within(form(SEVERITY)).getByRole("radio", { name: "Critical" }));
    expect(save(SEVERITY)).toBeEnabled();
  });

  it("shows an inherited value with its source and lets it be pinned here", async () => {
    renderList(
      node("repo:o1:r1", {
        effective: { findings_severity_threshold: { value: { threshold: "medium" }, source: "org:o1" } },
      })
    );
    const row = form(SEVERITY);
    expect(within(row).getByText("Inherited from org:o1")).toBeInTheDocument();
    expect(within(row).getByRole("radio", { name: "Medium" })).toBeChecked();
    expect(save(SEVERITY)).toBeEnabled();
    fireEvent.click(save(SEVERITY));
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith("repo:o1:r1", "findings_severity_threshold", { threshold: "medium" })
    );
  });

  it("badges a value stored at this scope as Set here", () => {
    renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: false } } }));
    expect(within(form(MEMORY)).getByText("Set here")).toBeInTheDocument();
    expect(within(form(MEMORY)).queryByText(/^inherited from/i)).not.toBeInTheDocument();
  });

  it("a failed save shows an alert and keeps the user's draft", async () => {
    const { ApiError } = await import("../api/client");
    setConfig.mockRejectedValue(new ApiError(422, "threshold is invalid"));
    renderList(node("platform"));
    fireEvent.click(within(form(SEVERITY)).getByRole("radio", { name: "High" }));
    fireEvent.click(save(SEVERITY));
    expect(await within(form(SEVERITY)).findByRole("alert")).toHaveTextContent("threshold is invalid");
    expect(within(form(SEVERITY)).getByRole("radio", { name: "High" })).toBeChecked();
    expect(within(form(SEVERITY)).queryByText("Saved.")).not.toBeInTheDocument();
  });

  it("Viewer sees the note, no Save buttons, and disabled controls", () => {
    mockIsAdmin = false;
    renderList(node("platform"));
    expect(screen.getByText("Viewers can see configuration but not change it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled();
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
      expect(screen.queryByRole("form", { name: NITS }) !== null, scope).toBe(expected);
      unmount();
    }
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderList(node("org:o1", { settings: { memory_suppression_enabled: { enabled: true } } }));
    expect(await axe(container)).toHaveNoViolations();
  });

  const reset = (name: string): HTMLElement => within(form(name)).getByRole("button", { name: "Reset to inherited" });
  const setHereNode = node("org:o1", { settings: { findings_show_nits: { enabled: true } } });

  it("Reset to inherited calls DELETE, notifies the parent and announces the inherited source after reload", async () => {
    const onSaved = vi.fn();
    const { rerender } = render(<SettingsList node={setHereNode} onSaved={onSaved} />);
    fireEvent.click(reset(NITS));
    await waitFor(() => expect(deleteConfig).toHaveBeenCalledWith("org:o1", "findings_show_nits"));
    expect(onSaved).toHaveBeenCalledWith("org:o1", "findings_show_nits");
    rerender(
      <SettingsList
        node={node("org:o1", { effective: { findings_show_nits: { value: { enabled: false }, source: "platform" } } })}
        onSaved={onSaved}
      />
    );
    expect(await within(form(NITS)).findByRole("status")).toHaveTextContent("Reset. Now inherited from platform");
  });

  it("offers Reset only for values set at this scope", () => {
    renderList(setHereNode);
    expect(within(form(NITS)).getByRole("button", { name: "Reset to inherited" })).toBeInTheDocument();
    expect(within(form(MEMORY)).queryByRole("button", { name: "Reset to inherited" })).not.toBeInTheDocument();
  });

  it("a failed reset shows the reason and keeps the value", async () => {
    deleteConfig.mockRejectedValue(new ApiError(404, "setting_not_set_at_scope"));
    renderList(setHereNode);
    fireEvent.click(reset(NITS));
    expect(await within(form(NITS)).findByRole("alert")).toHaveTextContent("setting_not_set_at_scope");
    expect(within(form(NITS)).getByText("Set here")).toBeInTheDocument();
  });

  it("Viewer: no Reset button", () => {
    mockIsAdmin = false;
    renderList(setHereNode);
    expect(screen.queryByRole("button", { name: "Reset to inherited" })).not.toBeInTheDocument();
  });
});
