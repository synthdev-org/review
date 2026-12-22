import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import { ChangePasswordScreen } from "./ChangePassword";

const mockUseAuth = vi.fn();
vi.mock("../auth/AuthContext", () => ({ useAuth: () => mockUseAuth() }));

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function fill(current: string, next: string, confirm: string) {
  type("Current password", current);
  type("New password", next);
  type("Confirm new password", confirm);
  fireEvent.click(screen.getByRole("button", { name: "Set password" }));
}

describe("ChangePasswordScreen", () => {
  const changePassword = vi.fn();
  beforeEach(() => {
    changePassword.mockReset();
    mockUseAuth.mockReturnValue({ username: "admin", changePassword, logout: vi.fn() });
  });

  it("submits the current and new password", async () => {
    changePassword.mockResolvedValue(undefined);
    render(<ChangePasswordScreen />);
    fill("old-password-123", "new-password-456", "new-password-456");
    await waitFor(() => { expect(changePassword).toHaveBeenCalledWith("old-password-123", "new-password-456"); });
  });

  it("states every server rule and exposes a username field for password managers", () => {
    render(<ChangePasswordScreen />);
    expect(screen.getByLabelText("New password")).toHaveAccessibleDescription(/at least 12 characters.*different from your current/i);
    const user = document.querySelector<HTMLInputElement>('input[autocomplete="username"]')!;
    expect(user).toHaveValue("admin");
    expect(user).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Current password")).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByLabelText("New password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("does not call the server when the confirmation differs, and focuses the field", async () => {
    render(<ChangePasswordScreen />);
    fill("old-password-123", "new-password-456", "different-password");
    const confirm = screen.getByLabelText("Confirm new password");
    expect(await screen.findByRole("alert")).toHaveTextContent(/do not match/i);
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAccessibleDescription(/do not match/i);
    await waitFor(() => { expect(confirm).toHaveFocus(); });
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("validates the confirmation on blur and clears the error on input", () => {
    render(<ChangePasswordScreen />);
    type("New password", "new-password-456");
    type("Confirm new password", "nope");
    fireEvent.blur(screen.getByLabelText("Confirm new password"));
    expect(screen.getByRole("alert")).toHaveTextContent(/do not match/i);
    type("Confirm new password", "new-password-456");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rejects a short or unchanged password before calling the server", () => {
    render(<ChangePasswordScreen />);
    fill("old-password-123", "short", "short");
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 12 characters/i);
    type("New password", "old-password-123");
    type("Confirm new password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/must differ from the current/i);
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("ties the server's current-password rejection to that field", async () => {
    changePassword.mockRejectedValue(new ApiError(400, "current password is incorrect"));
    render(<ChangePasswordScreen />);
    fill("wrong-password-1", "new-password-456", "new-password-456");
    expect(await screen.findByRole("alert")).toHaveTextContent("current password is incorrect");
    expect(screen.getByLabelText("Current password")).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => { expect(screen.getByLabelText("Current password")).toHaveFocus(); });
  });

  it("shows a connection problem as a form-level error", async () => {
    changePassword.mockRejectedValue(new ApiError(0, "offline"));
    render(<ChangePasswordScreen />);
    fill("old-password-123", "new-password-456", "new-password-456");
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t reach the server/i);
  });

  it("explains why, flags a short password on blur, and offers Sign out as a quiet action", () => {
    render(<ChangePasswordScreen />);
    expect(screen.getByText(/plain text in configuration/i)).toBeInTheDocument();
    type("New password", "short");
    fireEvent.blur(screen.getByLabelText("New password"));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 12 characters/i);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveAttribute("data-intent", "ghost");
  });

  it("does not pull focus back to the field when the blur check fails", () => {
    render(<ChangePasswordScreen />);
    type("New password", "short");
    fireEvent.blur(screen.getByLabelText("New password"));
    screen.getByLabelText("Confirm new password").focus();
    expect(screen.getByLabelText("Confirm new password")).toHaveFocus();
  });

  it("has no accessibility violations", async () => {
    const { container } = render(<ChangePasswordScreen />);
    expect((await axe(container)).violations).toEqual([]);
  });
});
