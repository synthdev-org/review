import type { JSX } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { TabNav } from "../components/TabNav";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { Invitation, InvitationStatus } from "../api/types";
import { DateCell, InvitationBadge, RoleBadge, USER_TABS } from "./userUi";

type Filter = InvitationStatus | "all";

export function InvitationsScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const { state, reload } = useAsyncData(() => (isAdmin ? api.listInvitations() : Promise.resolve([])), [isAdmin]);
  const { notice, showSuccess, showError, dismiss } = useNotice();
  const [filter, setFilter] = useState<Filter>("pending");
  const [pending, setPending] = useState<Invitation | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isAdmin) {
    return (
      <div>
        <h1>Users</h1>
        <EmptyState title="Not available for your role." description="User management requires the Admin role." />
      </div>
    );
  }

  async function revoke(inv: Invitation): Promise<void> {
    dismiss();
    setBusy(true);
    try {
      await api.revokeInvitation(inv.id);
      showSuccess(`Invitation for ${inv.email} revoked.`);
      reload();
    } catch (e) {
      if (isSessionExpiredError(e)) {
        handleSessionExpired();
        return;
      }
      showError(describeError(e, "Couldn’t revoke the invitation. Try again."));
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Users</h1>
        <Link className="ds-button" data-intent="primary" to="/users/invite">Invite with SSO</Link>
      </div>
      <TabNav label="Users sections" items={USER_TABS} />
      <Notice notice={notice} onDismiss={dismiss} />
      <section aria-labelledby="invitations-heading">
        <h2 id="invitations-heading">Invitations</h2>
        {state.status === "loading" && <LoadingState label="Loading invitations…" />}
        {state.status === "error" && <ErrorState title="Couldn’t load invitations" message={state.message} onRetry={reload} />}
        {state.status === "success" && (() => {
          const rows = state.data.filter((i) => filter === "all" || i.status === filter);
          return (
            <>
              <div className="mb-3 flex flex-col gap-1">
                <label htmlFor="invitation-status" className="font-medium">Status</label>
                <select id="invitation-status" className="ds-select w-fit" value={filter}
                  onChange={(e) => { setFilter(e.target.value as Filter); }}>
                  <option value="pending">Pending</option>
                  <option value="accepted">Accepted</option>
                  <option value="expired">Expired</option>
                  <option value="revoked">Revoked</option>
                  <option value="all">All</option>
                </select>
              </div>
              {rows.length === 0 ? (
                <EmptyState title={state.data.length === 0 ? "No invitations yet." : "No invitations match."}
                  description="An invitation lets someone register with SSO. No email is sent."
                  action={<Link className="ds-button" data-intent="primary" to="/users/invite">Invite with SSO</Link>} />
              ) : (
                <div className="ds-table-wrap">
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
                      {rows.map((inv) => (
                        <tr key={inv.id}>
                          <td data-label="Email" className="max-w-xs whitespace-normal [overflow-wrap:anywhere]">{inv.email}</td>
                          <td data-label="Role"><RoleBadge role={inv.role} /></td>
                          <td data-label="Status"><InvitationBadge status={inv.status} /></td>
                          <td data-label="Expires"><DateCell iso={inv.expires_at} /></td>
                          <td data-label="Actions">
                            {inv.status === "pending" && (
                              <button className="ds-button" data-intent="secondary" type="button"
                                aria-label={`Revoke invitation for ${inv.email}`}
                                onClick={() => { setPending(inv); }}>
                                Revoke
                              </button>
                            )}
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
      {pending && (
        <ConfirmDialog title="Revoke this invitation?" confirmLabel="Revoke invitation" danger busy={busy}
          body={<p>{pending.email} will no longer be able to register with this invitation. You can invite them again later.</p>}
          onConfirm={() => void revoke(pending)} onCancel={() => { setPending(null); }} />
      )}
    </div>
  );
}
