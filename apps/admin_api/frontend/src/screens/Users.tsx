import type { JSX } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { AdminUser, Role } from "../api/types";
import { RadioGroup } from "../components/RadioGroup";
import { ROLE_OPTIONS } from "./UserCreate";

const GUARD_TEXT: Record<string, string> = {
  last_active_admin: "This is the last active admin, so it can't be changed. Make another user an admin first.",
  cannot_change_own_role: "You can't change your own role. Ask another admin.",
  cannot_deactivate_self: "You can't deactivate your own account. Ask another admin.",
};

function userError(e: unknown, fallback: string): string {
  const text = describeError(e, fallback);
  return GUARD_TEXT[text] ?? text;
}

// Inline role editor: visible radios, explicit Save, focus to the radios on open and back to
// the Change role button on close.
function RoleCell({ user, onSaved }: { user: AdminUser; onSaved: (role: Role) => void }): JSX.Element {
  const { handleSessionExpired } = useAuth();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string>(user.role);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) formRef.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
    else if (wasEditing.current) openRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await api.setUserRole(user.id, value as Role);
      setEditing(false);
      onSaved(value as Role);
    } catch (e) {
      if (isSessionExpiredError(e)) {
        handleSessionExpired();
        return;
      }
      setError(userError(e, "Couldn’t change the role. Try again."));
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button ref={openRef} className="ds-button" data-intent="secondary" type="button" aria-label={`Change role for ${user.username}`}
        onClick={() => { setValue(user.role); setError(null); setEditing(true); }}>
        Change role
      </button>
    );
  }
  return (
    <form ref={formRef} className="flex flex-col gap-2" aria-label={`Change role for ${user.username}`}
      onKeyDown={(e) => { if (e.key === "Escape") setEditing(false); }}
      onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <RadioGroup legend={`Role for ${user.username}`} name={`role-${user.id}`} options={ROLE_OPTIONS} value={value}
        onChange={setValue} disabled={saving} />
      {error && <span role="alert" className="text-sm font-semibold text-danger">{error}</span>}
      <span className="flex flex-wrap gap-2">
        <button className="ds-button" data-intent="primary" type="submit" disabled={saving || value === user.role}>
          {saving ? "Saving…" : "Save role"}
        </button>
        <button className="ds-button" data-intent="secondary" type="button" disabled={saving} onClick={() => { setEditing(false); }}>Cancel</button>
      </span>
    </form>
  );
}

// Edit/clear one user's email; the server's reason attaches to the field.
function EmailCell({ user, onSaved }: { user: AdminUser; onSaved: (email: string | null) => void }): JSX.Element {
  const { handleSessionExpired } = useAuth();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  async function save(email: string | null): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await api.setUserEmail(user.id, email);
      setEditing(false);
      onSaved(email);
    } catch (e) {
      if (isSessionExpiredError(e)) {
        handleSessionExpired();
        return;
      }
      setError(describeError(e, "Couldn’t save the email. Try again."));
      inputRef.current?.focus();
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <span className="[overflow-wrap:anywhere]">{user.email ?? <span className="text-muted">No email</span>}</span>
        <button className="ds-button" data-intent="secondary" type="button"
          aria-label={`Edit email for ${user.username}`}
          onClick={() => { setValue(user.email ?? ""); setError(null); setEditing(true); }}>
          Edit
        </button>
      </span>
    );
  }
  const errId = `email-error-${user.id}`;
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void save(value.trim() === "" ? null : value.trim()); }}>
      <label htmlFor={`email-${user.id}`} className="sr-only">Email for {user.username}</label>
      <input className="ds-input" id={`email-${user.id}`} ref={inputRef} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        aria-invalid={error ? true : undefined} aria-describedby={error ? errId : undefined}
        value={value} onChange={(e) => { setValue(e.target.value); }} readOnly={saving} />
      {error && <span id={errId} role="alert" className="text-sm font-semibold text-danger">{error}</span>}
      <span className="flex flex-wrap gap-2">
        <button className="ds-button" data-intent="primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save email"}
        </button>
        {user.email && (
          <button className="ds-button" data-intent="secondary" type="button" disabled={saving}
            onClick={() => void save(null)}>Clear email</button>
        )}
        <button className="ds-button" data-intent="secondary" type="button" disabled={saving}
          onClick={() => { setEditing(false); }}>Cancel</button>
      </span>
    </form>
  );
}

