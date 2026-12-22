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

const pw = () => screen.getByLabelText(/initial password/i, { selector: "input" }) as HTMLInputElement;

function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText(/^username/i), { target: { value: "bob" } });
  fireEvent.change(pw(), { target: { value: "a-very-long-password" } });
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
    const password = pw();
    expect(password).toBeRequired();
    expect(password).toHaveAttribute("minlength", "12");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(password).toHaveAccessibleDescription(/at least 12 characters/i);
    expect(password).toHaveAccessibleDescription(/not asked to change it/i);
    const username = screen.getByLabelText(/^username/i);
    expect(username).toHaveAttribute("autocomplete", "off");
    expect(username).toHaveAttribute("autocapitalize", "none");
    expect(username).toHaveAttribute("spellcheck", "false");
    expect(username).toHaveAccessibleDescription(/up to 255 characters/i);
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
    const field = screen.getByLabelText(/^username/i);
    expect(field).toHaveAccessibleDescription(/username 'bob' already exists/);
    expect(field).toBeInvalid();
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "bobby" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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

  it("picks the role with visible radios, defaulting to Viewer, and describes each", async () => {
    createUser.mockResolvedValue({});
    renderCreate();
    expect(screen.getByRole("radio", { name: /viewer/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /admin/i })).toHaveAccessibleDescription(/manage users/i);
    expect(screen.getByRole("radio", { name: /viewer/i })).toHaveAccessibleDescription(/cannot change anything/i);
    fireEvent.click(screen.getByRole("radio", { name: /admin/i }));
    fillAndSubmit();
    await waitFor(() => expect(createUser).toHaveBeenCalledWith("bob", "a-very-long-password", "admin"));
  });

  it("Generate fills a strong 20-character password and shows it", () => {
    renderCreate();
    fireEvent.click(screen.getByRole("button", { name: /generate strong password/i }));
    const value = pw().value;
    expect(value).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(screen.getByRole("status")).toHaveTextContent(value);
    expect(screen.getByRole("status")).toHaveTextContent(/shown once/i);
  });

  it("copies the generated password, and says so when the copy fails", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderCreate();
    fireEvent.click(screen.getByRole("button", { name: /generate strong password/i }));
    fireEvent.click(screen.getByRole("button", { name: /copy password/i }));
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(pw().value);
    writeText.mockRejectedValue(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: /copy password/i }));
    expect(await screen.findByText(/copy failed/i)).toBeInTheDocument();
  });

  it("offers the SSO invitation as a sibling tab", () => {
    renderCreate();
    expect(screen.getByRole("link", { name: /invite with sso/i })).toHaveAttribute("href", "/users/invite");
  });

  it("show/hide reveals the typed password", () => {
    renderCreate();
    fireEvent.click(screen.getByRole("button", { name: /show initial password/i }));
    expect(pw()).toHaveAttribute("type", "text");
  });

  it("a password rejection attaches to the password field and focuses it", async () => {
    createUser.mockRejectedValue(new ApiError(422, "password must be at least 12 characters"));
    renderCreate();
    fillAndSubmit();
    const field = await screen.findByLabelText(/initial password/i, { selector: "input" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(/password must be at least 12 characters/);
    expect(field).toBeInvalid();
  });

  it("keeps fields editable-looking while saving: read-only and aria-busy, not disabled", async () => {
    createUser.mockReturnValue(new Promise(() => {}));
    const { container } = renderCreate();
    fillAndSubmit();
    const username = screen.getByLabelText(/^username/i);
    await waitFor(() => expect(username).toHaveAttribute("readonly"));
    expect(username).toBeEnabled();
    expect(container.querySelector("form")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: /creating/i })).toBeDisabled();
  });

  it("offline shows the unreachable message", async () => {
    createUser.mockRejectedValue(new ApiError(0, "could not reach the server"));
    renderCreate();
    fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t reach the server/i);
  });
});
