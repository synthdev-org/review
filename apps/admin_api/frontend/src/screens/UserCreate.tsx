import type { JSX } from "react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ApiError, isSessionExpiredError } from "../api/client";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { EmptyState } from "../components/StateViews";

// US-A4: create an Admin UI user. Reached from the Users list; on success it returns there.
export function UserCreateScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isAdmin) {
    return (
      <div>
        <h1>Add user</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      await api.createUser(username, password, role);
      void navigate("/users", { state: { created: username } });
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      setError(submitError instanceof ApiError ? submitError.detail : "create failed");
      setCreating(false);
    }
  }

  return (
    <div>
      <p><Link to="/users">← All users</Link></p>
      <h1>Add user</h1>
      <form className="max-w-sm" onSubmit={(event) => void handleSubmit(event)}>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="new-username">Username</label>
          <input className="ds-input" id="new-username" type="text" autoComplete="off" required
            value={username} onChange={(event) => { setUsername(event.target.value); }} disabled={creating} />
        </div>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="new-password">Initial password</label>
          <input className="ds-input" id="new-password" type="password" autoComplete="new-password" required
            minLength={12} aria-describedby="new-password-hint"
            value={password} onChange={(event) => { setPassword(event.target.value); }} disabled={creating} />
          <span id="new-password-hint" className="text-sm text-muted">
            At least 12 characters. The user can sign in with it right away.
          </span>
        </div>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="new-role">Role</label>
          <select className="ds-select" id="new-role" value={role}
            onChange={(event) => { setRole(event.target.value as Role); }} disabled={creating}>
            <option value="viewer">Viewer</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        {error && (
          <p role="alert" className="mb-3 font-semibold text-danger">{error}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button className="ds-button" data-intent="primary" type="submit" disabled={creating}>
            {creating ? "Creating…" : "Create user"}
          </button>
          <Link className="ds-button" data-intent="secondary" to="/users">Cancel</Link>
        </div>
      </form>
    </div>
  );
}
