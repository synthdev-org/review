import type { JSX } from "react";
import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError, isSessionExpiredError } from "../api/client";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { EmptyState } from "../components/StateViews";

export const UNREACHABLE = "Couldn’t reach the server. Check your connection and try again.";

// US-S3: invite a person by email. No email is sent; the invitation is a pending record
// that lets them register with the given role when they first sign in with SSO.
export function UserInviteScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  if (!isAdmin) {
    return (
      <div>
        <h1>Invite user</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSending(true);
    setError(null);
    setSent(null);
    try {
      await api.createInvitation(email.trim(), role);
      setSent(email.trim());
      setEmail("");
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      setError(
        submitError instanceof ApiError && submitError.status !== 0 ? submitError.detail : UNREACHABLE
      );
      emailRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <p><Link to="/users">← All users</Link></p>
      <h1>Invite user</h1>
      {sent && (
        <p role="status" className="mb-3 font-semibold">
          Invitation recorded for {sent}. No email was sent: tell them to sign in with SSO.
        </p>
      )}
      <form className="max-w-sm" onSubmit={(event) => void handleSubmit(event)}>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="invite-email">Email</label>
          <input className="ds-input" id="invite-email" ref={emailRef} type="email" autoComplete="off" required
            aria-invalid={error ? true : undefined} aria-describedby={error ? "invite-email-error" : undefined}
            value={email} onChange={(event) => { setEmail(event.target.value); }} readOnly={sending} />
          {error && <span id="invite-email-error" role="alert" className="text-sm font-semibold text-danger">{error}</span>}
        </div>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="invite-role">Role</label>
          <select className="ds-select" id="invite-role" value={role}
            onChange={(event) => { setRole(event.target.value as Role); }} disabled={sending}>
            <option value="viewer">Viewer</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="ds-button" data-intent="primary" type="submit" disabled={sending}>
            {sending ? "Sending…" : "Send invitation"}
          </button>
          <Link className="ds-button" data-intent="secondary" to="/users">Cancel</Link>
        </div>
      </form>
    </div>
  );
}
