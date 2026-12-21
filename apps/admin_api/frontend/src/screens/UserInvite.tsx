import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { RadioGroup } from "../components/RadioGroup";
import { EmptyState } from "../components/StateViews";
import { ROLE_OPTIONS } from "./UserCreate";

export { UNREACHABLE } from "../api/errorText";

// US-S3: invite a person by email. No email is sent; the invitation is a pending record
// that lets them register with the given role when they first sign in with SSO.
export function UserInviteScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [ssoEnabled, setSsoEnabled] = useState(true);
  const emailRef = useRef<HTMLInputElement>(null);

  // Degrades silently: if the status cannot be read, assume SSO is on and show no notice.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => api.getSsoConfig())
      .then((config) => { if (!cancelled) setSsoEnabled(config.enabled); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [isAdmin]);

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
    if (sending) return;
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
      setError(describeError(submitError, "Couldn’t send the invitation. Try again."));
      emailRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <p><Link to="/users">← All users</Link></p>
      <h1>Invite user</h1>
      {!ssoEnabled && (
        <p className="mb-3 rounded-md bg-raised p-3">
          Single sign-on is not turned on, so invited people cannot sign in yet.{" "}
          <Link to="/sso">Set up SSO</Link>
        </p>
      )}
      {sent && (
        <p role="status" className="mb-3 font-semibold">
          Invitation recorded for {sent}. No email was sent: tell them to sign in with SSO.{" "}
          <Link to="/users#invitations">View invitations</Link>
        </p>
      )}
      <form className="max-w-sm" aria-busy={sending} onSubmit={(event) => void handleSubmit(event)}>
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="invite-email">Email</label>
          <span id="invite-email-hint" className="text-sm text-muted">
            No email is sent. Tell them to sign in with SSO.
          </span>
          <input className="ds-input" id="invite-email" name="email" ref={emailRef} type="email" autoComplete="off"
            inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "invite-email-hint invite-email-error" : "invite-email-hint"}
            value={email} readOnly={sending}
            onChange={(event) => { setEmail(event.target.value); setSent(null); setError(null); }} />
          {error && <span id="invite-email-error" role="alert" className="text-sm font-semibold text-danger">{error}</span>}
        </div>
        <div className="mb-3">
          <RadioGroup legend="Role" name="role" options={ROLE_OPTIONS} value={role}
            onChange={(value) => { if (!sending) setRole(value as Role); }} />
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
