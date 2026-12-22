import type { JSX } from "react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { ApiError } from "../api/client";
import { describeError } from "../api/errorText";
import { useAuth } from "../auth/AuthContext";
import { InlineAlert } from "../components/InlineAlert";
import { PasswordField } from "../components/PasswordField";

const MIN_PASSWORD_LENGTH = 12;
const FIELD_IDS = ["current-password", "new-password", "confirm-password"] as const;
type FieldId = (typeof FIELD_IDS)[number];
const lengthError = `The new password must be at least ${String(MIN_PASSWORD_LENGTH)} characters.`;
type Errors = Partial<Record<FieldId, string>>;

// Shown instead of every other screen while the bootstrap admin still holds the password from
// the deployment settings; the server rejects all other routes until this succeeds.
export function ChangePasswordScreen(): JSX.Element {
  const { username, changePassword, logout } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  // Focus the first failing field only after a submit, never while the user tabs through blur checks.
  const [focusFirst, setFocusFirst] = useState(0);
  useEffect(() => {
    if (focusFirst === 0) return;
    const first = FIELD_IDS.find((id) => errors[id]);
    if (first) document.getElementById(first)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusFirst]);

  function clear(id: FieldId): void {
    setErrors((e) => ({ ...e, [id]: undefined }));
    setFormError(null);
  }

  function confirmError(nextValue: string, confirmValue: string): string | undefined {
    return confirmValue !== "" && nextValue !== confirmValue ? "The new passwords do not match." : undefined;
  }

  function validate(): Errors {
    return {
      "new-password":
        next.length < MIN_PASSWORD_LENGTH
          ? lengthError
          : next === current
            ? "The new password must differ from the current one."
            : undefined,
      "confirm-password": next !== confirm ? "The new passwords do not match." : undefined,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    const found = validate();
    if (found["new-password"] || found["confirm-password"]) {
      setErrors(found);
      setFocusFirst((n) => n + 1);
      return;
    }
    setSubmitting(true);
    setErrors({});
    setFormError(null);
    try {
      await changePassword(current, next);
    } catch (e) {
      const message = describeError(e, "Could not change the password. Try again.");
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) {
        setErrors({ [e.detail.startsWith("current password") ? "current-password" : "new-password"]: message });
        setFocusFirst((n) => n + 1);
      } else {
        setFormError(message);
      }
      setSubmitting(false);
    }
  }

  
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form
        className="flex w-96 max-w-full flex-col gap-3 ds-card p-8"
        onSubmit={(event) => void handleSubmit(event)}
        aria-describedby={formError ? "change-password-error" : undefined}
      >
        <h1 className="text-center">Choose your password</h1>
        <p className="text-muted">
          You are signed in as <strong>{username}</strong> with the bootstrap password from your
          deployment settings. That password sits in plain text in configuration files, so you
          must replace it before you can use the admin area.
        </p>
        {/* Lets password managers save the new password under the right account. */}
        <input className="sr-only" type="text" name="username" autoComplete="username" value={username ?? ""}
          readOnly tabIndex={-1} aria-hidden="true" />
        <PasswordField id="current-password" label="Current password" autoComplete="current-password" required
          value={current} onChange={(v) => { setCurrent(v); clear("current-password"); }}
          readOnly={submitting} error={errors["current-password"]} announce />
        <div onBlur={() => { setErrors((e) => ({ ...e, "new-password": next !== "" && next.length < MIN_PASSWORD_LENGTH ? lengthError : e["new-password"] })); }}>
        <PasswordField id="new-password" label="New password" autoComplete="new-password" required
          minLength={MIN_PASSWORD_LENGTH}
          hint={`At least ${String(MIN_PASSWORD_LENGTH)} characters, and different from your current password.`}
          value={next} onChange={(v) => { setNext(v); clear("new-password"); }}
          readOnly={submitting} error={errors["new-password"]} announce />
        </div>
        {/* The field has no onBlur prop; blur bubbles, so validate the confirmation as focus leaves. */}
        <div onBlur={() => { setErrors((e) => ({ ...e, "confirm-password": confirmError(next, confirm) })); }}>
          <PasswordField id="confirm-password" label="Confirm new password" autoComplete="new-password" required
            value={confirm} onChange={(v) => { setConfirm(v); clear("confirm-password"); }}
            readOnly={submitting} error={errors["confirm-password"]} announce />
        </div>
        {formError && <InlineAlert kind="error"><span id="change-password-error">{formError}</span></InlineAlert>}
        <button className="ds-button" data-intent="primary" type="submit" aria-disabled={submitting}>
          {submitting ? "Saving…" : "Set password"}
        </button>
        <button className="ds-button self-center" data-intent="ghost" type="button" onClick={() => void logout()}>
          Sign out
        </button>
      </form>
    </div>
  );
}
