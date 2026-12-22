import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { useUnsavedChangesGuard } from "../hooks/useUnsavedChangesGuard";
import { Breadcrumbs } from "./Breadcrumbs";
import { CheckboxField } from "./CheckboxField";
import { FormField } from "./FormField";
import { InlineAlert } from "./InlineAlert";
import { Notice } from "./Notice";
import { ReadOnlyNotice } from "./ReadOnlyNotice";
import { StatusBadge } from "./StatusBadge";
import { TabNav } from "./TabNav";

describe("InlineAlert / Notice", () => {
  it("states the kind in text, with the matching live-region role", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<InlineAlert kind="error" onRetry={onRetry}>Boom</InlineAlert>);
    expect(screen.getByRole("alert")).toHaveTextContent("Error:Boom");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
    rerender(<InlineAlert kind="success">Done</InlineAlert>);
    expect(screen.getByRole("status")).toHaveTextContent("Saved:Done");
  });
  it("Notice dismisses and renders nothing when empty", () => {
    const onDismiss = vi.fn();
    const { container, rerender } = render(<Notice notice={null} onDismiss={onDismiss} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<Notice notice={{ kind: "success", message: "ok" }} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(onDismiss).toHaveBeenCalled();
    expect(screen.getByTestId("notice")).toHaveTextContent("Saved:ok");
  });
});

describe("navigation pieces", () => {
  it("Breadcrumbs marks the current page", () => {
    render(<MemoryRouter><Breadcrumbs items={[{ label: "Orgs", to: "/config/organizations" }, { label: "Acme" }]} /></MemoryRouter>);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Orgs" })).toHaveAttribute("href", "/config/organizations");
    expect(screen.getByText("Acme")).toHaveAttribute("aria-current", "page");
  });
  it("TabNav marks the active tab with aria-current", () => {
    render(
      <MemoryRouter initialEntries={["/o/rules"]}>
        <TabNav label="Organization" items={[{ to: "/o", label: "Settings", end: true }, { to: "/o/rules", label: "Rules" }]} />
      </MemoryRouter>
    );
    expect(screen.getByRole("link", { name: "Rules" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Settings" })).not.toHaveAttribute("aria-current");
  });
});

describe("form pieces", () => {
  it("FormField links hint and error once, and marks required visually only", async () => {
    const { container } = render(
      <FormField label="Email" hint="Work address" error="Invalid" required>{(p) => <input className="ds-input" {...p} />}</FormField>
    );
    const input = screen.getByLabelText(/Email/);
    expect(input).toHaveAccessibleDescription("Work address Invalid");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toBeRequired();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
  it("CheckboxField reports changes and describes itself with the hint", () => {
    const onChange = vi.fn();
    render(<CheckboxField label="Enable" hint="Turns it on" checked={false} onChange={onChange} />);
    const box = screen.getByRole("checkbox", { name: /Enable/ });
    expect(box).toHaveAccessibleDescription("Turns it on");
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });
  it("ReadOnlyNotice and StatusBadge render their text and intent", () => {
    render(<><ReadOnlyNotice /><StatusBadge intent="success">active</StatusBadge></>);
    expect(screen.getByTestId("read-only-notice")).toHaveTextContent("Read-only:");
    expect(screen.getByText("active")).toHaveAttribute("data-intent", "success");
  });
});

describe("useUnsavedChangesGuard", () => {
  function Page({ dirty }: { dirty: boolean }) {
    useUnsavedChangesGuard(dirty);
    return <a href="/elsewhere" onClick={(e) => { e.preventDefault(); }}>leave</a>;
  }
  it("asks before an in-app link is followed only while dirty", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { rerender } = render(<Page dirty={false} />);
    const click = () => fireEvent.click(screen.getByRole("link", { name: "leave" }));
    click();
    expect(confirm).not.toHaveBeenCalled();
    rerender(<Page dirty />);
    click();
    expect(confirm).toHaveBeenCalledTimes(1);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    confirm.mockRestore();
  });
});
