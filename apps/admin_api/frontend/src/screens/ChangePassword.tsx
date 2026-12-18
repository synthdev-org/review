import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";

const MIN_PASSWORD_LENGTH = 12;

// Shown instead of every other screen while the bootstrap admin still holds the password from
// `.env`; the server rejects all other routes until this succeeds.
export function ChangePasswordScreen(): JSX.Element {
  const { username, changePassword, logout } = useAuth();
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (error !== null) errorRef.current?.focus();
  }, [error]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    if (next !== confirm) {
      setError("The new passwords do not match.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await changePassword(current, next);
    } catch (e) {
      setError(e instanceof ApiError ? e.detail : "something went wrong");
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form
        className="flex w-96 max-w-full flex-col gap-3 ds-card p-8"
        onSubmit={(event) => void handleSubmit(event)}
        aria-describedby="change-password-error"
      >
        <h1 className="text-center">Choose your password</h1>
        <p className="text-muted">
          You are signed in as <strong>{username}</strong> with the bootstrap password from your
          <code> .env</code> file. Choose a new password to continue.
        </p>
        <div className="flex flex-col gap-1">
          <label htmlFor="current-password">Current password</label>
          <input className="ds-input" id="current-password" type="password" autoComplete="current-password"
            required value={current} onChange={(e) => { setCurrent(e.target.value); }} readOnly={submitting} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="new-password">New password</label>
          <input className="ds-input" id="new-password" type="password" autoComplete="new-password"
            required minLength={MIN_PASSWORD_LENGTH} aria-describedby="new-password-hint"
            value={next} onChange={(e) => { setNext(e.target.value); }} readOnly={submitting} />
          <span id="new-password-hint" className="text-sm text-muted">
            At least {MIN_PASSWORD_LENGTH} characters.
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="confirm-password">Confirm new password</label>
          <input className="ds-input" id="confirm-password" type="password" autoComplete="new-password"
            required value={confirm} onChange={(e) => { setConfirm(e.target.value); }} readOnly={submitting} />
        </div>
        {error !== null && (
          <p id="change-password-error" ref={errorRef} tabIndex={-1} role="alert" className="font-semibold text-danger">
            {error}
          </p>
        )}
        <button className="ds-button" data-intent="primary" type="submit" aria-disabled={submitting}>
          {submitting ? "Saving…" : "Set password"}
        </button>
        <button className="ds-button" data-intent="secondary" type="button" onClick={() => void logout()}>
          Sign out
        </button>
      </form>
    </div>
  );
}
