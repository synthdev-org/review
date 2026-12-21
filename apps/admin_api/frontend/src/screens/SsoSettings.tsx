import type { JSX } from "react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import * as api from "../api/endpoints";
import type { SsoConfigView, SsoTestResult } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { PasswordField } from "../components/PasswordField";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";

const DOMAIN_HELP =
  "People at this domain can register themselves as Viewers. Leave empty to allow invited people only.";
const FIELDS = ["issuer", "client_id", "client_secret", "scopes", "allowed_email_domain"] as const;
type Field = (typeof FIELDS)[number];

// 422 detail is "<field>: <message>; ..." (same shape as the product knowledge routes).
function mapFieldErrors(detail: string): Map<Field, string> {
  const errors = new Map<Field, string>();
  for (const part of detail.split("; ")) {
    const sep = part.indexOf(": ");
    const field = FIELDS.find((name) => name === part.slice(0, sep));
    if (sep > 0 && field && !errors.has(field)) errors.set(field, part.slice(sep + 2));
  }
  return errors;
}

const COPIED_MS = 2000;

function issuerProblem(value: string): string | undefined {
  if (value.trim() === "") return undefined;
  try {
    return new URL(value.trim()).protocol === "https:" ? undefined : "Use an https:// address.";
  } catch {
    return "Enter a full address such as https://idp.example.com.";
  }
}

