import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EmptyState, ErrorState } from "./StateViews";

describe("StateViews", () => {
  it("EmptyState is static content, not a live region, and can carry an action", () => {
    render(<EmptyState title="Nothing" description="Later" action={<a href="/x">Do it</a>} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Do it" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Nothing" })).toBeInTheDocument();
  });

  it("ErrorState announces a titled message with a hint and retries", () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Broken" message="why" hint="try this" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Broken");
    expect(screen.getByText("try this")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });
});
