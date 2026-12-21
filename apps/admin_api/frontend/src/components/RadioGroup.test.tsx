import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { axe } from "vitest-axe";

import { RadioGroup } from "./RadioGroup";

const options = [
  { value: "a", label: "Alpha", description: "First choice" },
  { value: "b", label: "Beta" },
];

function Harness({ disabled }: { disabled?: boolean }) {
  const [v, setV] = useState<string | null>("a");
  return <RadioGroup legend="Mode" name="mode" options={options} value={v} onChange={setV} hint="Pick one" disabled={disabled} />;
}

describe("RadioGroup", () => {
  it("renders a named group with the selected radio checked", () => {
    render(<Harness />);
    expect(screen.getByRole("group", { name: "Mode" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Alpha/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Alpha/ })).toHaveAccessibleDescription("First choice");
  });
  it("selects on click and with arrow keys", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("radio", { name: "Beta" }));
    expect(screen.getByRole("radio", { name: "Beta" })).toBeChecked();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("radio", { name: /Alpha/ })).toBeChecked();
  });
  it("disables every option", () => {
    render(<Harness disabled />);
    expect(screen.getByRole("radio", { name: "Beta" })).toBeDisabled();
  });
  it("has no axe violations", async () => {
    const { container } = render(<Harness />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
