import type { JSX } from "react";
import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { FormField, RequiredLegend } from "../components/FormField";
import { PasswordField } from "../components/PasswordField";
import { RadioGroup } from "../components/RadioGroup";
import { EmptyState } from "../components/StateViews";
import { TabNav } from "../components/TabNav";
import { ADD_USER_TABS, ROLE_OPTIONS } from "./userUi";

const PASSWORD_LENGTH = 20;
// 64 characters, so masking a random byte with 63 picks each one equally often.
const PASSWORD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function generatePassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH));
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b & 63]).join("");
}

// US-A4: create an Admin UI user. On success it returns to the list.
export function UserCreateScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [generated, setGenerated] = useState<string | null>(null);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [role, setRole] = useState<Role>("viewer");
  const [creating, setCreating] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  // shortcut: the API gives no field code, so the failing field is guessed from the message; upgrade when it does.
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
    setCopied(null);
    setError(null);
  }

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(generated ?? "");
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      await api.createUser(username.trim(), password, role);
      void navigate("/users", { state: { created: username.trim() } });
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      const message = describeError(submitError, "Couldn’t create the user. Check the details and try again.");
      const field = /password/i.test(message) && !/already exists/i.test(message) ? "password" : "username";
      setError({ field, message });
      setCreating(false);
      (field === "password" ? document.getElementById("new-password") : usernameRef.current)?.focus();
    }
  }

  return (
    <div>
      <h1>Add user</h1>
      <TabNav label="How to add a user" items={ADD_USER_TABS} />
      <p className="text-muted mt-0 text-sm">Create an account with a password you hand over yourself. To let someone sign in with SSO instead, use Invite with SSO.</p>
      <form className="max-w-sm" aria-busy={creating} onSubmit={(event) => void handleSubmit(event)}>
        <RequiredLegend />
        <div className="mb-3">
          <FormField label="Username" required announce
            hint="Up to 255 characters. Letters, numbers and symbols are allowed; spaces at the start or end are removed."
            error={error?.field === "username" ? error.message : null}>
            {(p) => (
              <input className="ds-input" {...p} ref={usernameRef} name="username" type="text" autoComplete="off"
                autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={255}
                value={username} readOnly={creating}
                onChange={(event) => { setUsername(event.target.value); setError(null); }} />
            )}
          </FormField>
        </div>
        <PasswordField id="new-password" label="Initial password" autoComplete="new-password" required
          minLength={12} readOnly={creating} value={password} announce
          hint="At least 12 characters. They can sign in with it right away and are not asked to change it, so share it privately."
          error={error?.field === "password" ? error.message : null}
          onChange={(value) => { setPassword(value); setGenerated(null); setError(null); }} />
        <div className="mt-2 mb-4">
          <button className="ds-button" data-intent="secondary" type="button" onClick={generate}>
            Generate strong password
          </button>
          {generated && (
            <div className="ds-callout mt-2 text-sm" role="status">
              <p className="mt-0"><strong>Copy this password now.</strong> It is shown once and cannot be recovered after you leave this page.</p>
              <p><code className="[overflow-wrap:anywhere]">{generated}</code></p>
              <button className="ds-button" data-intent="secondary" type="button" onClick={() => void copy()}>Copy password</button>
              {copied === "yes" && <span className="ml-2">Copied.</span>}
              {copied === "no" && <span className="ml-2 text-danger">Copy failed. Select the password and copy it by hand.</span>}
            </div>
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
