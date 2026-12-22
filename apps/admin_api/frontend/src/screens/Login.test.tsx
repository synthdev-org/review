// Component tests for the Login screen — loading (submitting), error
// (invalid credentials / rate-limited), and success (redirect) states.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import * as endpoints from "../api/endpoints";
import { LoginScreen } from "./Login";

const mockUseAuth = vi.fn();

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("../api/endpoints", () => ({
  getOidcConfig: vi.fn(),
}));

function renderLogin(url = "/login") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <LoginScreen />
    </MemoryRouter>
  );
}

describe("LoginScreen", () => {
  beforeEach(() => {
    mockUseAuth.mockReset();
    vi.mocked(endpoints.getOidcConfig).mockResolvedValue({ enabled: false });
  });

  it("shows the first sign-in help openly, with the setting names collapsed", () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    renderLogin();
    expect(screen.getByRole("heading", { name: "Sign in to Review" })).toBeInTheDocument();
    expect(screen.getByText(/bootstrap username and password/i)).toBeVisible();
    expect(screen.getByText(/where do i find the bootstrap credentials/i).closest("details")).not.toHaveAttribute("open");
  });

  it("lets the user show the password and separates SSO with an or divider", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    vi.mocked(endpoints.getOidcConfig).mockResolvedValue({ enabled: true });
    renderLogin();
    const password = screen.getByLabelText(/^password$/i);
    expect(password).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    await screen.findByRole("link", { name: /sign in with sso/i });
    expect(screen.getByText("or")).toBeInTheDocument();
  });

  it("shows the SSO link only when the server reports OIDC enabled", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    vi.mocked(endpoints.getOidcConfig).mockResolvedValue({ enabled: true });
    renderLogin();

    const link = await screen.findByRole("link", { name: /sign in with sso/i });
    expect(link).toHaveAttribute("href", "/api/v1/auth/oidc/login");
  });

  it("hides the SSO link when the OIDC lookup fails", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    vi.mocked(endpoints.getOidcConfig).mockRejectedValue(new ApiError(500, "boom"));
    renderLogin();

    await waitFor(() => expect(endpoints.getOidcConfig).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: /sign in with sso/i })).toBeNull();
  });

  it("shows a generic error after a failed SSO round trip", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    renderLogin("/login?error=sso_failed");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/sign-in didn.t complete/i);
    expect(alert).toHaveFocus();
  });

  it("tells an uninvited person to ask an admin", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    renderLogin("/login?error=not_invited");

    expect(await screen.findByRole("alert")).toHaveTextContent(/not invited yet/i);
  });

  it("shows a submitting (loading) state while the login request is in flight", async () => {
    let resolveLogin: () => void = () => {};
    const loginPromise = new Promise<void>((resolve) => {
      resolveLogin = resolve;
    });
    mockUseAuth.mockReturnValue({
      status: "unauthenticated",
      login: vi.fn().mockReturnValue(loginPromise),
    });
    renderLogin();

    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "hunter2hunter2" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("button", { name: /signing in/i })).toHaveAttribute("aria-disabled", "true");
    resolveLogin();
  });

  it("keeps focus on the form and moves it to the error after a failed login", async () => {
    mockUseAuth.mockReturnValue({
      status: "unauthenticated",
      login: vi.fn().mockRejectedValue(new ApiError(401, "invalid username or password")),
    });
    renderLogin();
    const password = screen.getByLabelText(/^password$/i);
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "alice" } });
    fireEvent.change(password, { target: { value: "wrong-password" } });
    fireEvent.submit(password.closest("form")!);
    await screen.findByRole("alert");
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/username/i)).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-describedby", "login-error");
    expect(screen.getByLabelText(/username/i)).toHaveAttribute("aria-describedby", "login-error");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.change(password, { target: { value: "x" } });
    expect(password).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains an expired session", () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn(), sessionExpired: true });
    renderLogin();
    const note = screen.getByText(/your session expired/i);
    expect(note).toHaveAttribute("role", "status");
    expect(note).not.toHaveClass("text-danger");
  });

  it("shows a distinct error state on invalid credentials, with no username-existence detail", async () => {
    mockUseAuth.mockReturnValue({
      status: "unauthenticated",
      login: vi.fn().mockRejectedValue(new ApiError(401, "invalid username or password")),
    });
    renderLogin();

    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not sign in. Check your username and password, or ask an admin.");
  });

  it("shows a distinct rate-limit message on 429", async () => {
    mockUseAuth.mockReturnValue({
      status: "unauthenticated",
      login: vi.fn().mockRejectedValue(new ApiError(429, "too many login attempts")),
    });
    renderLogin();

    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "hunter2hunter2" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/too many sign-in attempts.*15 minutes/i);
  });

  it("counts down a Retry-After wait and blocks submitting meanwhile", async () => {
    const login = vi.fn().mockRejectedValue(new ApiError(429, "too many login attempts", 2));
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login });
    renderLogin();
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "hunter2hunter2" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 2 seconds.");
    const button = screen.getByRole("button", { name: "Try again in 2s" });
    fireEvent.click(button);
    expect(login).toHaveBeenCalledTimes(1);
    fireEvent.submit(button.closest("form")!);
    expect(screen.getByRole("status")).toHaveTextContent(/please wait/i);
    expect(login).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Try again in 1s" }, { timeout: 2000 })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Sign in" }, { timeout: 3000 })).toBeInTheDocument();
  });

  it("redirects once the session becomes authenticated (success)", async () => {
    mockUseAuth.mockReturnValue({ status: "authenticated", login: vi.fn() });
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <LoginScreen />
        <div data-testid="elsewhere" />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /sign in/i })).not.toBeInTheDocument();
    });
  });

  it("has no detectable accessibility violations", async () => {
    mockUseAuth.mockReturnValue({ status: "unauthenticated", login: vi.fn() });
    const { container } = renderLogin();
    expect(await axe(container)).toHaveNoViolations();
  });
});
