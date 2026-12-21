// Component tests for the Users screen — loading/empty/error/success
// states, Viewer-role hiding (the whole screen, not just the write
// controls — every route in apps/admin_api/user_routes.py, including the
// list read, is Admin-only), and create-user form validation.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { AdminUser } from "../api/types";
import { UsersScreen } from "./Users";

const listUsers = vi.fn();
const createUser = vi.fn();
const deactivateUser = vi.fn();
const listInvitations = vi.fn();
const revokeInvitation = vi.fn();
const setUserEmail = vi.fn();
const setUserRole = vi.fn();
const reactivateUser = vi.fn();

vi.mock("../api/endpoints", () => ({
  listUsers: (...args: unknown[]) => listUsers(...args),
  createUser: (...args: unknown[]) => createUser(...args),
  deactivateUser: (...args: unknown[]) => deactivateUser(...args),
  listInvitations: (...args: unknown[]) => listInvitations(...args),
  revokeInvitation: (...args: unknown[]) => revokeInvitation(...args),
  setUserEmail: (...args: unknown[]) => setUserEmail(...args),
  setUserRole: (...args: unknown[]) => setUserRole(...args),
  reactivateUser: (...args: unknown[]) => reactivateUser(...args),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, username: "root", handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args) }),
}));

const activeUser: AdminUser = {
  id: "user-1",
  username: "alice",
  role: "viewer",
  is_active: true,
  created_at: "2026-09-30T00:00:00Z",
  updated_at: "2026-09-30T00:00:00Z",
};

function renderUsers(initialEntry: string | { pathname: string; state: unknown } = "/users") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <UsersScreen />
    </MemoryRouter>
  );
}

