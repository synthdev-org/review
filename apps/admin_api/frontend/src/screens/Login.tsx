import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";

import { ApiError } from "../api/client";
import { getOidcConfig } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";

// US-A1: username + password login, no indication of whether a username
// exists (the server already guarantees this — see
// apps/admin_api/auth_routes.py's dummy constant-cost verify path; this
// screen just needs to not add its own leak, e.g. by phrasing the error
// message differently for the two cases, which it doesn't).
export function LoginScreen(): JSX.Element {
  const { status, login, sessionExpired } = useAuth();
  const errorRef = useRef<HTMLParagraphElement>(null);
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [searchParams] = useSearchParams();
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [submitState, setSubmitState] = useState<
    { kind: "idle" } | { kind: "submitting" } | { kind: "error"; message: string }
  >({ kind: "idle" });

  // US-A24: the SSO link only appears when the server has OIDC configured.
  // A failed lookup just leaves it hidden; local login is unaffected.
  useEffect(() => {
    getOidcConfig()
      .then((config) => { setSsoEnabled(config.enabled); })
      .catch(() => { setSsoEnabled(false); });
  }, []);

  // Move focus to the error so keyboard/screen-reader users land on it.
  useEffect(() => {
    if (submitState.kind === "error") errorRef.current?.focus();
  }, [submitState]);

  if (status === "authenticated") {
    const from = (location.state as { from?: { pathname: string } } | null)?.from;
    return <Navigate to={from?.pathname ?? "/dashboard"} replace />;
  }

  const ssoErrorMessage = new Map([
    ["sso_failed", "Sign-in didn\u2019t complete. Try again or contact an admin."],
    ["not_invited", "You are not invited yet. Ask an admin to invite your email address."],
  ]).get(searchParams.get("error") ?? "");
  const submitting = submitState.kind === "submitting";

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setSubmitState({ kind: "submitting" });
    try {
      await login(username, password);
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.status === 429
            ? "Too many login attempts. Please wait before trying again."
            : error.detail
          : "something went wrong";
      setSubmitState({ kind: "error", message });
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form
        className="flex w-80 max-w-full flex-col gap-3 ds-card p-8"
        onSubmit={(event) => void handleSubmit(event)}
        aria-describedby="login-error"
      >
        <h1 className="text-center">review</h1>
        <div className="mb-3 flex max-w-sm flex-col gap-1">
          <label htmlFor="username">Username</label>
          <input className="ds-input"
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            required
            value={username}
            onChange={(event) => { setUsername(event.target.value); }}
            readOnly={submitting}
          />
        </div>
        <div className="mb-3 flex max-w-sm flex-col gap-1">
          <label htmlFor="password">Password</label>
          <input className="ds-input"
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => { setPassword(event.target.value); }}
            readOnly={submitting}
          />
        </div>
        <p className="text-sm text-muted">
          First time here? Use the bootstrap username and password from your <code>.env</code> file.
        </p>
        {ssoErrorMessage && submitState.kind !== "error" && (
          <p id="login-error" role="alert" className="font-semibold text-danger">
            {ssoErrorMessage}
          </p>
        )}
        {sessionExpired && submitState.kind !== "error" && (
          <p role="status" className="font-semibold text-danger">
            Your session expired. Sign in again to continue.
          </p>
        )}
        {submitState.kind === "error" && (
          <p id="login-error" ref={errorRef} tabIndex={-1} role="alert" className="font-semibold text-danger">
            {submitState.message}
          </p>
        )}
        <button className="ds-button" data-intent="primary" type="submit" aria-disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>
        {ssoEnabled && (
          // A plain link: the server answers with a redirect to the provider.
          <a className="ds-button" data-intent="secondary" href="/api/v1/auth/oidc/login">
            Sign in with SSO
          </a>
        )}
      </form>
    </div>
  );
}
