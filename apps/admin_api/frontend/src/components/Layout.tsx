import type { JSX } from "react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";

const navLink =
  "flex min-h-11 items-center px-0.5 text-muted no-underline aria-[current=page]:text-primary aria-[current=page]:font-bold aria-[current=page]:underline";

// The persistent navigation element the PRD's UX & Design section calls
// for ("Each screen is reachable from a persistent navigation element;
// there is no forced linear wizard"). The "Users" link is hidden entirely
// for a Viewer session (not just disabled) — apps/admin_api/user_routes.py
// gates *every* route in that module, including the list read, behind
// `require_admin_role`, so a Viewer can't use that screen at all, unlike
// every other screen here where Viewers retain read access.
export function Layout({ children }: { children: ReactNode }): JSX.Element {
  const { username, role, isAdmin, logout } = useAuth();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  // A route change replaces the content without a page load: move focus to
  // the new content so keyboard and screen-reader users are not left on the nav.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    main.current?.focus();
  }, [pathname]);
  const groups = [
    { id: "nav-review", label: "Review", links: [["/dashboard", "Dashboard"], ["/memory", "Memory review"], ["/architecture-rules", "Architecture rules"]] },
    { id: "nav-config", label: "Configuration", links: [["/config/platform", "Platform settings"], ["/config/organizations", "Organizations"], ["/model-routing", "Model routing"]] },
    ...(isAdmin ? [{ id: "nav-admin", label: "Administration", links: [["/users", "Users"], ["/sso", "Single sign-on"]] }] : []),
  ];

  return (
    <div className="flex min-h-screen narrow:flex-col">
      <a className="sr-only focus:not-sr-only focus:absolute focus:top-0 focus:left-0 focus:z-10 focus:bg-primary focus:text-canvas focus:px-4 focus:py-2" href="#main-content">
        Skip to main content
      </a>
      <header className="sticky top-0 flex h-screen w-56 shrink-0 flex-col self-start overflow-y-auto narrow:static narrow:h-auto gap-6 border-r border-border bg-surface px-4 py-6 narrow:w-auto narrow:border-r-0 narrow:border-b narrow:gap-3 narrow:py-3">
        <Link to="/dashboard" className="px-0.5 text-lg font-semibold text-foreground no-underline">Review</Link>
        <nav aria-label="Primary" className="flex flex-col gap-4 narrow:flex-row narrow:flex-wrap narrow:gap-x-6">
          {groups.map((group) => (
            <div key={group.label}>
              <span id={group.id} className="px-0.5 text-xs font-semibold uppercase tracking-wide text-muted">
                {group.label}
              </span>
              <ul aria-labelledby={group.id} className="mt-1 flex flex-col gap-1 narrow:flex-row narrow:flex-wrap narrow:gap-4">
                {group.links.map(([to, name]) => (
                  <li key={to}>
                    <NavLink className={navLink} to={to}>{name}</NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col items-start gap-3 narrow:mt-0">
          <span className="px-0.5">
            {username} <span className="ds-badge" data-intent="neutral">{role}</span>
          </span>
          <button className="ds-button" data-intent="ghost" type="button" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <main id="main-content" ref={main} tabIndex={-1} className="min-w-0 focus:outline-none">{children}</main>
    </div>
  );
}
