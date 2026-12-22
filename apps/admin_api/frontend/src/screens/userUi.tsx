// Pieces shared by the user screens: roles, guard-error text, badges and dates.
import type { JSX } from "react";

import { describeError } from "../api/errorText";
import { StatusBadge } from "../components/StatusBadge";
import type { InvitationStatus } from "../api/types";

export const ROLE_OPTIONS = [
  { value: "viewer", label: "Viewer", description: "Can see reviews and settings. Cannot change anything or see other users." },
  { value: "admin", label: "Admin", description: "Can change settings, memory and rules, and manage users." },
];

export const USER_TABS = [
  { to: "/users", label: "Accounts", end: true },
  { to: "/users/invitations", label: "Invitations" },
];

export const ADD_USER_TABS = [
  { to: "/users/new", label: "Create account" },
  { to: "/users/invite", label: "Invite with SSO" },
];

const GUARD_TEXT: Record<string, string> = {
  last_active_admin: "This is the last active admin, so it can't be changed. Make another user an admin first.",
  cannot_change_own_role: "You can't change your own role. Ask another admin.",
  cannot_deactivate_self: "You can't deactivate your own account. Ask another admin.",
};

export function userError(e: unknown, fallback: string): string {
  const text = describeError(e, fallback);
  return GUARD_TEXT[text] ?? text;
}

export function RoleBadge({ role }: { role: string }): JSX.Element {
  return <StatusBadge intent={role === "admin" ? "info" : "neutral"}>{role === "admin" ? "Admin" : "Viewer"}</StatusBadge>;
}

const INVITATION_INTENT = { pending: "info", accepted: "success", revoked: "danger", expired: "neutral" } as const;
const INVITATION_LABEL = { pending: "Pending", accepted: "Accepted", revoked: "Revoked", expired: "Expired" } as const;

export function InvitationBadge({ status }: { status: InvitationStatus }): JSX.Element {
  return <StatusBadge intent={INVITATION_INTENT[status]}>{INVITATION_LABEL[status]}</StatusBadge>;
}

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000]];

/** "in 3 days" / "2 hours ago", with the exact date and time as the tooltip. */
export function DateCell({ iso }: { iso: string }): JSX.Element {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return <span className="text-muted">Unknown</span>;
  const diff = then.getTime() - Date.now();
  const [unit, ms] = UNITS.find(([, size]) => Math.abs(diff) >= size) ?? UNITS[2];
  return <time dateTime={iso} title={then.toLocaleString()}>{RELATIVE.format(Math.round(diff / ms), unit)}</time>;
}
