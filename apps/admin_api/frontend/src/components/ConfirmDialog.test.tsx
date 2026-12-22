import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ConfirmDialog } from "./ConfirmDialog";

function Harness({ onConfirm = vi.fn() }: { onConfirm?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => { setOpen(true); }}>Delete rule</button>
      {open && (
        <ConfirmDialog title="Delete this rule?" body="This cannot be undone." confirmLabel="Delete" danger
          onConfirm={() => { onConfirm(); setOpen(false); }} onCancel={() => { setOpen(false); }} />
      )}
    </>
  );
}

describe("ConfirmDialog", () => {
  it("is a named dialog, focuses Cancel first and uses the filled danger intent", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Delete rule" }));
    expect(screen.getByRole("dialog", { name: "Delete this rule?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveAttribute("data-intent", "danger-solid");
  });

  it("confirms, and returns focus to the opener after cancel", () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    const opener = screen.getByRole("button", { name: "Delete rule" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalled();
    expect(opener).toHaveFocus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("Escape (the dialog's cancel event) cancels", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Delete rule" }));
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not confirm while busy and has no axe violations", async () => {
    const onConfirm = vi.fn();
    const { container } = render(<ConfirmDialog title="T" body="B" confirmLabel="Go" busy onConfirm={onConfirm} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });
});