// US-S1/S2: Admin-only SSO connection settings. The client secret is write-only.
export function SsoSettingsScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [view, setView] = useState<SsoConfigView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [scopes, setScopes] = useState("");
  const [domain, setDomain] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Map<Field, string>>(new Map());
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [testResult, setTestResult] = useState<SsoTestResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [tested, setTested] = useState<{ issuer: string; ok: boolean } | null>(null);
  const [issuerError, setIssuerError] = useState<string | undefined>();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const apply = useCallback((next: SsoConfigView) => {
    setView(next);
    setIssuer(next.issuer);
    setClientId(next.client_id);
    setScopes(next.scopes);
    setDomain(next.allowed_email_domain ?? "");
    setEnabled(next.enabled);
    setSecret("");
    setReplacing(false);
  }, []);

  const load = useCallback(() => {
    setLoadError(null);
    api.getSsoConfig().then(apply).catch((error: unknown) => {
      if (isSessionExpiredError(error)) handleSessionExpired();
      else setLoadError(describeError(error, "Could not load the SSO settings. Try again."));
    });
  }, [apply, handleSessionExpired]);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  // Focus the first invalid field, in form order.
  useEffect(() => {
    const first = FIELDS.find((name) => fieldErrors.has(name));
    if (first) formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  }, [fieldErrors]);

  useEffect(() => {
    if (testResult) resultRef.current?.focus();
  }, [testResult]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => { setCopied(false); }, COPIED_MS);
    return () => { clearTimeout(timer); };
  }, [copied]);

  // Native modal dialog: the browser traps focus and closes on Escape; we hand focus back on close.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!confirming || !dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (typeof dialog.close === "function") dialog.close();
      opener?.focus();
    };
  }, [confirming]);

  if (!isAdmin) {
    return (
      <div>
        <h1>Single sign-on</h1>
        <EmptyState title="Not available for your role." description="Single sign-on settings require the Admin role." />
      </div>
    );
  }
  if (loadError) {
    return (<div><h1>Single sign-on</h1><ErrorState message={loadError} onRetry={load} /></div>);
  }
  if (!view) {
    return (<div><h1>Single sign-on</h1><LoadingState /></div>);
  }

  const locked = saving || !view.key_available;
  const issuerChanged = view.configured && issuer.trim() !== view.issuer;
  const lastTest = tested && tested.issuer === issuer.trim() ? (tested.ok ? "passed" : "failed") : "not run";
  // Never enable blind: a new or changed issuer needs a passed test; an already-enabled one may stay.
  const canEnable = lastTest === "passed" || (view.enabled && !issuerChanged && lastTest !== "failed");
  const enableLocked = locked || (!enabled && !canEnable);
  const edit = (): void => { setSaved(false); };

  async function save(): Promise<void> {
    setConfirming(false);
    setIssuerError(undefined);
    setSaving(true);
    setFieldErrors(new Map());
    setFormError(null);
    setSaved(false);
    try {
      const next = await api.saveSsoConfig({
        issuer: issuer.trim(),
        client_id: clientId.trim(),
        ...(secret ? { client_secret: secret } : {}),
        scopes: scopes.trim(),
        allowed_email_domain: domain.trim() === "" ? null : domain.trim(),
        enabled,
      });
      apply(next);
      setTestResult(null);
      setSaved(true);
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      const mapped = error instanceof ApiError && error.status === 422 ? mapFieldErrors(error.detail) : new Map<Field, string>();
      setFieldErrors(mapped);
      if (mapped.size === 0) setFormError(describeError(error, "Could not save the SSO settings. Try again."));
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const problem = issuerProblem(issuer);
    if (problem) {
      setIssuerError(problem);
      formRef.current?.querySelector<HTMLElement>('[name="issuer"]')?.focus();
      return;
    }
    if (issuerChanged) setConfirming(true);
    else void save();
  }

  async function runTest(): Promise<void> {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testSsoConnection(issuer.trim() || undefined);
      setTested({ issuer: issuer.trim(), ok: result.ok });
      setTestResult(result);
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      setTested({ issuer: issuer.trim(), ok: false });
      setTestResult({
        ok: false,
        step: null,
        reason: null,
        message:
          error instanceof ApiError && error.status === 429
            ? "Too many tests. Wait a minute and try again."
            : describeError(error, "The test could not run. Try again."),
      });
    } finally {
      setTesting(false);
    }
  }

  async function copyRedirect(): Promise<void> {
    try {
      await navigator.clipboard.writeText(view?.redirect_uri ?? "");
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function textField(name: Field, label: string, value: string, set: (v: string) => void, extra?: { help?: string; required?: boolean; url?: boolean }): JSX.Element {
    const err = fieldErrors.get(name) ?? (name === "issuer" ? issuerError : undefined);
    const describedBy = [err ? `sso-${name}-error` : "", extra?.help ? `sso-${name}-help` : ""].filter(Boolean).join(" ") || undefined;
    return (
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor={`sso-${name}`}>{label}</label>
        <input className="ds-input" id={`sso-${name}`} name={name} type={extra?.url ? "url" : "text"}
          {...(extra?.url ? { inputMode: "url" as const, onBlur: () => { setIssuerError(issuerProblem(value)); } } : {})}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required={extra?.required} value={value} readOnly={locked}
          aria-invalid={err ? true : undefined} aria-describedby={describedBy}
          onChange={(event) => {
            set(event.target.value);
            edit();
            if (name === "issuer") setIssuerError(undefined);
          }} />
        {extra?.help && <span id={`sso-${name}-help`} className="text-sm text-muted">{extra.help}</span>}
        {err && <span id={`sso-${name}-error`} className="text-sm font-semibold text-danger">{err}</span>}
      </div>
    );
  }

  const secretErr = fieldErrors.get("client_secret");
  // The saved secret is never sent to a different issuer or client: re-enter it when either changes.
  const credentialsChanged = view.secret_set && (issuerChanged || clientId.trim() !== view.client_id);
  const showSecretInput = !view.secret_set || replacing || credentialsChanged;

  return (
    <div>
      <h1>Single sign-on</h1>
      {!view.key_available && (
        <div role="status" className="mb-4 ds-card p-4">
          <p className="font-semibold">SSO can&rsquo;t be configured yet.</p>
          <p>
            The server has no encryption key for the client secret. Ask your operator to set the secret key
            (see the admin guide), then reload this page. The fields below are read-only until then.
          </p>
        </div>
      )}
      {view.key_available && !view.configured && (
        <p className="mb-4 text-muted">SSO is not set up. Local sign-in still works.</p>
      )}
      <form ref={formRef} className="max-w-xl" onSubmit={handleSubmit}>
        <section aria-labelledby="sso-registration-step" className="mb-6">
          <h2 id="sso-registration-step">Step 1: register this redirect URI at your identity provider</h2>
          <div className="mb-3 flex flex-col gap-1">
            <label htmlFor="sso-redirect">Redirect URI</label>
            <div className="flex flex-wrap gap-2">
              <input className="ds-input min-w-0 flex-1" id="sso-redirect" type="text" readOnly value={view.redirect_uri || "Not available: the operator has not set the public URL"} />
              <button className="ds-button" data-intent="secondary" type="button" disabled={!view.redirect_uri} onClick={() => void copyRedirect()}>
                Copy
              </button>
            </div>
            <span role="status" className="text-sm text-muted">{copied ? "Copied" : ""}</span>
          </div>
        </section>
        <section aria-labelledby="sso-connection" className="mb-6">
          <h2 id="sso-connection">Step 2: enter the connection details</h2>
          {textField("issuer", "Issuer URL", issuer, setIssuer, { required: true, url: true })}
          {textField("client_id", "Client ID", clientId, setClientId, { required: true })}
          {showSecretInput ? (
            <>
              <PasswordField id="sso-client_secret" name="client_secret" label="Client secret"
                autoComplete="new-password" required={!view.secret_set || credentialsChanged}
                value={secret} readOnly={locked} error={secretErr}
                onChange={(v) => { setSecret(v); edit(); }} />
              {replacing && (
                <button className="ds-button mb-3 self-start" data-intent="ghost" type="button" disabled={locked}
                  onClick={() => { setReplacing(false); setSecret(""); edit(); }}>
                  Keep saved secret
                </button>
              )}
            </>
          ) : (
            <div className="mb-3 flex flex-col gap-1">
              <span id="sso-secret-label">Client secret</span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="ds-badge" data-intent="success">Secret saved</span>
                <button className="ds-button" data-intent="secondary" type="button" disabled={locked}
                  onClick={() => { setReplacing(true); edit(); }}>
                  Replace
                </button>
              </div>
            </div>
          )}
          {textField("scopes", "Scopes", scopes, setScopes, { help: "Space-separated. openid and email are required." })}
          {textField("allowed_email_domain", "Allowed email domain", domain, setDomain, { help: DOMAIN_HELP })}
        </section>
        <section aria-labelledby="sso-test" className="mb-6">
          <h2 id="sso-test">Step 3: test the connection</h2>
          <p className="mb-3 text-sm text-muted">
            Checks that the issuer&rsquo;s discovery document and signing keys can be fetched. It does not check
            the client ID, the client secret or the redirect URI.
          </p>
          <button className="ds-button" data-intent="secondary" type="button"
            disabled={testing || saving || !view.key_available || issuer.trim() === ""} onClick={() => void runTest()}>
            {testing ? "Testing…" : "Test connection"}
          </button>
          <div ref={resultRef} tabIndex={-1} role={testResult && !testResult.ok ? "alert" : "status"} className="mt-3">
            {testResult && (
              <p className={testResult.ok ? "font-semibold text-success" : "font-semibold text-danger"}>
                {testResult.ok ? "Connection works. " : "Connection failed. "}{testResult.message}
              </p>
            )}
          </div>
        </section>
        <section aria-labelledby="sso-status" className="mb-6">
          <h2 id="sso-status">Step 4: turn it on</h2>
          <div className="mb-1 flex min-h-11 items-center gap-2">
            <input id="sso-enabled" type="checkbox" checked={enabled} disabled={enableLocked}
              aria-describedby="sso-enabled-help"
              onChange={(event) => { setEnabled(event.target.checked); edit(); }} />
            <label htmlFor="sso-enabled">Enabled</label>
            <span className="ds-badge" data-intent={lastTest === "passed" ? "success" : lastTest === "failed" ? "danger" : "neutral"}>
              Last test: {lastTest}
            </span>
          </div>
          <p id="sso-enabled-help" className="mb-3 text-sm text-muted">
            Test the connection before enabling. Turning this on affects every sign-in immediately.
            {lastTest === "failed" && " The last test failed, so it can't be enabled until a test passes."}
            {lastTest === "not run" && !enabled && " Run a test to unlock this switch."}
          </p>
        </section>
        {confirming && (
        <dialog ref={dialogRef} aria-labelledby="sso-confirm-title" aria-describedby="sso-confirm-body"
          className="m-auto ds-card p-4"
          onCancel={(event) => { event.preventDefault(); setConfirming(false); }}>
              <h2 id="sso-confirm-title" className="font-semibold">Change the issuer?</h2>
              <p id="sso-confirm-body">
                People who already signed in with SSO are linked to the current issuer. After this change they
                will need to be linked again.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="ds-button" data-intent="primary" type="button" data-autofocus onClick={() => { setConfirming(false); }}>
                  Keep editing
                </button>
                <button className="ds-button" data-intent="danger" type="button" onClick={() => void save()}>
                  Save anyway
                </button>
              </div>
        </dialog>
        )}
        {formError && <p role="alert" className="mb-3 font-semibold text-danger">{formError}</p>}
        {saved && <p role="status" className="mb-3 font-semibold text-success">Saved.</p>}
        <button className="ds-button" data-intent="primary" type="submit" disabled={locked}>
          {saving ? "Saving…" : "Save"}
        </button>
      </form>
    </div>
  );
}
