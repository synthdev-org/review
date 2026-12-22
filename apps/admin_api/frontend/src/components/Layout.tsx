import type { JSX } from "react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";

const navLink =
  "flex min-h-11 items-center px-0.5 text-muted no-underline aria-[current=page]:text-primary aria-[current=page]:font-bold aria-[current=page]:underline";

// Focus follows a top-level page change, not a tab or sub-route switch inside one:
// /config/organizations/:id is its own page, every other section is keyed by 2 segments.
function pageKey(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts.slice(0, parts[0] === "config" && parts[1] === "organizations" ? 3 : 2).join("/");
}

// The persistent navigation the PRD's UX & Design section calls for. The
// admin-only links are hidden entirely for a Viewer session, and a Viewer sees
// a read-only cue in the account block.
export function Layout({ children }: { children: ReactNode }): JSX.Element {
  const { username, role, isAdmin, logout } = useAuth();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const lastPage = useRef(pageKey(pathname));
  const [menuOpen, setMenuOpen] = useState(false);
  // A route change replaces the content without a page load: move focus to the
  // new page's heading so keyboard and screen-reader users are not left on the nav.
  useEffect(() => {
    setMenuOpen(false);
    const key = pageKey(pathname);
    if (key === lastPage.current) return;
    lastPage.current = key;
    const target = main.current?.querySelector<HTMLElement>("h1") ?? main.current;
    target?.setAttribute("tabindex", "-1");
    target?.focus();
  }, [pathname]);
  const groups = [
    { id: "nav-overview", label: "Overview", links: [["/dashboard", "Dashboard"]] },
    { id: "nav-work", label: "Review work", links: [["/memory", "Memory queue"]] },
    {
      id: "nav-config",
      label: "Configuration",
      links: [["/config/platform", "Platform settings"], ["/model-routing", "Model routing"], ["/rules", "Architecture rules"], ...(isAdmin ? [["/sso", "Single sign-on"]] : [])],
    },
    { id: "nav-orgs", label: "Organizations", links: [["/config/organizations", "Organizations"]] },
    ...(isAdmin ? [{ id: "nav-admin", label: "Administration", links: [["/users", "Users"], ["/users/invitations", "Invitations"]] }] : []),
  ];

  return (
    <div className="flex min-h-screen narrow:flex-col">
      <a className="sr-only focus:not-sr-only focus:absolute focus:top-0 focus:left-0 focus:z-10 focus:bg-primary focus:text-canvas focus:px-4 focus:py-2" href="#main-content">
        Skip to main content
      </a>
      <header className="sticky top-0 flex h-screen w-56 shrink-0 flex-col self-start overflow-y-auto narrow:static narrow:h-auto gap-6 border-r border-border bg-surface px-4 py-6 rail:w-44 rail:px-2 narrow:w-auto narrow:border-r-0 narrow:border-b narrow:gap-3 narrow:py-3">
        <div className="flex items-center justify-between gap-2">
          <Link to="/dashboard" className="px-0.5 text-lg font-semibold text-foreground no-underline">Review</Link>
          <button
            type="button"
            className="ds-button hidden narrow:inline-flex"
            data-intent="secondary"
            aria-expanded={menuOpen}
            aria-controls="primary-nav"
            onClick={() => { setMenuOpen((o) => !o); }}
          >
            Menu
          </button>
        </div>
        <div id="primary-nav" className={`flex flex-1 flex-col gap-6 narrow:gap-3 ${menuOpen ? "" : "narrow:hidden"}`}>
          <nav aria-label="Primary" className="flex flex-col gap-4">
            {groups.map((group) => (
              <div key={group.label}>
                <span id={group.id} className="px-0.5 text-xs font-semibold uppercase tracking-wide text-muted">
                  {group.label}
                </span>
                <ul aria-labelledby={group.id} className="mt-1 flex flex-col gap-1">
                  {group.links.map(([to, name]) => (
                    <li key={to}>
                      <NavLink className={navLink} to={to} end={to === "/users"}>{name}</NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div role="group" aria-label="Account" className="mt-auto flex flex-col items-start gap-2 border-t border-border pt-4">
            <span className="px-0.5 [overflow-wrap:anywhere]">{username}</span>
            <span className="ds-badge" data-intent={isAdmin ? "info" : "neutral"}>{role}</span>
            {!isAdmin && <span className="px-0.5 text-sm text-muted">Read-only access</span>}
            <button className="ds-button" data-intent="secondary" type="button" onClick={() => void logout()}>
              Log out
            </button>
          </div>
        </div>
      </header>
      <main id="main-content" ref={main} tabIndex={-1} className="min-w-0 focus:outline-none">{children}</main>
    </div>
  );
}
