// The Users list is read-only: search, status filter, links to the detail page. Admin-only.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { AdminUser } from "../api/types";
import { UsersScreen } from "./Users";

const listUsers = vi.fn();
vi.mock("../api/endpoints", () => ({ listUsers: (...a: unknown[]) => listUsers(...a) }));

let mockIsAdmin = true;
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, username: "root", handleSessionExpired: vi.fn() }),
}));

const base = { created_at: "2026-09-30T00:00:00Z", updated_at: "2026-09-30T00:00:00Z" };
const alice: AdminUser = { ...base, id: "u1", username: "alice", role: "viewer", is_active: true, email: "alice@example.com" };
const root: AdminUser = { ...base, id: "u0", username: "root", role: "admin", is_active: true };
const gone: AdminUser = { ...base, id: "u2", username: "gone", role: "viewer", is_active: false };

function renderUsers(entry: string | { pathname: string; state: unknown } = "/users") {
  return render(<MemoryRouter initialEntries={[entry]}><UsersScreen /></MemoryRouter>);
}

describe("UsersScreen", () => {
  beforeEach(() => {
    listUsers.mockReset();
    mockIsAdmin = true;
  });

  it("Viewer: sees a not-available message and never calls the list API", async () => {
    mockIsAdmin = false;
    renderUsers();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    await waitFor(() => expect(listUsers).not.toHaveBeenCalled());
  });

  it("shows loading, empty (with an Add user action) and error states", async () => {
    listUsers.mockReturnValueOnce(new Promise(() => {}));
    const { unmount } = renderUsers();
    expect(screen.getByText(/loading users/i)).toBeInTheDocument();
    unmount();
    listUsers.mockResolvedValueOnce([]);
    const second = renderUsers();
    expect(await screen.findByText(/no users yet/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Add user" }).length).toBeGreaterThan(1);
    second.unmount();
    listUsers.mockRejectedValueOnce(new ApiError(500, "db down"));
    renderUsers();
    expect(await screen.findByText("db down")).toBeInTheDocument();
  });

  it("lists active users by default, with role and status badges and links to each user", async () => {
    listUsers.mockResolvedValue([alice, root, gone]);
    renderUsers();
    expect(await screen.findByRole("link", { name: "alice" })).toHaveAttribute("href", "/users/u1");
    expect(screen.queryByRole("link", { name: "gone" })).not.toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.getByText("2 of 3 users")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /deactivate|change role|edit/i })).not.toBeInTheDocument();
  });

  it("filters by status and by search text, and can reset", async () => {
    listUsers.mockResolvedValue([alice, root, gone]);
    renderUsers();
    await screen.findByRole("link", { name: "alice" });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "deactivated" } });
    expect(screen.getByRole("link", { name: "gone" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "alice" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "ALICE@" } });
    expect(screen.getByRole("link", { name: "alice" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "root" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "zzz" } });
    fireEvent.click(screen.getByRole("button", { name: /show all users/i }));
    expect(screen.getByRole("link", { name: "gone" })).toBeInTheDocument();
  });

  it("shows a success notice handed over by another page, once", async () => {
    listUsers.mockResolvedValue([alice]);
    renderUsers({ pathname: "/users", state: { created: "bob" } });
    expect(await screen.findByText(/user bob created/i)).toBeInTheDocument();
  });

  it("links to Invitations and SSO invite", async () => {
    listUsers.mockResolvedValue([alice]);
    renderUsers();
    expect(await screen.findByRole("link", { name: "Invitations" })).toHaveAttribute("href", "/users/invitations");
    expect(screen.getByRole("link", { name: "Invite with SSO" })).toHaveAttribute("href", "/users/invite");
  });

  it("has no detectable accessibility violations", async () => {
    listUsers.mockResolvedValue([alice, root]);
    const { container } = renderUsers();
    await screen.findByRole("link", { name: "alice" });
    expect(await axe(container)).toHaveNoViolations();
  });
});
