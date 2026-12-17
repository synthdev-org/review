import type { JSX } from "react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, isSessionExpiredError } from "../api/client";
import * as api from "../api/endpoints";
import type { SsoConfigView, SsoTestResult } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";

const UNREACHABLE = "Couldn’t reach the server. Check your connection and try again.";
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

function isOffline(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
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
      else setLoadError(isOffline(error) ? UNREACHABLE : error instanceof ApiError ? error.detail : "load failed");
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

  async function save(): Promise<void> {
    setConfirming(false);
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
      if (mapped.size === 0) setFormError(isOffline(error) ? UNREACHABLE : error instanceof ApiError ? error.detail : "save failed");
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (issuerChanged) setConfirming(true);
    else void save();
  }

  async function runTest(): Promise<void> {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await api.testSsoConnection(issuer.trim() || undefined));
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      setTestResult({
        ok: false,
        step: null,
        reason: null,
        message: isOffline(error)
          ? UNREACHABLE
          : error instanceof ApiError && error.status === 429
            ? "Too many tests. Wait a minute and try again."
            : error instanceof ApiError ? error.detail : "test failed",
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

  function textField(name: Field, label: string, value: string, set: (v: string) => void, extra?: { help?: string; required?: boolean }): JSX.Element {
    const err = fieldErrors.get(name);
    const describedBy = [err ? `sso-${name}-error` : "", extra?.help ? `sso-${name}-help` : ""].filter(Boolean).join(" ") || undefined;
    return (
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor={`sso-${name}`}>{label}</label>
        <input className="ds-input" id={`sso-${name}`} name={name} type="text" autoComplete="off"
          required={extra?.required} value={value} readOnly={locked}
          aria-invalid={err ? true : undefined} aria-describedby={describedBy}
          onChange={(event) => { set(event.target.value); }} />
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
            (see the admin guide), then reload this page.
          </p>
        </div>
      )}
      {view.key_available && !view.configured && (
        <p className="mb-4 text-muted">SSO is not set up. Local sign-in still works.</p>
      )}
      <form ref={formRef} className="max-w-xl" onSubmit={handleSubmit}>
        <section aria-labelledby="sso-connection" className="mb-6">
          <h2 id="sso-connection">Connection</h2>
          {textField("issuer", "Issuer URL", issuer, setIssuer, { required: true })}
          {textField("client_id", "Client ID", clientId, setClientId, { required: true })}
          <div className="mb-3 flex flex-col gap-1">
            {showSecretInput ? (
              <>
                <label htmlFor="sso-client_secret">Client secret</label>
                <input className="ds-input" id="sso-client_secret" name="client_secret" type="password"
                  autoComplete="new-password" required={!view.secret_set || credentialsChanged} value={secret} readOnly={locked}
                  aria-invalid={secretErr ? true : undefined}
                  aria-describedby={secretErr ? "sso-client_secret-error" : undefined}
                  onChange={(event) => { setSecret(event.target.value); }} />
                {secretErr && <span id="sso-client_secret-error" className="text-sm font-semibold text-danger">{secretErr}</span>}
                {replacing && (
                  <button className="ds-button self-start" data-intent="ghost" type="button" disabled={locked}
                    onClick={() => { setReplacing(false); setSecret(""); }}>
                    Keep saved secret
                  </button>
                )}
              </>
            ) : (
              <>
                <span id="sso-secret-label">Client secret</span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="ds-badge" data-intent="success">Secret saved</span>
                  <button className="ds-button" data-intent="secondary" type="button" disabled={locked}
                    onClick={() => { setReplacing(true); }}>
                    Replace
                  </button>
                </div>
              </>
            )}
          </div>
          {textField("scopes", "Scopes", scopes, setScopes, { help: "Space-separated. openid and email are required." })}
        </section>
        <section aria-labelledby="sso-registration" className="mb-6">
          <h2 id="sso-registration">Registration</h2>
          {textField("allowed_email_domain", "Allowed email domain", domain, setDomain, { help: DOMAIN_HELP })}
        </section>
        <section aria-labelledby="sso-status" className="mb-6">
          <h2 id="sso-status">Status</h2>
          <div className="mb-3 flex min-h-11 items-center gap-2">
            <input id="sso-enabled" type="checkbox" checked={enabled} disabled={locked}
              onChange={(event) => { setEnabled(event.target.checked); }} />
            <label htmlFor="sso-enabled">Enabled</label>
          </div>
          <div className="mb-3 flex flex-col gap-1">
            <label htmlFor="sso-redirect">Redirect URI to register at your IdP</label>
            <div className="flex flex-wrap gap-2">
              <input className="ds-input min-w-0 flex-1" id="sso-redirect" type="text" readOnly value={view.redirect_uri || "Not available: the operator has not set the public URL"} />
              <button className="ds-button" data-intent="secondary" type="button" disabled={!view.redirect_uri} onClick={() => void copyRedirect()}>
                Copy
              </button>
            </div>
            <span role="status" className="text-sm text-muted">{copied ? "Copied" : ""}</span>
          </div>
        </section>
        {confirming && (
          <div role="alertdialog" aria-labelledby="sso-confirm-title" aria-describedby="sso-confirm-body"
            className="mb-4 ds-card p-4">
            <p id="sso-confirm-title" className="font-semibold">Change the issuer?</p>
            <p id="sso-confirm-body">
              People who already signed in with SSO are linked to the current issuer. After this change they
              will need to be linked again.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="ds-button" data-intent="primary" type="button" onClick={() => void save()}>
                Save anyway
              </button>
              <button className="ds-button" data-intent="secondary" type="button" onClick={() => { setConfirming(false); }}>
                Keep editing
              </button>
            </div>
          </div>
        )}
        {formError && <p role="alert" className="mb-3 font-semibold text-danger">{formError}</p>}
        {saved && <p role="status" className="mb-3 font-semibold text-success">Saved.</p>}
        <div className="flex flex-wrap gap-2">
          <button className="ds-button" data-intent="primary" type="submit" disabled={locked}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button className="ds-button" data-intent="secondary" type="button"
            disabled={testing || saving || !view.key_available || issuer.trim() === ""} onClick={() => void runTest()}>
            {testing ? "Testing…" : "Test connection"}
          </button>
        </div>
        <div ref={resultRef} tabIndex={-1} role={testResult && !testResult.ok ? "alert" : "status"} className="mt-3">
          {testResult && (
            <p className={testResult.ok ? "font-semibold text-success" : "font-semibold text-danger"}>
              {testResult.ok ? "Connection works. " : "Connection failed. "}{testResult.message}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