// Two-step deactivate: the safe option gets focus, Escape backs out, focus returns to the row action.
function DeactivateCell({ user, busy, onConfirm }: { user: AdminUser; busy: boolean; onConfirm: () => void }): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    else if (wasConfirming.current) openRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  if (!confirming) {
    return (
      <button ref={openRef} className="ds-button" data-intent="secondary" type="button" disabled={busy}
        aria-label={`Deactivate ${user.username}`} onClick={() => { setConfirming(true); }}>
        Deactivate
      </button>
    );
  }
  const descId = `deactivate-desc-${user.id}`;
  return (
    <span role="group" aria-label={`Confirm deactivating ${user.username}`} className="flex flex-col gap-2"
      onKeyDown={(e) => { if (e.key === "Escape") setConfirming(false); }}>
      <span id={descId} role="status" className="text-sm">
        {user.username} will be signed out now and can no longer sign in. Their account and history are kept.
      </span>
      <span className="flex flex-wrap gap-2">
        <button ref={cancelRef} className="ds-button" data-intent="secondary" type="button" aria-describedby={descId}
          onClick={() => { setConfirming(false); }}>
          Cancel
        </button>
        <button className="ds-button" data-intent="danger" type="button" disabled={busy}
          onClick={() => { setConfirming(false); onConfirm(); }}>
          Confirm deactivate
        </button>
      </span>
    </span>
  );
}

const INVITATION_BADGE = { pending: "info", accepted: "success", revoked: "danger", expired: "neutral" } as const;

