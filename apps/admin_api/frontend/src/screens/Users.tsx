import type { JSX } from "react";
import type { FormEvent } from "react";
import { useCallback, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { Role } from "../api/types";

// US-A4: user management — every route in
// apps/admin_api/user_routes.py, including the list read, is gated behind
// `require_admin_role` (a deliberate departure from the usual
// Viewer-read-parity posture, per that module's own docstring: "who else
// can sign in and what role they hold" is itself sensitive). This screen
// therefore never issues a request at all for a Viewer session — it shows
// a plain "not available for your role" message instead of a 403 round
// trip, matching the PRD's "never clickable-but-failing" rule one step
// further upstream.
export function UsersScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired, username: currentUsername } = useAuth();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<Role>("viewer");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();

  // Guarded so a Viewer session never actually issues the `GET /api/v1/users`
  // request (which would 403) — hooks still run unconditionally (React's
  // rules of hooks), but the fetcher itself short-circuits before any
  // network call when the role check below would hide the screen anyway.
  const fetcher = useCallback(
    () => (isAdmin ? api.listUsers() : Promise.resolve([])),
    [isAdmin]
  );
  const { state, reload } = useAsyncData(fetcher, [isAdmin]);

  if (!isAdmin) {
    return (
      <div>
        <h1>Users</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);
    dismiss();
    try {
      await api.createUser(newUsername, newPassword, newRole);
      showSuccess(`User ${newUsername} created.`);
      setNewUsername("");
      setNewPassword("");
      setNewRole("viewer");
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      setCreateError(error instanceof ApiError ? error.detail : "create failed");
    } finally {
      setCreating(false);
    }
  }

  async function handleDeactivate(userId: string, username: string): Promise<void> {
    setConfirmId(null);
    dismiss();
    setDeactivatingId(userId);
    try {
      await api.deactivateUser(userId);
      showSuccess(`User ${username} deactivated.`);
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(error instanceof ApiError ? error.detail : "deactivate failed");
    } finally {
      setDeactivatingId(null);
    }
  }

  return (
    <div>
      <h1>Users</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      <section aria-labelledby="create-user-heading">
        <h2 id="create-user-heading">Create user</h2>
        <form onSubmit={(event) => void handleCreate(event)}>
          <div className="mb-3 flex max-w-sm flex-col gap-1">
            <label htmlFor="new-username">Username</label>
            <input className="ds-input"
              id="new-username"
              type="text"
              autoComplete="off"
              required
              value={newUsername}
              onChange={(event) => { setNewUsername(event.target.value); }}
              disabled={creating}
            />
          </div>
          <div className="mb-3 flex max-w-sm flex-col gap-1">
            <label htmlFor="new-password">Initial password</label>
            <input className="ds-input"
              id="new-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              value={newPassword}
              onChange={(event) => { setNewPassword(event.target.value); }}
              disabled={creating}
            />
          </div>
          <div className="mb-3 flex max-w-sm flex-col gap-1">
            <label htmlFor="new-role">Role</label>
            <select className="ds-select"
              id="new-role"
              value={newRole}
              onChange={(event) => { setNewRole(event.target.value as Role); }}
              disabled={creating}
            >
              <option value="viewer">Viewer</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          {createError && (
            <p role="alert" className="font-semibold text-danger">
              {createError}
            </p>
          )}
          <button className="ds-button" data-intent="primary" type="submit" disabled={creating}>
            {creating ? "Creating…" : "Create user"}
          </button>
        </form>
      </section>

      <section aria-labelledby="users-list-heading">
        <h2 id="users-list-heading">Existing users</h2>
        {state.status === "loading" && <LoadingState label="Loading users…" />}
        {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
        {state.status === "success" &&
          (state.data.length === 0 ? (
            <EmptyState title="No users yet." />
          ) : (
            <table>
              <caption className="sr-only">Admin UI user accounts</caption>
              <thead>
                <tr>
                  <th scope="col">Username</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.data.map((user) => (
                  <tr key={user.id}>
                    <td data-label="Username" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">{user.username}</td>
                    <td data-label="Role"><span className="ds-badge" data-intent="neutral">{user.role}</span></td>
                    <td data-label="Status"><span className="ds-badge" data-intent={user.is_active ? "success" : "neutral"}>{user.is_active ? "Active" : "Deactivated"}</span></td>
                    <td data-label="Actions">
                      {user.is_active && user.username === currentUsername && (
                        <span className="text-muted">You (cannot deactivate yourself)</span>
                      )}
                      {user.is_active && user.username !== currentUsername && (confirmId === user.id ? (
                        <span className="flex flex-wrap gap-2">
                          <button className="ds-button" data-intent="primary"
                            type="button"
                            disabled={deactivatingId === user.id}
                            onClick={() => void handleDeactivate(user.id, user.username)}
                          >
                            Confirm deactivate
                          </button>
                          <button className="ds-button" data-intent="secondary"
                            type="button"
                            onClick={() => { setConfirmId(null); }}
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button className="ds-button" data-intent="secondary"
                          type="button"
                          disabled={deactivatingId === user.id}
                          onClick={() => { setConfirmId(user.id); }}
                        >
                          Deactivate
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
      </section>
    </div>
  );
}
