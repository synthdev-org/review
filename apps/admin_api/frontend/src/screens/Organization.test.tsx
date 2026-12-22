// Component tests for one organization's sub-pages (US-A12, US-A13): the
// redirect, the "Organization" tab bar, repo/team lists and detail pages,
// not-found states, and the saved notice on every page.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import type { ConfigTree } from "../api/types";
import { OrganizationsScreen } from "./Config";
import { organizationRoutes } from "./organizationRoutes";

const getConfig = vi.fn();
const setConfig = vi.fn();
const getCredentials = vi.fn();

vi.mock("../api/endpoints", () => ({
  getConfig: () => getConfig(),
  setConfig: (...args: unknown[]) => setConfig(...args),
  getProductKnowledgeCredentials: () => getCredentials(),
}));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: true, handleSessionExpired: vi.fn() }),
}));

const ORG = "/config/organizations/o1";

const tree: ConfigTree = {
  platform_settings: {},
  orgs: [
    {
      id: "o1",
      name: "payments",
      scope: "org:o1",
      settings: {},
      using_platform_defaults: true,
      repos: [{ id: "r1", name: "ledger", scope: "repo:o1:r1", settings: {}, using_platform_defaults: true }],
      teams: [{ id: "t1", name: "core", scope: "team:o1:t1", settings: {}, using_platform_defaults: true }],
    },
    { id: "o2", name: "empty-org", scope: "org:o2", settings: {}, using_platform_defaults: true, repos: [], teams: [] },
  ],
};

function Where(): null {
  const { pathname } = useLocation();
  document.body.dataset.path = pathname;
  return null;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/config/organizations" element={<OrganizationsScreen />} />
        {organizationRoutes()}
      </Routes>
    </MemoryRouter>
  );
}

