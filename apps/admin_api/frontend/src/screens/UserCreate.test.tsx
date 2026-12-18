import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import { UserCreateScreen } from "./UserCreate";

const createUser = vi.fn();
vi.mock("../api/endpoints", () => ({ createUser: (...args: unknown[]) => createUser(...args) }));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args) }),
}));

function UsersStub() {
  const { state } = useLocation();
  return <div>users list {JSON.stringify(state)}</div>;
}

function renderCreate() {
  return render(
    <MemoryRouter initialEntries={["/users/new"]}>
      <Routes>
        <Route path="/users/new" element={<UserCreateScreen />} />
        <Route path="/users" element={<UsersStub />} />
      </Routes>
    </MemoryRouter>
  );
}

function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText(/^username/i), { target: { value: "bob" } });
  fireEvent.change(screen.getByLabelText(/initial password/i), { target: { value: "a-very-long-password" } });
  fireEvent.click(screen.getByRole("button", { name: /^create user$/i }));
}

describe("UserCreateScreen", () => {
  beforeEach(() => {
    createUser.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("Viewer: sees a not-available message and no form", () => {
    mockIsAdmin = false;
    renderCreate();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/initial password/i)).not.toBeInTheDocument();
  });

  it("declares the server's 12-character minimum and explains it", () => {
    // jsdom ignores `minlength` validation, so assert the attribute a real browser enforces,
    // and that the hint text is attached to the field.
    renderCreate();
    const password = screen.getByLabelText(/initial password/i);
    expect(password).toBeRequired();
    expect(password).toHaveAttribute("minlength", "12");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(password).toHaveAccessibleDescription(/at least 12 characters/i);
    expect(screen.getByLabelText(/^username/i)).toHaveAttribute("autocomplete", "off");
  });

  it("creates the user and returns to the list with the name for the success notice", async () => {
    createUser.mockResolvedValue({});
    renderCreate();
    fillAndSubmit();
    await waitFor(() => expect(createUser).toHaveBeenCalledWith("bob", "a-very-long-password", "viewer"));
    expect(await screen.findByText(/users list/)).toHaveTextContent('{"created":"bob"}');
  });

  it("shows the server's reason and stays on the form when creation fails", async () => {
    createUser.mockRejectedValue(new ApiError(409, "username 'bob' already exists"));
    renderCreate();
    fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent("username 'bob' already exists");
    expect(screen.getByRole("button", { name: /^create user$/i })).toBeEnabled();
  });

  it("a 401 mid-create routes back to login instead of showing a generic error", async () => {
    createUser.mockRejectedValue(new ApiError(401, "session expired"));
    renderCreate();
    fillAndSubmit();
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = renderCreate();
    expect(await axe(container)).toHaveNoViolations();
  });
});
