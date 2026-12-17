import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import { ChangePasswordScreen } from "./ChangePassword";

const mockUseAuth = vi.fn();
vi.mock("../auth/AuthContext", () => ({ useAuth: () => mockUseAuth() }));

function fill(current: string, next: string, confirm: string) {
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: confirm } });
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

  it("does not call the server when the confirmation differs", () => {
    render(<ChangePasswordScreen />);
    fill("old-password-123", "new-password-456", "different-password");
    expect(screen.getByRole("alert")).toHaveTextContent(/do not match/i);
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it rejects the change", async () => {
    changePassword.mockRejectedValue(new ApiError(400, "current password is incorrect"));
    render(<ChangePasswordScreen />);
    fill("wrong-password-1", "new-password-456", "new-password-456");
    expect(await screen.findByRole("alert")).toHaveTextContent("current password is incorrect");
  });

  it("has no accessibility violations", async () => {
    const { container } = render(<ChangePasswordScreen />);
    expect((await axe(container)).violations).toEqual([]);
  });
});
