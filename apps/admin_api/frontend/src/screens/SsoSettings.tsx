import type { JSX } from "react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import * as api from "../api/endpoints";
import type { SsoConfigView, SsoTestResult } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FormField, RequiredLegend } from "../components/FormField";
import { InlineAlert } from "../components/InlineAlert";
import { PasswordField } from "../components/PasswordField";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import { useUnsavedChangesGuard } from "../hooks/useUnsavedChangesGuard";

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
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [pending, setPending] = useState<"issuer" | "enable" | "disable" | null>(null);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Map<Field, string>>(new Map());
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<"connection" | "enable" | null>(null);
  const [testResult, setTestResult] = useState<SsoTestResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [tested, setTested] = useState<{ issuer: string; ok: boolean } | null>(null);
  const [issuerError, setIssuerError] = useState<string | undefined>();
  const formRef = useRef<HTMLFormElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const apply = useCallback((next: SsoConfigView) => {
    setView(next);
    setIssuer(next.issuer);
    setClientId(next.client_id);
    setScopes(next.scopes);
    setDomain(next.allowed_email_domain ?? "");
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

  const dirty = view !== null && (issuer.trim() !== view.issuer || clientId.trim() !== view.client_id
    || scopes.trim() !== view.scopes || domain.trim() !== (view.allowed_email_domain ?? "") || secret !== "");
  useUnsavedChangesGuard(dirty);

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
  const edit = (): void => { setSaved(null); };
  // Never enable blind: needs saved details, no pending edits and a passed test of this issuer.
  const enableBlocker = view.enabled ? null
    : !view.configured || !view.secret_set ? "Save the connection details first."
    : dirty ? "You have unsaved connection changes. Save them first."
    : lastTest === "failed" ? "The last test failed. Fix the connection and run a passing test."
    : lastTest === "not run" ? "Run a passing test first."
    : null;

  async function persist(kind: "connection" | "enable", enable: boolean): Promise<void> {
    setPending(null);
    setIssuerError(undefined);
    setSaving(true);
    setFieldErrors(new Map());
    setFormError(null);
    setEnableError(null);
    setSaved(null);
    try {
      const next = await api.saveSsoConfig(kind === "connection"
        ? {
          issuer: issuer.trim(),
          client_id: clientId.trim(),
          ...(secret ? { client_secret: secret } : {}),
          scopes: scopes.trim(),
          allowed_email_domain: domain.trim() === "" ? null : domain.trim(),
          enabled: enable,
        }
        // Enable/disable changes only the switch: send the saved values, never pending edits.
        : { issuer: view?.issuer ?? "", client_id: view?.client_id ?? "", scopes: view?.scopes ?? "",
          allowed_email_domain: view?.allowed_email_domain ?? null, enabled: enable });
      apply(next);
      if (kind === "connection") setTestResult(null);
      setSaved(kind);
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      if (kind === "enable") {
        setEnableError(describeError(error, "Could not change single sign-on. Try again."));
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
    if (issuerChanged) setPending("issuer");
    else void persist("connection", view?.enabled ?? false);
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
      setCopyError(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyError(true);
    }
  }

  function textField(name: Field, label: string, value: string, set: (v: string) => void, extra?: { help?: string; required?: boolean; url?: boolean }): JSX.Element {
    const err = fieldErrors.get(name) ?? (name === "issuer" ? issuerError : undefined);
    return (
      <FormField label={label} hint={extra?.help} error={err} required={extra?.required}>
        {(p) => (
          <input className="ds-input" {...p} name={name} type={extra?.url ? "url" : "text"}
            {...(extra?.url ? { inputMode: "url" as const, onBlur: () => { setIssuerError(issuerProblem(value)); } } : {})}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            value={value} readOnly={locked}
            onChange={(event) => {
              set(event.target.value);
              edit();
              if (name === "issuer") setIssuerError(undefined);
            }} />
        )}
      </FormField>
    );
  }

  const secretErr = fieldErrors.get("client_secret");
  // The saved secret is never sent to a different issuer or client: re-enter it when either changes.
  const credentialsChanged = view.secret_set && (issuerChanged || clientId.trim() !== view.client_id);
  const showSecretInput = !view.secret_set || replacing || credentialsChanged;
  const sectionClass = "ds-card mb-6 flex max-w-xl flex-col gap-3 p-4";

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
      <section aria-labelledby="sso-registration-step" className={sectionClass}>
        <h2 id="sso-registration-step" className="my-0">Register the redirect URI</h2>
        <p className="my-0 text-sm text-muted">Register this address at your identity provider first.</p>
        <div className="flex flex-col gap-1">
          <label htmlFor="sso-redirect">Redirect URI</label>
          <div className="flex flex-wrap gap-2">
            <input className="ds-input min-w-0 flex-1" id="sso-redirect" type="text" readOnly value={view.redirect_uri || "Not available: the operator has not set the public URL"} />
            <button className="ds-button" data-intent="secondary" type="button" disabled={!view.redirect_uri} onClick={() => void copyRedirect()}>
              Copy
            </button>
          </div>
          <span role="status" className="text-sm text-muted">{copied ? "Copied" : ""}</span>
          {copyError && <InlineAlert kind="error" onDismiss={() => { setCopyError(false); }}>Could not copy. Select the address and copy it by hand.</InlineAlert>}
        </div>
      </section>
      <form ref={formRef} aria-labelledby="sso-connection" className={sectionClass} onSubmit={handleSubmit}>
        <h2 id="sso-connection" className="my-0">Connection</h2>
        <RequiredLegend />
        {textField("issuer", "Issuer URL", issuer, setIssuer, { required: true, url: true })}
        {textField("client_id", "Client ID", clientId, setClientId, { required: true })}
        {showSecretInput ? (
          <>
            <PasswordField id="sso-client_secret" name="client_secret" label="Client secret"
              autoComplete="new-password" required={!view.secret_set || credentialsChanged}
              value={secret} readOnly={locked} error={secretErr}
              onChange={(v) => { setSecret(v); edit(); }} />
            {replacing && (
              <button className="ds-button self-start" data-intent="ghost" type="button" disabled={locked}
                onClick={() => { setReplacing(false); setSecret(""); edit(); }}>
                Keep saved secret
              </button>
            )}
          </>
        ) : (
          <div role="group" aria-labelledby="sso-secret-label" className="flex flex-col gap-1">
            <span id="sso-secret-label" className="font-medium">Client secret</span>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge intent="success">Secret saved</StatusBadge>
              <button className="ds-button" data-intent="secondary" type="button" disabled={locked}
                onClick={() => { setReplacing(true); edit(); }}>
                Replace
              </button>
            </div>
          </div>
        )}
        {textField("scopes", "Scopes", scopes, setScopes, { help: "Space-separated. openid and email are required." })}
        {textField("allowed_email_domain", "Allowed email domain", domain, setDomain, { help: DOMAIN_HELP })}
        {formError && <InlineAlert kind="error" testId="sso-form-error">{formError}</InlineAlert>}
        {saved === "connection" && <InlineAlert kind="success">Connection settings saved.</InlineAlert>}
        <button className="ds-button self-start" data-intent="primary" type="submit" disabled={locked}>
          {saving ? "Saving…" : "Save connection"}
        </button>
      </form>
      <section aria-labelledby="sso-test" className={sectionClass}>
        <h2 id="sso-test" className="my-0">Test</h2>
        <p className="my-0 text-sm text-muted">
          Checks that the issuer&rsquo;s discovery document and signing keys can be fetched. It does not check
          the client ID, the client secret or the redirect URI.
        </p>
        <button className="ds-button self-start" data-intent="secondary" type="button"
          disabled={testing || saving || !view.key_available || issuer.trim() === ""} onClick={() => void runTest()}>
          {testing ? "Testing…" : "Test connection"}
        </button>
        <div ref={resultRef} tabIndex={-1} role={testResult && !testResult.ok ? "alert" : "status"}>
          {testResult && (
            <p className={testResult.ok ? "my-0 font-semibold text-success" : "my-0 font-semibold text-danger"}>
              {testResult.ok ? "Provider reachable. " : "Test failed. "}{testResult.message}
            </p>
          )}
        </div>
      </section>
      <section aria-labelledby="sso-status" className={sectionClass}>
        <h2 id="sso-status" className="my-0">Enable</h2>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge intent={view.enabled ? "success" : "neutral"}>{view.enabled ? "Enabled" : "Disabled"}</StatusBadge>
          <StatusBadge intent={lastTest === "passed" ? "success" : lastTest === "failed" ? "danger" : "neutral"}>
            {`Last test: ${lastTest}`}
          </StatusBadge>
        </div>
        <p id="sso-enable-help" className="my-0 text-sm text-muted">
          {enableBlocker ?? (view.enabled
            ? "People can sign in with SSO. Disabling it leaves local sign-in unchanged."
            : "The connection passed its test. Enabling affects every sign-in immediately.")}
        </p>
        {enableError && <InlineAlert kind="error">{enableError}</InlineAlert>}
        {saved === "enable" && <InlineAlert kind="success">{view.enabled ? "Single sign-on is enabled." : "Single sign-on is disabled."}</InlineAlert>}
        <button className="ds-button self-start" data-intent={view.enabled ? "secondary" : "primary"} type="button"
          aria-disabled={saving || !view.key_available || enableBlocker !== null} aria-describedby="sso-enable-help"
          onClick={() => {
            if (saving || !view.key_available || enableBlocker !== null) return;
            setPending(view.enabled ? "disable" : "enable");
          }}>
          {view.enabled ? "Disable single sign-on" : "Enable single sign-on"}
        </button>
      </section>
      {pending === "issuer" && (
        <ConfirmDialog title="Change the issuer?" confirmLabel="Save anyway" cancelLabel="Keep editing" danger
          body={<p className="my-0">People who already signed in with SSO are linked to the current issuer. After this change they will need to be linked again.</p>}
          onConfirm={() => void persist("connection", view.enabled)} onCancel={() => { setPending(null); }} />
      )}
      {pending === "enable" && (
        <ConfirmDialog title="Enable single sign-on?" confirmLabel="Enable"
          body={(
            <>
              <p className="mt-0">Everyone will see the SSO sign-in option straight away. Local sign-in with a password keeps working, so SSO adds a way in and does not replace one.</p>
              <p className="mb-0">Before you continue, make sure at least one local Admin can sign in with a password. If the identity provider fails, that account is your way back here to turn SSO off.</p>
            </>
          )}
          onConfirm={() => void persist("enable", true)} onCancel={() => { setPending(null); }} />
      )}
      {pending === "disable" && (
        <ConfirmDialog title="Disable single sign-on?" confirmLabel="Disable"
          body={<p className="my-0">People will no longer be able to sign in with SSO. Local sign-in is not affected. Your connection details are kept.</p>}
          onConfirm={() => void persist("enable", false)} onCancel={() => { setPending(null); }} />
      )}
    </div>
  );
}
