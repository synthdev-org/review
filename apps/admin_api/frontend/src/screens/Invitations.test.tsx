import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { Invitation } from "../api/types";
import { InvitationsScreen } from "./Invitations";

const listInvitations = vi.fn();
const revokeInvitation = vi.fn();
vi.mock("../api/endpoints", () => ({
  listInvitations: (...a: unknown[]) => listInvitations(...a),
  revokeInvitation: (...a: unknown[]) => revokeInvitation(...a),
}));

let mockIsAdmin = true;
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: vi.fn() }),
}));

const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
const past = new Date(Date.now() - 2 * 86_400_000).toISOString();
const pending: Invitation = { id: "i1", email: "p@example.com", role: "viewer", invited_by: "root", expires_at: future, status: "pending" };
const expired: Invitation = { id: "i2", email: "e@example.com", role: "admin", invited_by: "root", expires_at: past, status: "expired" };

function renderPage() {
  return render(<MemoryRouter><InvitationsScreen /></MemoryRouter>);
}

describe("InvitationsScreen", () => {
  beforeEach(() => {
    listInvitations.mockReset();
    revokeInvitation.mockReset();
    listInvitations.mockResolvedValue([pending, expired]);
    mockIsAdmin = true;
  });

  it("Viewer: not available, no request", async () => {
    mockIsAdmin = false;
    renderPage();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    await waitFor(() => expect(listInvitations).not.toHaveBeenCalled());
  });

  it("shows pending by default with relative dates and the exact date as a tooltip", async () => {
    renderPage();
    expect(await screen.findByText("p@example.com")).toBeInTheDocument();
    expect(screen.queryByText("e@example.com")).not.toBeInTheDocument();
    const time = screen.getByText(/in 3 days/i);
    expect(time).toHaveAttribute("title");
    expect(time).toHaveAttribute("datetime", future);
  });

  it("filters by status", async () => {
    renderPage();
    await screen.findByText("p@example.com");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "expired" } });
    expect(screen.getByText("e@example.com")).toBeInTheDocument();
    expect(screen.getByText(/2 days ago/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /revoke/i })).not.toBeInTheDocument();
  });

  it("shows an empty state with an invite action", async () => {
    listInvitations.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No invitations yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Invite with SSO" })[0]).toHaveAttribute("href", "/users/invite");
  });

  it("shows an error with retry", async () => {
    listInvitations.mockRejectedValue(new ApiError(500, "db down"));
    renderPage();
    expect(await screen.findByText("db down")).toBeInTheDocument();
  });

  it("revokes only after confirming", async () => {
    revokeInvitation.mockResolvedValue({});
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /revoke invitation for p@example.com/i }));
    expect(revokeInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke invitation" }));
    await waitFor(() => expect(revokeInvitation).toHaveBeenCalledWith("i1"));
    expect(await screen.findByText(/invitation for p@example.com revoked/i)).toBeInTheDocument();
  });

  it("cancelling keeps the invitation, and a failure shows the reason", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /revoke invitation/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(revokeInvitation).not.toHaveBeenCalled();
    revokeInvitation.mockRejectedValue(new ApiError(409, "already accepted"));
    fireEvent.click(screen.getByRole("button", { name: /revoke invitation/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke invitation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already accepted");
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderPage();
    await screen.findByText("p@example.com");
    expect(await axe(container)).toHaveNoViolations();
  });
});
