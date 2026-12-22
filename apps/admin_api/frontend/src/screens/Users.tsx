import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import * as api from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import { TabNav } from "../components/TabNav";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { RoleBadge, USER_TABS } from "./userUi";

type StatusFilter = "active" | "deactivated" | "all";

// US-A4: read-only user list. Every user route is Admin-only (see user_routes.py), so a Viewer
// gets a message and no request. Changes happen on the user's own page.
export function UsersScreen(): JSX.Element {
  const { isAdmin, username: currentUsername } = useAuth();
  const [filter, setFilter] = useState<StatusFilter>("active");
  const [query, setQuery] = useState("");
  const { notice, showSuccess, dismiss } = useNotice();
  const location = useLocation();
  const navigate = useNavigate();

  // Other pages hand their success message over through router state; show it once.
  const flash = (location.state as { created?: string; message?: string } | null);
  useEffect(() => {
    if (flash?.created) showSuccess(`User ${flash.created} created.`);
    else if (flash?.message) showSuccess(flash.message);
    else return;
    void navigate(location.pathname, { replace: true, state: null });
  }, [flash?.created, flash?.message, location.pathname, navigate, showSuccess]);

  const fetcher = useCallback(() => (isAdmin ? api.listUsers() : Promise.resolve([])), [isAdmin]);
  const { state, reload } = useAsyncData(fetcher, [isAdmin]);

  if (!isAdmin) {
    return (
      <div>
        <h1>Users</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Users</h1>
        <span className="flex flex-wrap gap-2">
          <Link className="ds-button" data-intent="secondary" to="/users/invite">Invite with SSO</Link>
          <Link className="ds-button" data-intent="primary" to="/users/new">Add user</Link>
        </span>
      </div>
      <TabNav label="Users sections" items={USER_TABS} />
      <Notice notice={notice} onDismiss={dismiss} />

      <section aria-label="User accounts">
        {state.status === "loading" && <LoadingState label="Loading users…" />}
        {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
        {state.status === "success" && (() => {
          const needle = query.trim().toLowerCase();
          const users = state.data.filter((u) =>
            (filter === "all" || u.is_active === (filter === "active")) &&
            (!needle || u.username.toLowerCase().includes(needle) || (u.email ?? "").toLowerCase().includes(needle)));
          return (
            <>
              <div className="mb-3 flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor="user-search" className="font-medium">Search users</label>
                  <input id="user-search" className="ds-input" type="search" placeholder="Username or email" autoComplete="off"
                    value={query} onChange={(e) => { setQuery(e.target.value); }} />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="user-status" className="font-medium">Status</label>
                  <select id="user-status" className="ds-select" value={filter}
                    onChange={(e) => { setFilter(e.target.value as StatusFilter); }}>
                    <option value="active">Active</option>
                    <option value="deactivated">Deactivated</option>
                    <option value="all">All</option>
                  </select>
                </div>
                <p role="status" className="text-muted my-0 pb-3 text-sm">
                  {users.length} of {state.data.length} {state.data.length === 1 ? "user" : "users"}
                </p>
              </div>
              {users.length === 0 ? (
                state.data.length === 0 ? <EmptyState title="No users yet."
                  action={<Link className="ds-button" data-intent="primary" to="/users/new">Add user</Link>} /> : (
                  <EmptyState title="No users match."
                    description="Change the search or the status filter to see more."
                    action={<button className="ds-button" data-intent="secondary" type="button"
                      onClick={() => { setQuery(""); setFilter("all"); }}>Show all users</button>} />
                )
              ) : (
                <div className="ds-table-wrap">
                  <table>
                    <caption className="sr-only">Admin UI user accounts</caption>
                    <thead>
                      <tr>
                        <th scope="col">Username</th>
                        <th scope="col">Email</th>
                        <th scope="col">Role</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((user) => (
                        <tr key={user.id}>
                          <td data-label="Username" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">
                            <Link to={`/users/${encodeURIComponent(user.id)}`}>{user.username}</Link>
                            {user.username === currentUsername && <span className="ml-2"><StatusBadge intent="info">You</StatusBadge></span>}
                          </td>
                          <td data-label="Email" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">
                            {user.email ?? <span className="text-muted">No email</span>}
                          </td>
                          <td data-label="Role"><RoleBadge role={user.role} /></td>
                          <td data-label="Status">
                            <StatusBadge intent={user.is_active ? "success" : "neutral"}>{user.is_active ? "Active" : "Deactivated"}</StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          );
        })()}
      </section>
    </div>
  );
}
