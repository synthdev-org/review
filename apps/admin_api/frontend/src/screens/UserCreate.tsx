import type { JSX } from "react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { PasswordField } from "../components/PasswordField";
import { RadioGroup } from "../components/RadioGroup";
import { EmptyState } from "../components/StateViews";

export const ROLE_OPTIONS = [
  { value: "viewer", label: "Viewer", description: "Can see reviews and settings. Cannot change anything." },
  { value: "admin", label: "Admin", description: "Can change settings and manage users." },
];

const PASSWORD_LENGTH = 20;
// 64 characters, so masking a random byte with 63 picks each one equally often.
const PASSWORD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function generatePassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH));
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b & 63]).join("");
}

// US-A4: create an Admin UI user. Reached from the Users list; on success it returns there.
export function UserCreateScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [generated, setGenerated] = useState<string | null>(null);
  const [role, setRole] = useState<Role>("viewer");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<{ field: "username" | "password"; message: string } | null>(null);

  if (!isAdmin) {
    return (
      <div>
        <h1>Add user</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  function generate(): void {
    const value = generatePassword();
    setPassword(value);
    setGenerated(value);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creating) return;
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
      const message = describeError(submitError, "Couldn’t create the user. Check the details and try again.");
      const field = /password/i.test(message) && !/already exists/i.test(message) ? "password" : "username";
      setError({ field, message });
      setCreating(false);
      document.getElementById(field === "password" ? "new-password" : "new-username")?.focus();
    }
  }

  return (
    <div>
      <p><Link to="/users">← All users</Link></p>
      <h1>Add user</h1>
      <form className="max-w-sm" aria-busy={creating} onSubmit={(event) => void handleSubmit(event)}>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="new-username">Username</label>
          <span id="new-username-hint" className="text-sm text-muted">
            Up to 255 characters. Spaces at the start or end are removed.
          </span>
          <input className="ds-input" id="new-username" name="username" type="text" autoComplete="off"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={255}
            aria-invalid={error?.field === "username" ? true : undefined}
            aria-describedby={error?.field === "username" ? "new-username-hint new-username-error" : "new-username-hint"}
            value={username} readOnly={creating}
            onChange={(event) => { setUsername(event.target.value); setError(null); }} />
          {error?.field === "username" && (
            <span id="new-username-error" role="alert" className="text-sm font-semibold text-danger">{error.message}</span>
          )}
        </div>
        <PasswordField id="new-password" label="Initial password" autoComplete="new-password" required
          minLength={12} readOnly={creating} value={password}
          hint="At least 12 characters. They can sign in with it right away and are not asked to change it, so share it privately."
          error={error?.field === "password" ? error.message : null}
          onChange={(value) => { setPassword(value); setGenerated(null); setError(null); }} />
        <div className="-mt-2 mb-4">
          <button className="ds-button" data-intent="secondary" type="button" onClick={generate}>
            Generate strong password
          </button>
          {generated && (
            <p role="status" className="mt-2 text-sm">
              Generated password (copy it now, it is not shown again after you leave this page):{" "}
              <code className="[overflow-wrap:anywhere]">{generated}</code>
            </p>
          )}
        </div>
        <div className="mb-3">
          <RadioGroup legend="Role" name="role" options={ROLE_OPTIONS} value={role}
            onChange={(value) => { if (!creating) setRole(value as Role); }} />
        </div>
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
