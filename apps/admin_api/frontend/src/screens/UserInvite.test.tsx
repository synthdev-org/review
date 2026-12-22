import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import { UserInviteScreen } from "./UserInvite";

const createInvitation = vi.fn();
const getSsoConfig = vi.fn();
vi.mock("../api/endpoints", () => ({
  createInvitation: (...a: unknown[]) => createInvitation(...a),
  getSsoConfig: (...a: unknown[]) => getSsoConfig(...a),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: (...a: unknown[]) => handleSessionExpired(...a) }),
}));

function renderInvite() {
  return render(<MemoryRouter><UserInviteScreen /></MemoryRouter>);
}

function submit(email = "bob@example.com") {
  fireEvent.change(screen.getByLabelText(/^email/i), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: /send invitation/i }));
}

describe("UserInviteScreen", () => {
  beforeEach(() => {
    createInvitation.mockReset();
    getSsoConfig.mockReset();
    getSsoConfig.mockResolvedValue({ enabled: true });
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("Viewer: sees a not-available message and no form", () => {
    mockIsAdmin = false;
    renderInvite();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).not.toBeInTheDocument();
  });

  it("sends the invitation and says no email was sent", async () => {
    createInvitation.mockResolvedValue({});
    renderInvite();
    fireEvent.click(screen.getByRole("radio", { name: /admin/i }));
    submit();
    await waitFor(() => expect(createInvitation).toHaveBeenCalledWith("bob@example.com", "admin"));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(/no email was sent/i);
    expect(status).toHaveTextContent(/sign in with sso/i);
  });

  it("attaches a server rejection to the email field and focuses it", async () => {
    createInvitation.mockRejectedValue(new ApiError(409, "user already exists"));
    renderInvite();
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("user already exists");
    const field = screen.getByLabelText(/^email/i);
    expect(field).toHaveAccessibleDescription(/user already exists/);
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(/check invitations for a pending one/i);
  });

  it("shows a distinct unreachable message and keeps the entered values", async () => {
    createInvitation.mockRejectedValue(new ApiError(0, "could not reach the server"));
    renderInvite();
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t reach the server/i);
    expect(screen.getByLabelText(/^email/i)).toHaveValue("bob@example.com");
  });

  it("a 401 routes back to login", async () => {
    createInvitation.mockRejectedValue(new ApiError(401, "session expired"));
    renderInvite();
    submit();
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderInvite();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("Cancel goes back to the users list", () => {
    render(
      <MemoryRouter initialEntries={["/users/invite"]}>
        <Routes>
          <Route path="/users/invite" element={<UserInviteScreen />} />
          <Route path="/users" element={<p>Users list</p>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: /cancel/i }));
    expect(screen.getByText("Users list")).toBeInTheDocument();
  });

  it("says up front that no email is sent, and Viewer is the default role", () => {
    renderInvite();
    expect(screen.getByText(/no email is sent/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /viewer/i })).toBeChecked();
  });

  it("clears the success message when typing again, and links to the invitations", async () => {
    createInvitation.mockResolvedValue({});
    renderInvite();
    submit();
    expect(await screen.findByRole("link", { name: /view invitations/i })).toHaveAttribute("href", "/users/invitations");
    fireEvent.change(screen.getByLabelText(/^email/i), { target: { value: "c@example.com" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the field read-only (not disabled) and the form busy while sending", async () => {
    createInvitation.mockReturnValue(new Promise(() => {}));
    const { container } = renderInvite();
    submit();
    const field = screen.getByLabelText(/^email/i);
    await waitFor(() => expect(field).toHaveAttribute("readonly"));
    expect(field).toBeEnabled();
    expect(container.querySelector("form")).toHaveAttribute("aria-busy", "true");
  });

  it("warns with a link to SSO setup when SSO is off", async () => {
    getSsoConfig.mockResolvedValue({ enabled: false });
    renderInvite();
    expect(await screen.findByRole("link", { name: /set up sso/i })).toHaveAttribute("href", "/sso");
  });

  it("says so when the SSO status cannot be read", async () => {
    getSsoConfig.mockRejectedValue(new ApiError(500, "boom"));
    renderInvite();
    expect(await screen.findByText(/couldn.t check whether sso is turned on/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /set up sso/i })).not.toBeInTheDocument();
  });
});
