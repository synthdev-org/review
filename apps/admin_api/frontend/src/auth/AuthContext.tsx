// Session state for the whole app — one source of truth for "who is
// signed in and what role do they hold." Every screen
// reads the current role from here (never re-derives it) to decide
// whether to disable/hide a mutating control (US-A5's "Viewer never sees a
// clickable-but-failing control" UX rule).
import type { JSX } from "react";
import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { isSessionExpiredError } from "../api/client";
import * as api from "../api/endpoints";
import type { Role } from "../api/types";

export type AuthStatus = "checking" | "authenticated" | "unauthenticated" | "error";

export interface AuthState {
  status: AuthStatus;
  username: string | null;
  role: Role | null;
  isAdmin: boolean;
  /** True while the bootstrap admin still has to choose their own password. */
  mustChangePassword: boolean;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Called by any screen's data hook when a request comes back 401 mid-session
   * (US-A2's idle-expiry / a revoked session) — routes the whole app back to
   * "unauthenticated" without a full page reload, preserving whatever the
   * router itself can preserve. */
  handleSessionExpired: () => void;
  /** True after a mid-session 401, so /login can say why the user is back. */
  sessionExpired: boolean;
  /** Re-run the session check after a non-401 failure (status "error"). */
  retry: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const [status, setStatus] = useState<AuthStatus>("checking");
  const [username, setUsername] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);

  const [sessionExpired, setSessionExpired] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStatus("checking");
    api
      .getSession()
      .then((session) => {
        if (cancelled) return;
        setUsername(session.username);
        setRole(session.role);
        setMustChangePassword(session.must_change_password);
        setStatus("authenticated");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Only a 401 means signed out; 5xx/network failures keep the session and offer a retry.
        setStatus(isSessionExpiredError(error) ? "unauthenticated" : "error");
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => { setAttempt((n) => n + 1); }, []);

  const login = useCallback(async (loginUsername: string, password: string) => {
    const session = await api.login(loginUsername, password);
    setUsername(session.username);
    setRole(session.role);
    setMustChangePassword(session.must_change_password);
    setSessionExpired(false);
    setStatus("authenticated");
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const session = await api.changePassword(currentPassword, newPassword);
    setMustChangePassword(session.must_change_password);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUsername(null);
      setRole(null);
      setStatus("unauthenticated");
    }
  }, []);

  const handleSessionExpired = useCallback(() => {
    setSessionExpired(true);
    setUsername(null);
    setRole(null);
    setStatus("unauthenticated");
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      status,
      username,
      role,
      isAdmin: role === "admin",
      mustChangePassword,
      changePassword,
      login,
      logout,
      handleSessionExpired,
      sessionExpired,
      retry,
    }),
    [status, username, role, mustChangePassword, changePassword, login, logout, handleSessionExpired, sessionExpired, retry]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (context === null) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
