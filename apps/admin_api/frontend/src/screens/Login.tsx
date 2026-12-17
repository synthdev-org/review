import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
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
  const { status, login } = useAuth();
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

  if (status === "authenticated") {
    const from = (location.state as { from?: { pathname: string } } | null)?.from;
    return <Navigate to={from?.pathname ?? "/dashboard"} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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

  const submitting = submitState.kind === "submitting";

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
            disabled={submitting}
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
            disabled={submitting}
          />
        </div>
        {searchParams.get("error") === "sso_failed" && submitState.kind !== "error" && (
          <p id="login-error" role="alert" className="font-semibold text-danger">
            Single sign-on failed. Contact an administrator if you should have access.
          </p>
        )}
        {submitState.kind === "error" && (
          <p id="login-error" role="alert" className="font-semibold text-danger">
            {submitState.message}
          </p>
        )}
        <button className="ds-button" data-intent="primary" type="submit" disabled={submitting}>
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
