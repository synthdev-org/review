import type { JSX } from "react";
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";

const navLink =
  "inline-flex min-h-11 items-center px-0.5 text-muted no-underline aria-[current=page]:text-primary aria-[current=page]:font-bold aria-[current=page]:underline";

// The persistent navigation element the PRD's UX & Design section calls
// for ("Each screen is reachable from a persistent navigation element;
// there is no forced linear wizard"). The "Users" link is hidden entirely
// for a Viewer session (not just disabled) — apps/admin_api/user_routes.py
// gates *every* route in that module, including the list read, behind
// `require_admin_role`, so a Viewer can't use that screen at all, unlike
// every other screen here where Viewers retain read access.
export function Layout({ children }: { children: ReactNode }): JSX.Element {
  const { username, role, isAdmin, logout } = useAuth();

  return (
    <div className="flex min-h-screen flex-col">
      <a className="sr-only focus:not-sr-only focus:absolute focus:top-0 focus:left-0 focus:z-10 focus:bg-primary focus:text-canvas focus:px-4 focus:py-2" href="#main-content">
        Skip to main content
      </a>
      <header className="flex flex-wrap items-center gap-6 border-b border-border bg-surface px-6 py-3 narrow:flex-col narrow:items-start narrow:gap-3 narrow:px-4">
        <span className="font-semibold">review Admin</span>
        <nav aria-label="Primary">
          <ul className="flex flex-wrap gap-4">
            <li>
              <NavLink className={navLink} to="/dashboard">Dashboard</NavLink>
            </li>
            <li>
              <NavLink className={navLink} to="/memory">Memory review</NavLink>
            </li>
            <li>
              <NavLink className={navLink} to="/config">Configuration</NavLink>
            </li>
            <li>
              <NavLink className={navLink} to="/model-routing">Model routing</NavLink>
            </li>
            {isAdmin && (
              <li>
                <NavLink className={navLink} to="/users">Users</NavLink>
              </li>
            )}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-3 narrow:ml-0">
          <span>
            {username} <span className="ds-badge" data-intent="neutral">{role}</span>
          </span>
          <button className="ds-button" data-intent="ghost" type="button" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <main id="main-content">{children}</main>
    </div>
  );
}
