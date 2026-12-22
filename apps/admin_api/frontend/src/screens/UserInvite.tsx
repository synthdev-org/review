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
import { FormField, RequiredLegend } from "../components/FormField";
import { InlineAlert } from "../components/InlineAlert";
import { TabNav } from "../components/TabNav";
import { ADD_USER_TABS, ROLE_OPTIONS } from "./userUi";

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
  const [ssoUnknown, setSsoUnknown] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  // If the status cannot be read, say so rather than guess.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => api.getSsoConfig())
      .then((config) => { if (!cancelled) setSsoEnabled(config.enabled); })
      .catch(() => { if (!cancelled) setSsoUnknown(true); });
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
      setTimeout(() => statusRef.current?.focus(), 0);
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      const message = describeError(submitError, "Couldn’t send the invitation. Try again.");
      setError(/already exists/i.test(message) ? `${message} Find them under Accounts, or check Invitations for a pending one.` : message);
      emailRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <h1>Add user</h1>
      <TabNav label="How to add a user" items={ADD_USER_TABS} />
      <p className="text-muted mt-0 text-sm">
        An invitation lets someone register with SSO and get the role you choose. No email is sent, so tell them to sign in with SSO.
      </p>
      {!ssoEnabled && (
        <div className="ds-callout mb-3 text-sm">
          Single sign-on is not turned on, so invited people cannot sign in yet. <Link to="/sso">Set up SSO</Link>
        </div>
      )}
      {ssoUnknown && <InlineAlert kind="info">Couldn’t check whether SSO is turned on. Invitations still work once it is.</InlineAlert>}
      {sent && (
        <div ref={statusRef} tabIndex={-1}>
          <InlineAlert kind="success">
            Invitation recorded for {sent}. No email was sent: tell them to sign in with SSO.{" "}
            <Link to="/users/invitations">View invitations</Link>
          </InlineAlert>
        </div>
      )}
      <form className="max-w-sm" aria-busy={sending} onSubmit={(event) => void handleSubmit(event)}>
        <RequiredLegend />
        <div className="mb-3">
          <FormField label="Email" required announce
            hint="Use the address they sign in with at your SSO provider."
            error={error}>
            {(p) => (
              <input className="ds-input" {...p} name="email" ref={emailRef} type="email" autoComplete="off"
                inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                value={email} readOnly={sending}
                onChange={(event) => { setEmail(event.target.value); setSent(null); setError(null); }} />
            )}
          </FormField>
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
