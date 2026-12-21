// The persistent nav hides the Admin-only "Users" link entirely for a
// Viewer session — apps/admin_api/user_routes.py gates every route in
// that module (including the list read) behind require_admin_role, so
// there is nothing for a Viewer to usefully reach there.
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { Layout } from "./Layout";

const mockUseAuth = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

describe("Layout", () => {
  it("Admin: shows the Users nav link", () => {
    mockUseAuth.mockReturnValue({
      username: "root-admin",
      role: "admin",
      isAdmin: true,
      logout: vi.fn(),
    });
    render(
      <MemoryRouter>
        <Layout>
          <div />
        </Layout>
      </MemoryRouter>
    );
    expect(screen.getByRole("link", { name: /users/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /single sign-on/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /architecture rules/i })).toHaveAttribute(
      "href",
      "/architecture-rules"
    );
  });

  it("Viewer: hides the Users nav link entirely", () => {
    mockUseAuth.mockReturnValue({
      username: "read-only",
      role: "viewer",
      isAdmin: false,
      logout: vi.fn(),
    });
    render(
      <MemoryRouter>
        <Layout>
          <div />
        </Layout>
      </MemoryRouter>
    );
    expect(screen.queryByRole("link", { name: /users/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /single sign-on/i })).not.toBeInTheDocument();
    // Read-only screens remain reachable.
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeInTheDocument();
  });

  it("groups links under Review, Configuration and Administration for an admin", () => {
    mockUseAuth.mockReturnValue({ username: "a", role: "admin", isAdmin: true, logout: vi.fn() });
    render(<MemoryRouter><Layout><div /></Layout></MemoryRouter>);
    const expected: Record<string, [string, string][]> = {
      Review: [["Dashboard", "/dashboard"], ["Memory review", "/memory"], ["Architecture rules", "/architecture-rules"]],
      Configuration: [["Platform settings", "/config/platform"], ["Organizations", "/config/organizations"], ["Model routing", "/model-routing"]],
      Administration: [["Users", "/users"], ["Single sign-on", "/sso"]],
    };
    for (const [group, links] of Object.entries(expected)) {
      const list = within(screen.getByRole("navigation", { name: "Primary" })).getByRole("list", { name: group });
      const items = within(list).getAllByRole("link");
      expect(items.map((l) => [l.textContent, l.getAttribute("href")])).toEqual(links);
    }
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("Viewer: omits the Administration group", () => {
    mockUseAuth.mockReturnValue({ username: "v", role: "viewer", isAdmin: false, logout: vi.fn() });
    render(<MemoryRouter><Layout><div /></Layout></MemoryRouter>);
    expect(screen.getByRole("list", { name: "Review" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Configuration" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Administration" })).not.toBeInTheDocument();
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
  });

  it("keeps Organizations current on nested paths", () => {
    mockUseAuth.mockReturnValue({ username: "a", role: "admin", isAdmin: true, logout: vi.fn() });
    render(<MemoryRouter initialEntries={["/config/organizations/abc"]}><Layout><div /></Layout></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Organizations" })).toHaveAttribute("aria-current", "page");
  });

  it("has no detectable accessibility violations", async () => {
    mockUseAuth.mockReturnValue({
      username: "root-admin",
      role: "admin",
      isAdmin: true,
      logout: vi.fn(),
    });
    const { container } = render(
      <MemoryRouter>
        <Layout>
          <div />
        </Layout>
      </MemoryRouter>
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
