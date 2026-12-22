import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { axe } from "vitest-axe";

import { PasswordField } from "./PasswordField";

function Harness({ error }: { error?: string }) {
  const [v, setV] = useState("");
  return <PasswordField id="pw" label="Password" value={v} onChange={setV} autoComplete="new-password" hint="12+ characters" error={error} />;
}

describe("PasswordField", () => {
  it("toggles visibility and keeps focus on the button", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText("Password");
    expect(input).toHaveAttribute("type", "password");
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(input).toHaveAttribute("type", "text");
    // The name stays constant; only aria-pressed reports the state.
    expect(screen.getByRole("button", { name: "Show password" })).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveFocus();
  });
  it("accepts typing and pasting", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByLabelText("Password"));
    await user.paste("pasted-secret");
    expect(screen.getByLabelText("Password")).toHaveValue("pasted-secret");
  });
  it("links hint and error and marks invalid", () => {
    render(<Harness error="Too short" />);
    const input = screen.getByLabelText("Password");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("12+ characters Too short");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("has no axe violations", async () => {
    const { container } = render(<Harness error="Too short" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