function InvitationsSection(): JSX.Element {
  const { handleSessionExpired } = useAuth();
  const { state, reload } = useAsyncData(api.listInvitations, []);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const [revokingId, setRevokingId] = useState<string | null>(null);

  async function revoke(id: string, email: string): Promise<void> {
    dismiss();
    setRevokingId(id);
    try {
      await api.revokeInvitation(id);
      showSuccess(`Invitation for ${email} revoked.`);
      reload();
    } catch (e) {
      if (isSessionExpiredError(e)) {
        handleSessionExpired();
        return;
      }
      showError(describeError(e, "Couldn’t revoke the invitation. Try again."));
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <section id="invitations" aria-labelledby="invitations-heading" className="mt-8">
      <h2 id="invitations-heading">Invitations</h2>
      <Notice notice={notice} onDismiss={dismiss} />
      {state.status === "loading" && <LoadingState label="Loading invitations…" />}
      {state.status === "error" && <ErrorState title="Couldn’t load invitations" message={state.message} onRetry={reload} />}
      {state.status === "success" && (state.data.length === 0 ? (
        <EmptyState title="No invitations. Invite someone to let them sign in with SSO." />
      ) : (
        <table>
          <caption className="sr-only">Invitations</caption>
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">Expires</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((inv) => (
              <tr key={inv.id}>
                <td data-label="Email" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">{inv.email}</td>
                <td data-label="Role"><span className="ds-badge" data-intent={inv.role === "admin" ? "info" : "neutral"}>{inv.role}</span></td>
                <td data-label="Status"><span className="ds-badge" data-intent={INVITATION_BADGE[inv.status]}>{inv.status}</span></td>
                <td data-label="Expires">{new Date(inv.expires_at).toLocaleDateString()}</td>
                <td data-label="Actions">
                  {inv.status === "pending" && (
                    <button className="ds-button" data-intent="secondary" type="button"
                      disabled={revokingId === inv.id}
                      aria-label={`Revoke invitation for ${inv.email}`}
                      onClick={() => void revoke(inv.id, inv.email)}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}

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
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const location = useLocation();
  const navigate = useNavigate();

  // The create page hands its success message over through router state; show it once.
  const created = (location.state as { created?: string } | null)?.created;
  useEffect(() => {
    if (!created) return;
    showSuccess(`User ${created} created.`);
    void navigate(location.pathname, { replace: true, state: null });
  }, [created, location.pathname, navigate, showSuccess]);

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

  async function handleReactivate(userId: string, username: string): Promise<void> {
    dismiss();
    setDeactivatingId(userId);
    try {
      await api.reactivateUser(userId);
      showSuccess(`User ${username} reactivated. They need to sign in again.`);
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(userError(error, "Couldn’t reactivate the user. Try again."));
    } finally {
      setDeactivatingId(null);
    }
  }

  async function handleDeactivate(userId: string, username: string): Promise<void> {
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
      showError(userError(error, "Couldn’t deactivate the user. Try again."));
    } finally {
      setDeactivatingId(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Users</h1>
        <span className="flex flex-wrap gap-2">
          <Link className="ds-button" data-intent="secondary" to="/users/invite" aria-describedby="invite-note">Invite by email</Link>
          <Link className="ds-button" data-intent="primary" to="/users/new">Add user</Link>
        </span>
      </div>
      <p id="invite-note" className="mb-3 text-sm text-muted">
        Invite by email sends no email. Tell invited people to sign in with SSO.
      </p>
      <Notice notice={notice} onDismiss={dismiss} />

      <section aria-label="User accounts">
        {state.status === "loading" && <LoadingState label="Loading users…" />}
        {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
        {state.status === "success" && (() => {
          const deactivatedCount = state.data.filter((u) => !u.is_active).length;
          const users = showDeactivated ? state.data : state.data.filter((u) => u.is_active);
          return (
            <>
              {deactivatedCount > 0 && (
                <label className="mb-3 flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={showDeactivated}
                    onChange={(event) => { setShowDeactivated(event.target.checked); }}
                  />
                  Show deactivated ({deactivatedCount})
                </label>
              )}
              {users.length === 0 ? (
                state.data.length === 0 ? <EmptyState title="No users yet." /> : (
                  <EmptyState title="No active users."
                    description={`${deactivatedCount} deactivated ${deactivatedCount === 1 ? "user is" : "users are"} hidden. Tick “Show deactivated” above to see them.`} />
                )
              ) : (
            <table>
              <caption className="sr-only">Admin UI user accounts</caption>
              <thead>
                <tr>
                  <th scope="col">Username</th>
                  <th scope="col">Email</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td data-label="Username" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">{user.username}{user.username === currentUsername && <span className="ds-badge ml-2" data-intent="info">You</span>}</td>
                    <td data-label="Email" className="max-w-xs whitespace-normal">
                      <EmailCell user={user} onSaved={() => { showSuccess(`Email for ${user.username} updated.`); reload(); }} />
                    </td>
                    <td data-label="Role"><span className="ds-badge" data-intent={user.role === "admin" ? "info" : "neutral"}>{user.role}</span></td>
                    <td data-label="Status"><span className="ds-badge" data-intent={user.is_active ? "success" : "neutral"}>{user.is_active ? "Active" : "Deactivated"}</span></td>
                    <td data-label="Actions">
                      <span className="flex flex-col gap-2">
                        {user.is_active && user.username !== currentUsername && (
                          <RoleCell user={user} onSaved={(role) => { showSuccess(`${user.username} is now ${role === "admin" ? "an admin" : "a viewer"}.`); reload(); }} />
                        )}
                        {user.is_active && user.username !== currentUsername && (
                          <DeactivateCell user={user} busy={deactivatingId === user.id}
                            onConfirm={() => void handleDeactivate(user.id, user.username)} />
                        )}
                        {!user.is_active && (
                          <button className="ds-button" data-intent="secondary" type="button" disabled={deactivatingId === user.id}
                            aria-label={`Reactivate ${user.username}`} onClick={() => void handleReactivate(user.id, user.username)}>
                            Reactivate
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
              )}
            </>
          );
        })()}
      </section>
      <InvitationsSection />
    </div>
  );
}
