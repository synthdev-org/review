import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";

import { ApiError } from "../api/client";
import { describeError } from "../api/errorText";
import { getOidcConfig } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { PasswordField } from "../components/PasswordField";

// US-A1: username + password login, no indication of whether a username
// exists (the server already guarantees this — see
// apps/admin_api/auth_routes.py's dummy constant-cost verify path; this
// screen just needs to not add its own leak, e.g. by phrasing the error
// message differently for the two cases, which it doesn't).
const DEFAULT_LOCKOUT = "Too many sign-in attempts. Wait up to 15 minutes before trying again, or ask an admin.";

// The api client sets retryAfterSeconds from the 429's Retry-After header; this screen counts it
// down, and states the generic lockout when the header is absent.
function retryAfterSeconds(error: unknown): number | null {
  const value = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

export function LoginScreen(): JSX.Element {
  const { status, login, sessionExpired } = useAuth();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [searchParams] = useSearchParams();
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  // Polite announcements for the cooldown: said at the start and the end, not every second.
  const [announce, setAnnounce] = useState("");
  const ssoError = useRef<HTMLParagraphElement>(null);

  // US-A24: the SSO link only appears when the server has OIDC configured.
  // A failed lookup just leaves it hidden; local login is unaffected.
  useEffect(() => {
    getOidcConfig()
      .then((config) => { setSsoEnabled(config.enabled); })
      .catch(() => { setSsoEnabled(false); });
  }, []);

  // Cooldown after a 429 that told us how long to wait.
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => {
      setWait((w) => w - 1);
      if (wait === 1) setAnnounce("You can try signing in again now.");
    }, 1000);
    return () => { clearTimeout(timer); };
  }, [wait]);

  // Move focus to the failing field so keyboard/screen-reader users land on the error.
  useEffect(() => {
    if (error !== null) document.getElementById("password")?.focus();
  }, [error]);

  // A role=alert present at first paint is not announced: move focus to it instead.
  const ssoCode = searchParams.get("error");
  useEffect(() => {
    if (ssoCode) ssoError.current?.focus();
  }, [ssoCode]);

  if (status === "authenticated") {
    const from = (location.state as { from?: { pathname: string } } | null)?.from;
    return <Navigate to={from?.pathname ?? "/dashboard"} replace />;
  }

  const ssoErrorMessage = new Map([
    ["sso_failed", "Sign-in didn\u2019t complete. Try again or contact an admin."],
    ["not_invited", "You are not invited yet. Ask an admin to invite your email address."],
  ]).get(searchParams.get("error") ?? "");
  const blocked = submitting || wait > 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (wait > 0) setAnnounce(`Please wait. You can try again in ${String(wait)} seconds.`);
    if (blocked) return;
    setAnnounce("");
    setSubmitting(true);
    setError(null);
    try {
      await login(username, password);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        const seconds = retryAfterSeconds(e);
        if (seconds) setWait(seconds);
        setError(seconds ? `Too many sign-in attempts. Try again in ${String(seconds)} seconds.` : DEFAULT_LOCKOUT);
      } else if (e instanceof ApiError && e.status === 401) {
        setError("Could not sign in. Check your username and password, or ask an admin.");
      } else {
        setError(describeError(e, "Could not sign in. Try again in a moment."));
      }
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form
        className="flex w-96 max-w-full flex-col gap-3 ds-card p-8"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <h1 className="text-center">Sign in to Review</h1>
        {sessionExpired && (
          <p role="status" className="text-sm text-muted">
            Your session expired. Sign in again to continue.
          </p>
        )}
        {ssoErrorMessage && (
          <p ref={ssoError} tabIndex={-1} role="alert" className="font-semibold text-danger">
            <span className="mr-1">Error:</span>{ssoErrorMessage}
          </p>
        )}
        <p className="text-sm text-muted">
          First time here? Use the bootstrap username and password your operator set for this
          deployment. You will be asked to choose a new password.
        </p>
        {error && (
          <p id="login-error" role="alert" className="font-semibold text-danger">
            <span className="mr-1">Error:</span>{error}
          </p>
        )}
        <p role="status" className="sr-only">{announce}</p>
        <div className="flex flex-col gap-1">
          <label htmlFor="username">Username</label>
          <input className="ds-input"
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={username}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
            onChange={(event) => { setUsername(event.target.value); setError(null); }}
            readOnly={submitting}
          />
        </div>
        <PasswordField
          id="password"
          label="Password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(v) => { setPassword(v); setError(null); }}
          readOnly={submitting}
          invalid={error !== null}
          describedBy={error ? "login-error" : undefined}
        />
        <button className="ds-button" data-intent="primary" type="submit" aria-disabled={blocked}>
          {submitting ? "Signing in…" : wait > 0 ? `Try again in ${String(wait)}s` : "Sign in"}
        </button>
        {ssoEnabled && (
          <>
            <div className="flex items-center gap-2 text-sm text-muted" aria-hidden="true">
              <span className="h-px flex-1 bg-border" />
              or
              <span className="h-px flex-1 bg-border" />
            </div>
            {/* A plain link: the server answers with a redirect to the provider. */}
            <a className="ds-button" data-intent="secondary" href="/api/v1/auth/oidc/login">
              Sign in with SSO
            </a>
          </>
        )}
        <details className="text-sm text-muted">
          <summary className="cursor-pointer">Where do I find the bootstrap credentials?</summary>
          <p className="mt-1">
            They are the <code>REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_USERNAME</code> and <code>…_PASSWORD</code> settings,
            in the <code>.env</code> file or your secrets manager.
          </p>
        </details>
      </form>
    </div>
  );
}