describe("organization pages", () => {
  beforeEach(() => {
    getConfig.mockReset();
    getConfig.mockResolvedValue(tree);
    setConfig.mockReset();
    getCredentials.mockReset();
    getCredentials.mockResolvedValue([]);
  });

  it("lists orgs as links to their own page with repository and team counts", async () => {
    renderAt("/config/organizations");
    expect(await screen.findByRole("link", { name: "payments" })).toHaveAttribute("href", ORG);
    expect(screen.getByText(/1 repository, 1 team/)).toBeInTheDocument();
  });

  it("redirects the org page to its settings page", async () => {
    renderAt(ORG);
    expect(await screen.findByRole("heading", { level: 1, name: "payments" })).toBeInTheDocument();
    await waitFor(() => expect(document.body.dataset.path).toBe(`${ORG}/settings`));
    expect(await screen.findByRole("heading", { level: 2, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Memory suppression" })).toBeInTheDocument();
  });

  it("offers a tab bar that marks the current page and moves between pages", async () => {
    renderAt(`${ORG}/settings`);
    const nav = await screen.findByRole("navigation", { name: "Organization" });
    const links = within(nav).getAllByRole("link").map((l) => l.textContent);
    expect(links).toEqual(["Settings", "Product knowledge", "Classifier", "Repositories", "Teams"]);
    expect(within(nav).getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Teams" })).not.toHaveAttribute("aria-current");

    fireEvent.click(within(nav).getByRole("link", { name: "Teams" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Teams" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Settings" })).not.toHaveAttribute("aria-current");
  });

  it("keeps Repositories current on a repository page and shows breadcrumbs back up the tree", async () => {
    renderAt(`${ORG}/repositories/r1`);
    const nav = await screen.findByRole("navigation", { name: "Organization" });
    expect(within(nav).getByRole("link", { name: "Repositories" })).toHaveAttribute("aria-current", "page");
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Organizations" })).toHaveAttribute("href", "/config/organizations");
    expect(within(crumbs).getByRole("link", { name: "payments" })).toBeInTheDocument();
    expect(within(crumbs).getByRole("link", { name: "Repositories" })).toHaveAttribute("href", `${ORG}/repositories`);
    expect(within(crumbs).getByText("ledger")).toHaveAttribute("aria-current", "page");
  });

  it("shows the product knowledge panel and the classifier panel on their own pages", async () => {
    renderAt(`${ORG}/product-knowledge`);
    expect(await screen.findByRole("heading", { level: 2, name: "Product knowledge" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Classifier" })).not.toBeInTheDocument();
  });

  it("shows the classifier panel on the classifier page", async () => {
    renderAt(`${ORG}/classifier`);
    expect(await screen.findByRole("heading", { level: 2, name: "Classifier" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Product knowledge" })).not.toBeInTheDocument();
  });

  it("lists repositories with a count, and a link opens the repository page", async () => {
    renderAt(`${ORG}/repositories`);
    expect(await screen.findByText("1 repository")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "ledger" });
    expect(link).toHaveAttribute("href", `${ORG}/repositories/r1`);
    fireEvent.click(link);
    expect(await screen.findByRole("heading", { level: 2, name: "ledger" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Memory suppression" })).toBeInTheDocument();
    const sub = screen.getByRole("navigation", { name: "Repository" });
    expect(within(sub).getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("heading", { name: "Product knowledge" })).not.toBeInTheDocument();
    fireEvent.click(within(sub).getByRole("link", { name: "Product knowledge" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Product knowledge" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Memory suppression" })).not.toBeInTheDocument();
  });

  it("lists teams with a count, and the team page has no product knowledge panel", async () => {
    renderAt(`${ORG}/teams`);
    expect(await screen.findByText("1 team")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "core" }));
    expect(await screen.findByRole("heading", { level: 2, name: "core" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Memory suppression" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Product knowledge" })).not.toBeInTheDocument();
    expect(screen.getByText(/not set per team/i)).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Teams" })).toHaveAttribute("href", `${ORG}/teams`);
  });

  it("filters a long repository list and keeps the count honest", async () => {
    const many = { ...tree, orgs: [{ ...tree.orgs[0]!, repos: ["a", "b", "c", "d", "e"].map((n) => ({ id: n, name: `repo-${n}`, scope: `repo:o1:${n}`, settings: {}, using_platform_defaults: n !== "a" })) }] };
    getConfig.mockResolvedValue(many);
    renderAt(`${ORG}/repositories`);
    expect(await screen.findByText("5 repositories")).toBeInTheDocument();
    expect(screen.getByText("Custom settings")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter repositories"), { target: { value: "repo-c" } });
    expect(screen.getByText("1 of 5 repositories")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "repo-a" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter repositories"), { target: { value: "zzz" } });
    expect(screen.getByRole("heading", { name: "No repositories match." })).toBeInTheDocument();
  });

  it("shows an empty state for an org without repositories or teams", async () => {
    renderAt("/config/organizations/o2/repositories");
    expect(await screen.findByText("No repositories connected yet.")).toBeInTheDocument();
    renderAt("/config/organizations/o2/teams");
    expect(await screen.findByText("No teams yet.")).toBeInTheDocument();
  });

  it("an unknown org id shows a not-found state with a way back", async () => {
    renderAt("/config/organizations/nope/settings");
    expect(await screen.findByRole("heading", { level: 2, name: "Organization not found." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Organizations" })).toBeInTheDocument();
  });

  it("an unknown repository or team id shows a not-found state with a way back", async () => {
    const view = renderAt(`${ORG}/repositories/nope`);
    expect(await screen.findByText("Repository not found.")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Repositories" })).toBeInTheDocument();
    view.unmount();
    renderAt(`${ORG}/teams/nope`);
    expect(await screen.findByText("Team not found.")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Teams" })).toBeInTheDocument();
  });

  it("saving a setting on a repository page shows the saved notice at that scope", async () => {
    setConfig.mockResolvedValue({});
    renderAt(`${ORG}/repositories/r1`);
    await screen.findByRole("heading", { level: 2, name: "ledger" });
    await screen.findByRole("region", { name: "Memory suppression" });
    fireEvent.click(within(screen.getByRole("region", { name: "Memory suppression" })).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(setConfig).toHaveBeenCalledWith("repo:o1:r1", "memory_suppression_enabled", { enabled: false }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/memory suppression updated for/i);
  });

  it("saving a setting on the org settings page shows the saved notice", async () => {
    setConfig.mockResolvedValue({});
    renderAt(`${ORG}/settings`);
    await screen.findByRole("heading", { level: 2, name: "Settings" });
    fireEvent.click(within(screen.getByRole("region", { name: "Memory suppression" })).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(setConfig).toHaveBeenCalledWith("org:o1", "memory_suppression_enabled", { enabled: false }));
    expect(await screen.findByTestId("notice")).toHaveTextContent(/memory suppression updated for/i);
  });

  it("keeps the saved notice when moving to another tab until it is dismissed", async () => {
    // The mocked reload returns the old tree, so the row still reads as unsaved and the guard asks.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    setConfig.mockResolvedValue({});
    renderAt(`${ORG}/settings`);
    await screen.findByRole("heading", { level: 2, name: "Settings" });
    fireEvent.click(within(screen.getByRole("region", { name: "Memory suppression" })).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByTestId("notice");
    fireEvent.click(screen.getByRole("link", { name: "Teams" }));
    await screen.findByRole("heading", { level: 2, name: "Teams" });
    expect(screen.getByTestId("notice")).toBeInTheDocument();
  });

  it("has no detectable accessibility violations on the settings and repository pages", async () => {
    const view = renderAt(`${ORG}/settings`);
    await screen.findByRole("heading", { level: 2, name: "Settings" });
    expect(await axe(view.container)).toHaveNoViolations();
    view.unmount();
    const repo = renderAt(`${ORG}/repositories/r1`);
    await screen.findByRole("heading", { level: 2, name: "ledger" });
    expect(await axe(repo.container)).toHaveNoViolations();
  });
});
