import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import { UserInviteScreen } from "./UserInvite";

const createInvitation = vi.fn();
vi.mock("../api/endpoints", () => ({ createInvitation: (...a: unknown[]) => createInvitation(...a) }));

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
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: "admin" } });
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
    expect(field).toHaveAccessibleDescription("user already exists");
    expect(field).toHaveFocus();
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
});
