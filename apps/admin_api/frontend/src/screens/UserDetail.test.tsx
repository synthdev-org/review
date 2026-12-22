import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { AdminUser } from "../api/types";
import { UserDetailScreen } from "./UserDetail";

const listUsers = vi.fn();
const setUserEmail = vi.fn();
const setUserRole = vi.fn();
const deactivateUser = vi.fn();
const reactivateUser = vi.fn();
vi.mock("../api/endpoints", () => ({
  listUsers: (...a: unknown[]) => listUsers(...a),
  setUserEmail: (...a: unknown[]) => setUserEmail(...a),
  setUserRole: (...a: unknown[]) => setUserRole(...a),
  deactivateUser: (...a: unknown[]) => deactivateUser(...a),
  reactivateUser: (...a: unknown[]) => reactivateUser(...a),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, username: "root", handleSessionExpired: (...a: unknown[]) => handleSessionExpired(...a) }),
}));

const base = { created_at: "2026-09-30T00:00:00Z", updated_at: "2026-09-30T00:00:00Z" };
const alice: AdminUser = { ...base, id: "u1", username: "alice", role: "viewer", is_active: true, email: "a@example.com" };
const root: AdminUser = { ...base, id: "u0", username: "root", role: "admin", is_active: true };
const boss: AdminUser = { ...base, id: "u3", username: "boss", role: "admin", is_active: true };
const gone: AdminUser = { ...base, id: "u2", username: "gone", role: "viewer", is_active: false };

function renderDetail(id: string) {
  return render(
    <MemoryRouter initialEntries={[`/users/${id}`]}>
      <Routes><Route path="/users/:id" element={<UserDetailScreen />} /></Routes>
    </MemoryRouter>
  );
}

describe("UserDetailScreen", () => {
  beforeEach(() => {
    [listUsers, setUserEmail, setUserRole, deactivateUser, reactivateUser, handleSessionExpired].forEach((m) => m.mockReset());
    listUsers.mockResolvedValue([alice, root, boss, gone]);
    mockIsAdmin = true;
  });

  it("Viewer: not available, no request", async () => {
    mockIsAdmin = false;
    renderDetail("u1");
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    await waitFor(() => expect(listUsers).not.toHaveBeenCalled());
  });

  it("shows not found for an unknown id", async () => {
    renderDetail("nope");
    expect(await screen.findByText("User not found.")).toBeInTheDocument();
  });

  it("shows an error with retry when the list fails", async () => {
    listUsers.mockRejectedValueOnce(new ApiError(500, "db down"));
    renderDetail("u1");
    expect(await screen.findByText("db down")).toBeInTheDocument();
  });

  it("saves a changed email and clears it with an empty value", async () => {
    setUserEmail.mockResolvedValue({});
    renderDetail("u1");
    const field = await screen.findByLabelText("Email address");
    expect(screen.getByRole("button", { name: "Save email" })).toBeDisabled();
    fireEvent.change(field, { target: { value: " new@example.com " } });
    fireEvent.click(screen.getByRole("button", { name: "Save email" }));
    await waitFor(() => expect(setUserEmail).toHaveBeenCalledWith("u1", "new@example.com"));
    expect(await screen.findByText(/email for alice updated/i)).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save email" }));
    await waitFor(() => expect(setUserEmail).toHaveBeenLastCalledWith("u1", null));
  });

  it("attaches an email rejection to the field", async () => {
    setUserEmail.mockRejectedValue(new ApiError(409, "email already in use"));
    renderDetail("u1");
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "x@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save email" }));
    await waitFor(() => expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription(/email already in use/));
  });

  it("changes the role", async () => {
    setUserRole.mockResolvedValue({});
    renderDetail("u1");
    await screen.findByLabelText("Email address");
    fireEvent.click(screen.getByRole("radio", { name: /admin/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(setUserRole).toHaveBeenCalledWith("u1", "admin"));
    expect(await screen.findByText(/alice is now an admin/i)).toBeInTheDocument();
  });

  it("deactivates only after confirming in the dialog", async () => {
    deactivateUser.mockResolvedValue({});
    renderDetail("u1");
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate user" }));
    const dialog = screen.getByRole("dialog");
    expect(deactivateUser).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Deactivate user" }));
    await waitFor(() => expect(deactivateUser).toHaveBeenCalledWith("u1"));
    expect(await screen.findByText(/user alice deactivated/i)).toBeInTheDocument();
  });

  it("cancelling the dialog does nothing", async () => {
    renderDetail("u1");
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate user" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deactivateUser).not.toHaveBeenCalled();
  });

  it("shows a server rejection for deactivate (guard code mapped to text)", async () => {
    deactivateUser.mockRejectedValue(new ApiError(409, "last_active_admin"));
    renderDetail("u1");
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate user" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate user" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/last active admin/i);
  });

  it("reactivates a deactivated user after confirming, and blocks role changes", async () => {
    reactivateUser.mockResolvedValue({});
    renderDetail("u2");
    expect(await screen.findByTestId("role-blocked")).toHaveTextContent(/reactivate this account/i);
    fireEvent.click(screen.getByRole("button", { name: "Reactivate user" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reactivate user" }));
    await waitFor(() => expect(reactivateUser).toHaveBeenCalledWith("u2"));
  });

  it("explains why your own account cannot be deactivated or re-roled", async () => {
    renderDetail("u0");
    expect(await screen.findByTestId("deactivate-blocked")).toHaveTextContent(/your own account/i);
    expect(screen.getByRole("button", { name: "Deactivate user" })).toBeDisabled();
    expect(screen.getByTestId("role-blocked")).toHaveTextContent(/your own role/i);
  });

  it("explains the last-admin block", async () => {
    listUsers.mockResolvedValue([alice, boss]);
    renderDetail("u3");
    expect(await screen.findByTestId("deactivate-blocked")).toHaveTextContent(/last active admin/i);
    expect(screen.getByRole("button", { name: "Deactivate user" })).toBeDisabled();
  });

  it("a 401 routes back to login", async () => {
    deactivateUser.mockRejectedValue(new ApiError(401, "session expired"));
    renderDetail("u1");
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate user" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate user" }));
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderDetail("u1");
    await screen.findByLabelText("Email address");
    expect(await axe(container)).toHaveNoViolations();
  });
});