describe("UsersScreen", () => {
  beforeEach(() => {
    listUsers.mockReset();
    createUser.mockReset();
    deactivateUser.mockReset();
    listInvitations.mockReset();
    listInvitations.mockResolvedValue([]);
    revokeInvitation.mockReset();
    setUserEmail.mockReset();
    setUserRole.mockReset();
    reactivateUser.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("Viewer: sees a not-available message and never calls the list API", async () => {
    mockIsAdmin = false;
    renderUsers();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    expect(listUsers).not.toHaveBeenCalled();
    // The guarded fetcher still resolves its `Promise.resolve([])` short
    // circuit on the next microtask — await it so that resolution (and its
    // state update) happens inside this test's act() scope rather than
    // logging an act() warning after the test body returns.
    await waitFor(() => expect(listUsers).not.toHaveBeenCalled());
  });

  it("Admin: shows a loading state while users are being fetched", () => {
    listUsers.mockReturnValue(new Promise(() => {}));
    renderUsers();
    expect(screen.getByText(/loading users/i)).toBeInTheDocument();
  });

  it("Admin: shows an empty state with no users", async () => {
    listUsers.mockResolvedValue([]);
    renderUsers();
    expect(await screen.findByText(/no users yet/i)).toBeInTheDocument();
  });

  it("Admin: shows an error state on failure", async () => {
    const { ApiError } = await import("../api/client");
    listUsers.mockRejectedValue(new ApiError(500, "db down"));
    renderUsers();
    expect(await screen.findByText("db down")).toBeInTheDocument();
  });

  it("Admin: deactivating a user calls the API and shows a success confirmation", async () => {
    listUsers.mockResolvedValue([activeUser]);
    deactivateUser.mockResolvedValue({ ...activeUser, is_active: false });
    renderUsers();

    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm deactivate/i }));

    await waitFor(() => expect(deactivateUser).toHaveBeenCalledWith("user-1"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/user alice deactivated/i);
  });

  it("Admin: a 401 mid-deactivate (expired/revoked session) routes back to login instead of showing a generic error", async () => {
    const { ApiError } = await import("../api/client");
    listUsers.mockResolvedValue([activeUser]);
    deactivateUser.mockRejectedValue(new ApiError(401, "session expired"));
    renderUsers();

    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm deactivate/i }));

    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("notice")).not.toBeInTheDocument();
  });

  it("Admin: Add user links to the create page", async () => {
    listUsers.mockResolvedValue([]);
    renderUsers();
    await screen.findByText(/no users yet/i);
    expect(screen.getByRole("link", { name: "Add user" })).toHaveAttribute("href", "/users/new");
    expect(screen.queryByLabelText(/initial password/i)).not.toBeInTheDocument();
  });

  it("Admin: deactivated users are hidden until asked for, with a count", async () => {
    listUsers.mockResolvedValue([activeUser, { ...activeUser, id: "old", username: "gone", is_active: false }]);
    renderUsers();
    await screen.findByText("alice");
    expect(screen.queryByText("gone")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show deactivated (1)" }));
    expect(screen.getByText("gone")).toBeInTheDocument();
  });

  it("Admin: says so when every user is deactivated, and keeps the toggle", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, is_active: false }]);
    renderUsers();
    expect(await screen.findByText("No active users.")).toBeInTheDocument();
    expect(screen.getByText(/1 deactivated user is hidden.*show deactivated/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Show deactivated (1)" })).toBeInTheDocument();
  });

  it("Admin: marks the signed-in user's own row", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, id: "me", username: "root" }]);
    renderUsers();
    expect(await screen.findByText("You")).toBeInTheDocument();
  });

  it("Admin: shows a one-time success notice handed over by the create page", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers({ pathname: "/users", state: { created: "bob" } });
    expect(await screen.findByTestId("notice")).toHaveTextContent(/user bob created/i);
  });

  it("has no detectable accessibility violations", async () => {
    listUsers.mockResolvedValue([activeUser]);
    const { container } = renderUsers();
    await screen.findByText("alice");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("Admin: Deactivate needs a confirm step, and is not offered on the signed-in user's own row", async () => {
    listUsers.mockResolvedValue([activeUser, { ...activeUser, id: "me", username: "root" }]);
    renderUsers();
    await screen.findByText("alice");
    expect(screen.getAllByRole("button", { name: /^deactivate alice$/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    expect(deactivateUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(screen.getByRole("button", { name: /^deactivate alice$/i })).toBeInTheDocument();
  });

  it("Admin: Invite by email links to the invite page", async () => {
    listUsers.mockResolvedValue([]);
    renderUsers();
    expect(screen.getByRole("link", { name: /invite by email/i })).toHaveAttribute("href", "/users/invite");
  });

  it("Admin: shows the invitations empty state", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers();
    expect(await screen.findByText("No invitations. Invite someone to let them sign in with SSO.")).toBeInTheDocument();
  });

  it("Admin: lists invitations with status badges and Revoke only on pending", async () => {
    listUsers.mockResolvedValue([activeUser]);
    const base = { role: "viewer", invited_by: "root", expires_at: "2026-12-30T00:00:00Z" };
    listInvitations.mockResolvedValue([
      { ...base, id: "i1", email: "p@example.com", status: "pending" },
      { ...base, id: "i2", email: "e@example.com", status: "expired" },
      { ...base, id: "i3", email: "r@example.com", status: "revoked" },
    ]);
    renderUsers();
    expect(await screen.findByText("p@example.com")).toBeInTheDocument();
    for (const status of ["pending", "expired", "revoked"]) expect(screen.getByText(status)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /revoke invitation/i })).toHaveLength(1);
  });

  it("Admin: revoking a pending invitation calls the API and reloads", async () => {
    listUsers.mockResolvedValue([activeUser]);
    listInvitations.mockResolvedValueOnce([
      { id: "i1", email: "p@example.com", role: "viewer", invited_by: "root", expires_at: "2026-12-30T00:00:00Z", status: "pending" },
    ]);
    revokeInvitation.mockResolvedValue(undefined);
    renderUsers();
    fireEvent.click(await screen.findByRole("button", { name: /revoke invitation for p@example.com/i }));
    await waitFor(() => expect(revokeInvitation).toHaveBeenCalledWith("i1"));
    expect(await screen.findByText(/invitation for p@example.com revoked/i)).toBeInTheDocument();
  });

  it("Admin: shows an error state when invitations cannot be loaded", async () => {
    listUsers.mockResolvedValue([activeUser]);
    listInvitations.mockRejectedValue(new ApiError(0, "could not reach the server"));
    renderUsers();
    expect(await screen.findByText(/couldn.t load invitations/i)).toBeInTheDocument();
  });

  it("Admin: sets a user's email", async () => {
    listUsers.mockResolvedValue([activeUser]);
    setUserEmail.mockResolvedValue({ ...activeUser, email: "a@example.com" });
    renderUsers();
    fireEvent.click(await screen.findByRole("button", { name: /edit email for alice/i }));
    fireEvent.change(screen.getByLabelText(/email for alice/i), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /save email/i }));
    await waitFor(() => expect(setUserEmail).toHaveBeenCalledWith("user-1", "a@example.com"));
  });

  it("Admin: clears a user's email", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, email: "a@example.com" }]);
    setUserEmail.mockResolvedValue(activeUser);
    renderUsers();
    fireEvent.click(await screen.findByRole("button", { name: /edit email for alice/i }));
    fireEvent.click(screen.getByRole("button", { name: /clear email/i }));
    await waitFor(() => expect(setUserEmail).toHaveBeenCalledWith("user-1", null));
  });

  it("Admin: attaches an email rejection to the field", async () => {
    listUsers.mockResolvedValue([activeUser]);
    setUserEmail.mockRejectedValue(new ApiError(409, "email already in use"));
    renderUsers();
    fireEvent.click(await screen.findByRole("button", { name: /edit email for alice/i }));
    fireEvent.change(screen.getByLabelText(/email for alice/i), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /save email/i }));
    expect(await screen.findByText("email already in use")).toBeInTheDocument();
    expect(screen.getByLabelText(/email for alice/i)).toHaveAccessibleDescription("email already in use");
  });

  it("Admin: the confirm step is a danger action, says the consequence, and focuses Cancel", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    expect(cancel).toHaveAccessibleDescription(/signed out now and can no longer sign in/i);
    expect(screen.getByRole("button", { name: /confirm deactivate/i })).toHaveAttribute("data-intent", "danger");
  });

  it("Admin: Escape and Cancel back out and return focus to the row action", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: /^deactivate alice$/i })).toHaveFocus());
    expect(deactivateUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^deactivate alice$/i })).toHaveFocus());
  });

  it("Admin: says invitations send no email, next to the Invite by email action", async () => {
    listUsers.mockResolvedValue([]);
    renderUsers();
    expect(screen.getByRole("link", { name: /invite by email/i })).toHaveAccessibleDescription(/sends no email/i);
  });

  it("Admin: shows a muted No email and email-friendly input hints", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers();
    expect(await screen.findByText("No email")).toHaveClass("text-muted");
    fireEvent.click(screen.getByRole("button", { name: /edit email for alice/i }));
    const input = screen.getByLabelText(/email for alice/i);
    expect(input).toHaveAttribute("inputmode", "email");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("spellcheck", "false");
  });

  it("Admin: a failed deactivate shows the server reason", async () => {
    listUsers.mockResolvedValue([activeUser]);
    deactivateUser.mockRejectedValue(new ApiError(404, "user not found"));
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /^deactivate alice$/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm deactivate/i }));
    expect(await screen.findByTestId("notice")).toHaveTextContent("user not found");
  });

  it("Admin: changes a role with visible radios, focus lands on the choice and returns to the button", async () => {
    listUsers.mockResolvedValue([activeUser]);
    setUserRole.mockResolvedValue({ ...activeUser, role: "admin" });
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /change role for alice/i }));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /viewer/i })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save role" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /admin/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(setUserRole).toHaveBeenCalledWith("user-1", "admin"));
    expect(await screen.findByTestId("notice")).toHaveTextContent("alice is now an admin.");
    await waitFor(() => expect(screen.getByRole("button", { name: /change role for alice/i })).toHaveFocus());
  });

  it("Admin: the last-admin guard is explained in plain language and the editor stays open", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, role: "admin" }]);
    setUserRole.mockRejectedValue(new ApiError(409, "last_active_admin"));
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /change role for alice/i }));
    fireEvent.click(screen.getByRole("radio", { name: /viewer/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save role" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/last active admin.*another user an admin/i);
    expect(screen.getByRole("button", { name: "Save role" })).toBeInTheDocument();
  });

  it("Admin: Escape closes the role editor", async () => {
    listUsers.mockResolvedValue([activeUser]);
    renderUsers();
    await screen.findByText("alice");
    fireEvent.click(screen.getByRole("button", { name: /change role for alice/i }));
    fireEvent.keyDown(screen.getByRole("radio", { name: /viewer/i }), { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Save role" })).not.toBeInTheDocument();
  });

  it("Admin: your own row has no role change", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, id: "me", username: "root", role: "admin" }]);
    renderUsers();
    await screen.findByText("root");
    expect(screen.queryByRole("button", { name: /change role/i })).not.toBeInTheDocument();
  });

  it("Admin: reactivates a deactivated user and says they must sign in again", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, is_active: false }, { ...activeUser, id: "u2", username: "bob" }]);
    reactivateUser.mockResolvedValue({ ...activeUser });
    renderUsers();
    await screen.findByText("bob");
    expect(screen.queryByRole("button", { name: /reactivate/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /show deactivated/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reactivate alice" }));
    await waitFor(() => expect(reactivateUser).toHaveBeenCalledWith("user-1"));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/alice reactivated.*sign in again/i);
  });

  it("Admin: a failed reactivate shows the reason", async () => {
    listUsers.mockResolvedValue([{ ...activeUser, is_active: false }, { ...activeUser, id: "u2", username: "bob" }]);
    reactivateUser.mockRejectedValue(new ApiError(404, "user not found"));
    renderUsers();
    await screen.findByText("bob");
    fireEvent.click(screen.getByRole("checkbox", { name: /show deactivated/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reactivate alice" }));
    expect(await screen.findByTestId("notice")).toHaveTextContent("user not found");
  });
});
