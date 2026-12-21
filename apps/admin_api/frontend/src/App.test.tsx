import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("./api/endpoints", () => ({
  getSession,
  getOidcConfig: vi.fn().mockResolvedValue({ enabled: false }),
  getStats: vi.fn().mockReturnValue(new Promise(() => undefined)),
  listUsers: vi.fn().mockResolvedValue([]),
  listInvitations: vi.fn().mockResolvedValue([]),
}));
beforeEach(() => { getSession.mockReset(); getSession.mockReturnValue(new Promise(() => undefined)); });

describe("App", () => {
  it("sets a distinct document title per route", () => {
    render(<MemoryRouter initialEntries={["/login"]}><App /></MemoryRouter>);
    expect(document.title).toBe("Sign in - review Admin");
  });
});

describe("App organization page titles", () => {
  it.each([
    ["/config/organizations/o1/teams", "Teams - review Admin"],
    ["/config/organizations/o1/repositories/r1", "Repositories - review Admin"],
    ["/config/organizations/o1/settings", "Organization settings - review Admin"],
  ])("titles %s", (path, title) => {
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    expect(document.title).toBe(title);
  });
});

describe("App routing", () => {
  const signedIn = { username: "ann", role: "admin", must_change_password: false };

  it("shows a Page not found screen with a link home instead of redirecting", async () => {
    getSession.mockResolvedValue(signedIn);
    render(<MemoryRouter initialEntries={["/nope"]}><App /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to the dashboard/i })).toHaveAttribute("href", "/dashboard");
    expect(document.title).toBe("Page not found - review Admin");
  });

  it("redirects / to the Dashboard inside the shared layout", async () => {
    getSession.mockResolvedValue(signedIn);
    render(<MemoryRouter initialEntries={["/"]}><App /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Primary" })).toBeInTheDocument();
  });

  it("keeps the sidebar mounted across navigation", async () => {
    getSession.mockResolvedValue(signedIn);
    render(<MemoryRouter initialEntries={["/dashboard"]}><App /></MemoryRouter>);
    const nav = await screen.findByRole("navigation", { name: "Primary" });
    fireEvent.click(screen.getByRole("link", { name: "Users" }));
    expect(await screen.findByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Primary" })).toBe(nav);
  });

  it("sends a signed-out visitor to sign in", async () => {
    getSession.mockRejectedValue(new (await import("./api/client")).ApiError(401, "no"));
    render(<MemoryRouter initialEntries={["/nope"]}><App /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("shows a softened session error with a way out", async () => {
    getSession.mockRejectedValue(new Error("net"));
    render(<MemoryRouter initialEntries={["/dashboard"]}><App /></MemoryRouter>);
    expect(await screen.findByText("We could not confirm your session")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/login");
  });
});
