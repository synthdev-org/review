import type { JSX } from "react";
import type { ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { ChangePasswordScreen } from "../screens/ChangePassword";
import { ErrorState, LoadingState } from "./StateViews";
import { Layout } from "./Layout";

/** Without children it is a layout route: it renders the matched child route
 * through an <Outlet/>, so the sidebar stays mounted across navigation.
 * Gates every screen behind a resolved session — shows a loading state
 * while the initial `GET /api/v1/auth/session` check is in flight
 * (US-A6), and redirects to `/login` (preserving the originally-requested
 * path so a bookmark/deep-link survives a fresh login) once it resolves to
 * "unauthenticated," including mid-session expiry (US-A2). */
export function ProtectedRoute({ children }: { children?: ReactNode }): JSX.Element {
  const { status, retry, mustChangePassword } = useAuth();
  const location = useLocation();

  if (status === "checking") {
    return (
      <main id="main-content">
        <h1>Checking your session</h1>
        <LoadingState label="Checking your session…" />
      </main>
    );
  }

  if (status === "error") {
    return (
      <main id="main-content">
        <h1>Session check failed</h1>
        <ErrorState
          title="We could not confirm your session"
          message="The server did not answer, so we do not know if you are still signed in. Try again."
          onRetry={retry}
        />
        <p><Link to="/login">Go to sign in</Link></p>
      </main>
    );
  }

  if (status === "unauthenticated") {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // The server rejects every other route until this is done, so show only this screen.
  if (mustChangePassword) {
    return <ChangePasswordScreen />;
  }

  return <Layout>{children ?? <Outlet />}</Layout>;
}
