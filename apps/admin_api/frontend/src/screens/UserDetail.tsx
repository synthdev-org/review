import type { JSX } from "react";
import { useState } from "react";
import { useParams } from "react-router-dom";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FormField } from "../components/FormField";
import { RadioGroup } from "../components/RadioGroup";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { Notice } from "../components/Notice";
import { DateCell, ROLE_OPTIONS, RoleBadge, userError } from "./userUi";
import type { AdminUser } from "../api/types";

// The API has no single-user read, so the user comes from the list.
export function UserDetailScreen(): JSX.Element {
  const { id = "" } = useParams();
  const { isAdmin, username: currentUsername, handleSessionExpired } = useAuth();
  const { state, reload } = useAsyncData(() => (isAdmin ? api.listUsers() : Promise.resolve([])), [isAdmin]);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const [email, setEmail] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [saving, setSaving] = useState<"email" | "role" | "status" | null>(null);
  const [confirm, setConfirm] = useState<"deactivate" | "reactivate" | null>(null);

  if (!isAdmin) {
    return (
      <div>
        <h1>User</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }
  const crumbs = (name: string) => <Breadcrumbs items={[{ label: "Users", to: "/users" }, { label: name }]} />;
  if (state.status === "loading") return <div>{crumbs("User")}<LoadingState label="Loading user…" /></div>;
  if (state.status === "error") return <div>{crumbs("User")}<ErrorState message={state.message} onRetry={reload} /></div>;
  const user = state.data.find((u) => u.id === id);
  if (!user) {
    return <div>{crumbs("Not found")}<EmptyState title="User not found." description="It may have been removed. Go back to Users to pick another." /></div>;
  }
  const isSelf = user.username === currentUsername;
  const activeAdmins = state.data.filter((u) => u.is_active && u.role === "admin").length;
  const isLastAdmin = user.is_active && user.role === "admin" && activeAdmins <= 1;
  const emailValue = email ?? user.email ?? "";
  const roleValue = role ?? user.role;

  async function run(kind: "email" | "role" | "status", action: () => Promise<unknown>, done: string, fallback: string): Promise<boolean> {
    dismiss();
    setSaving(kind);
    try {
      await action();
      showSuccess(done);
      setEmail(null);
      setRole(null);
      reload();
      return true;
    } catch (e) {
      if (isSessionExpiredError(e)) handleSessionExpired();
      else if (kind === "email") setEmailError(describeError(e, fallback));
      else showError(userError(e, fallback));
      return false;
    } finally {
      setSaving(null);
      setConfirm(null);
    }
  }

  const saveEmail = (value: string | null) => {
    setEmailError(null);
    void run("email", () => api.setUserEmail((user as AdminUser).id, value), `Email for ${user.username} updated.`, "Couldn’t save the email. Try again.");
  };

  const deactivateBlock = isSelf ? "You can't deactivate your own account. Ask another admin."
    : isLastAdmin ? "This is the last active admin. Make another user an admin first." : null;
  const roleBlock = !user.is_active ? "Reactivate this account to change its role."
    : isSelf ? "You can't change your own role. Ask another admin."
      : isLastAdmin ? "This is the last active admin. Make another user an admin first." : null;

  return (
    <div>
      {crumbs(user.username)}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="my-0">{user.username}</h1>
        <RoleBadge role={user.role} />
        <StatusBadge intent={user.is_active ? "success" : "neutral"}>{user.is_active ? "Active" : "Deactivated"}</StatusBadge>
        {isSelf && <StatusBadge intent="info">You</StatusBadge>}
      </div>
      <p className="text-muted text-sm">Created <DateCell iso={user.created_at} /></p>
      <Notice notice={notice} onDismiss={dismiss} />

      <section aria-labelledby="email-heading" className="mb-6 max-w-sm">
        <h2 id="email-heading">Email</h2>
        <form onSubmit={(e) => { e.preventDefault(); saveEmail(emailValue.trim() === "" ? null : emailValue.trim()); }}>
          <FormField label="Email address" hint="Matches the account to SSO sign-ins. Leave empty to remove it." error={emailError}>
            {(p) => (
              <input className="ds-input" {...p} type="email" inputMode="email" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck={false} value={emailValue} readOnly={saving === "email"}
                onChange={(e) => { setEmail(e.target.value); setEmailError(null); }} />
            )}
          </FormField>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="ds-button" data-intent="primary" type="submit"
              disabled={saving === "email" || emailValue.trim() === (user.email ?? "")}>
              {saving === "email" ? "Saving…" : "Save email"}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="role-heading" className="mb-6 max-w-sm">
        <h2 id="role-heading">Role</h2>
        {roleBlock && <p className="ds-callout text-sm" data-testid="role-blocked">{roleBlock}</p>}
        <form onSubmit={(e) => { e.preventDefault(); void run("role", () => api.setUserRole(user.id, roleValue as Role), `${user.username} is now ${roleValue === "admin" ? "an admin" : "a viewer"}.`, "Couldn’t change the role. Try again."); }}>
          <RadioGroup legend="Role" name="role" options={ROLE_OPTIONS} value={roleValue}
            disabled={!!roleBlock || saving === "role"} onChange={setRole} />
          <button className="ds-button mt-2" data-intent="primary" type="submit"
            disabled={!!roleBlock || saving === "role" || roleValue === user.role}>
            {saving === "role" ? "Saving…" : "Save role"}
          </button>
        </form>
      </section>

      <section aria-labelledby="status-heading" className="max-w-md">
        <h2 id="status-heading">Account status</h2>
        {user.is_active ? (
          <>
            <p className="text-sm">A deactivated user is signed out at once and can no longer sign in. Their account and history are kept.</p>
            {deactivateBlock && <p className="ds-callout text-sm" data-testid="deactivate-blocked">{deactivateBlock}</p>}
            <button className="ds-button" data-intent="danger" type="button" disabled={!!deactivateBlock || saving === "status"}
              onClick={() => { setConfirm("deactivate"); }}>
              Deactivate user
            </button>
          </>
        ) : (
          <>
            <p className="text-sm">This account can't sign in. Reactivating it lets them sign in again with their existing credentials.</p>
            <button className="ds-button" data-intent="secondary" type="button" disabled={saving === "status"}
              onClick={() => { setConfirm("reactivate"); }}>
              Reactivate user
            </button>
          </>
        )}
      </section>

      {confirm === "deactivate" && (
        <ConfirmDialog title={`Deactivate ${user.username}?`} confirmLabel="Deactivate user" danger busy={saving === "status"}
          body={<p>{user.username} will be signed out now and can no longer sign in. You can reactivate the account later.</p>}
          onCancel={() => { setConfirm(null); }}
          onConfirm={() => void run("status", () => api.deactivateUser(user.id), `User ${user.username} deactivated.`, "Couldn’t deactivate the user. Try again.")} />
      )}
      {confirm === "reactivate" && (
        <ConfirmDialog title={`Reactivate ${user.username}?`} confirmLabel="Reactivate user" busy={saving === "status"}
          body={<p>{user.username} will be able to sign in again. They need to sign in again.</p>}
          onCancel={() => { setConfirm(null); }}
          onConfirm={() => void run("status", () => api.reactivateUser(user.id), `User ${user.username} reactivated. They need to sign in again.`, "Couldn’t reactivate the user. Try again.")} />
      )}
    </div>
  );
}
