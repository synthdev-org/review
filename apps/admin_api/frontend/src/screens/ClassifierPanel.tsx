import type { FormEvent, JSX } from "react";
import { useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { CheckboxField } from "../components/CheckboxField";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { RequiredLegend } from "../components/FormField";
import { InlineAlert } from "../components/InlineAlert";
import { RadioGroup } from "../components/RadioGroup";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../auth/AuthContext";
import { CLASSIFIER_PROVIDER_KEY, type ClassifierProbeResult, type ScopeSettings } from "../api/types";
import { CLASSIFIER_EGRESS_DISCLOSURE } from "./classifierCopy";
import type { ProductKnowledgeSupport } from "./ProductKnowledgePanel";

// The optional classifier (spec-classifier US-C2/US-C3) for one org.
// The acknowledgement gate here is a convenience: the API refuses `enabled: true`
// without `disclosure_acknowledged`, whatever this form sends.

interface FormState {
  enabled: boolean;
  endpoint_url: string;
  credential_ref: string;
  model: string;
  mode: "shadow" | "active";
  disclosure_acknowledged: boolean;
}

// A new classifier starts on: the form already needs the acknowledgement and every field.
const DEFAULT_FORM: FormState = {
  enabled: true,
  endpoint_url: "",
  credential_ref: "",
  model: "",
  mode: "shadow",
  disclosure_acknowledged: false,
};

function fromSaved(saved: Record<string, unknown> | undefined): FormState {
  if (!saved) return DEFAULT_FORM;
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    enabled: saved.enabled === true,
    endpoint_url: text(saved.endpoint_url),
    credential_ref: text(saved.credential_ref),
    model: text(saved.model),
    mode: saved.mode === "active" ? "active" : "shadow",
    disclosure_acknowledged: saved.disclosure_acknowledged === true,
  };
}

function toValue(form: FormState): Record<string, unknown> {
  return {
    ...form,
    backend: "typesafe",
    endpoint_url: form.endpoint_url.trim(),
    model: form.model.trim(),
  };
}

type Field = "endpoint_url" | "credential_ref" | "model" | "disclosure_acknowledged";
type Errors = Partial<Record<Field, string>>;
const FIELD_ORDER: Field[] = ["endpoint_url", "credential_ref", "model", "disclosure_acknowledged"];

function fieldError(field: Field, form: FormState): string | undefined {
  const url = form.endpoint_url.trim();
  switch (field) {
    case "endpoint_url":
      if (url === "") return "Enter the endpoint URL, for example https://llm.example.com/v1.";
      return /^https:\/\/\S+$/i.test(url) ? undefined : "The endpoint URL must start with https://.";
    case "credential_ref":
      return form.credential_ref === "" ? "Choose the credential that authenticates to this endpoint." : undefined;
    case "model":
      return form.model.trim() === "" ? "Enter the model name the endpoint serves." : undefined;
    case "disclosure_acknowledged":
      return form.enabled && !form.disclosure_acknowledged
        ? "Accept the disclosure to turn the classifier on."
        : undefined;
  }
}

const PROBE_LABEL: Record<string, string> = {
  ok: "Endpoint reachable",
  unauthorized: "Credential rejected",
};
const probeLabel = (status: string): string => PROBE_LABEL[status] ?? status.replace(/_/g, " ");

function ProbeBadge({ probe }: { probe: ClassifierProbeResult }): JSX.Element {
  const ok = probe.status === "ok";
  return (
    <span className="ds-badge" data-intent={ok ? "success" : "danger"}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
        <path d={ok ? "M3 8.5l3.5 3.5L13 5" : "M4 4l8 8M12 4l-8 8"} />
      </svg>
      {probeLabel(probe.status)}
    </span>
  );
}

export function ClassifierPanel({
  node,
  support,
  onSaved,
  headingLevel = 2,
}: {
  node: ScopeSettings;
  support: ProductKnowledgeSupport;
  onSaved: (...saved: [scope: string, key: string]) => void;
  /** Heading level of the panel title, so it nests under the page's own headings. */
  headingLevel?: 2 | 3 | 4;
}): JSX.Element {
  const Heading = `h${headingLevel}` as const;
  const { isAdmin, handleSessionExpired } = useAuth();
  const saved = new Map(Object.entries(node.settings)).get(CLASSIFIER_PROVIDER_KEY);
  const savedKey = JSON.stringify(saved ?? null);
  const [form, setForm] = useState<FormState>(() => fromSaved(saved));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [probe, setProbe] = useState<ClassifierProbeResult | "pending" | null>(null);
  const [probeDirty, setProbeDirty] = useState(false);
  const [probedValues, setProbedValues] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState(false);
  const [confirmUntested, setConfirmUntested] = useState(false);
  const prevSavedForm = useRef(fromSaved(saved));
  const id = `classifier-${node.scope}`;
  const dirty = JSON.stringify(toValue(form)) !== JSON.stringify(toValue(fromSaved(saved)));

  // A parent reload must not wipe unsaved edits: only reset when the form still matches what was saved before.
  const formKey = JSON.stringify(toValue(form));
  const formKeyRef = useRef(formKey);
  formKeyRef.current = formKey;
  useEffect(() => {
    const next = fromSaved(saved);
    const pristine = formKeyRef.current === JSON.stringify(toValue(prevSavedForm.current));
    prevSavedForm.current = next;
    if (!pristine) return;
    setForm(next);
    setError(null);
    setErrors({});
    setProbe(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  function update<K extends keyof FormState>(field: K, value: FormState[K]): void {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setSavedMsg(false);
  }

  function checkOnBlur(field: Field): void {
    setErrors((current) => ({ ...current, [field]: fieldError(field, form) }));
  }

  /** Validate the given fields; show every error and focus the first control that fails. */
  function validate(fields: Field[]): boolean {
    const found: Errors = {};
    for (const f of fields) found[f] = fieldError(f, form);
    setErrors(found);
    const first = fields.find((f) => found[f]);
    if (first) document.getElementById(`${id}-${first}`)?.focus();
    return first === undefined;
  }

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    setError(null);
    setSavedMsg(false);
    // Switching off an already-saved classifier needs nothing else filled in.
    const turningOff = !form.enabled && saved !== undefined;
    if (!turningOff && !validate(FIELD_ORDER)) return;
    // Turning it on with an untested, failed or stale connection is allowed, but only knowingly.
    if (form.enabled && !passed) {
      setConfirmUntested(true);
      return;
    }
    void handleSave();
  }

  async function handleSave(): Promise<void> {
    setConfirmUntested(false);
    setSaving(true);
    try {
      await api.setConfig(node.scope, CLASSIFIER_PROVIDER_KEY, toValue(form));
      setSavedMsg(true);
      onSaved(node.scope, CLASSIFIER_PROVIDER_KEY);
    } catch (err) {
      if (isSessionExpiredError(err)) {
        handleSessionExpired();
        return;
      }
      setError(describeError(err, "Couldn't save the classifier. Check the values and try again."));
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(): Promise<void> {
    setError(null);
    if (!validate(["endpoint_url", "credential_ref", "model"])) return;
    setProbe("pending");
    setProbeDirty(dirty);
    const tested = toValue({ ...form, enabled: true, mode: "shadow", disclosure_acknowledged: false });
    setProbedValues(JSON.stringify(tested));
    try {
      setProbe(
        await api.testClassifierConnection({
          org_id: node.scope.slice("org:".length),
          endpoint_url: form.endpoint_url.trim(),
          credential_ref: form.credential_ref,
          model: form.model.trim(),
        })
      );
    } catch (err) {
      setProbe(null);
      if (isSessionExpiredError(err)) {
        handleSessionExpired();
        return;
      }
      setError(describeError(err, "Couldn't test the connection. Try again."));
    }
  }

  const creds = support.credentials.status === "success" ? support.credentials.data : [];
  const readOnly = !isAdmin;
  const disabled = readOnly || saving;
  const savedForm = fromSaved(saved);
  const status: { intent: "neutral" | "info" | "success"; text: string } =
    saved === undefined
      ? { intent: "neutral", text: "Not set up" }
      : savedForm.enabled
        ? { intent: savedForm.mode === "active" ? "success" : "info", text: `On, ${savedForm.mode} mode` }
        : { intent: "neutral", text: "Off" };
  const stale =
    probe !== null &&
    probe !== "pending" &&
    probedValues !== JSON.stringify(toValue({ ...form, enabled: true, mode: "shadow", disclosure_acknowledged: false }));

  const passed = probe !== null && probe !== "pending" && probe.status === "ok" && !stale;
  const probeNote = probe === null ? "has not been tested" : probe === "pending" ? "is still being tested" : stale ? "changed after the last test" : "failed its last test";

  function fieldProps(field: Field): { "aria-invalid"?: true; "aria-describedby": string } {
    return { "aria-invalid": errors[field] ? true : undefined, "aria-describedby": `${id}-${field}-hint ${id}-${field}-error` };
  }
  const fieldErr = (field: Field): JSX.Element => (
    <p id={`${id}-${field}-error`} className="text-danger text-sm" hidden={!errors[field]}>
      {errors[field]}
    </p>
  );

  return (
    <form
      className="mb-4 flex flex-col gap-4 ds-card p-4"
      aria-labelledby={`${id}-heading`}
      noValidate
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Heading id={`${id}-heading`}>Classifier</Heading>
          <StatusBadge intent="neutral">Optional</StatusBadge>
          <StatusBadge intent={status.intent}>{status.text}</StatusBadge>
        </div>
        <p>
          A second-opinion service that checks each finding, so clear cases are verified faster and for less
          LLM cost. When off, reviews use the LLM judge only.
        </p>
        {readOnly && <ReadOnlyNotice />}
      </div>

      <RequiredLegend />

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-endpoint_url`}>
          Endpoint URL <span aria-hidden="true" className="ds-field-required">*</span>
        </label>
        <input className="ds-input"
          id={`${id}-endpoint_url`}
          type="url"
          required
          placeholder="https://llm.example.com/v1"
          value={form.endpoint_url}
          maxLength={512}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            update("endpoint_url", e.target.value);
          }}
          onBlur={() => {
            checkOnBlur("endpoint_url");
          }}
          readOnly={disabled}
          {...fieldProps("endpoint_url")}
        />
<p id={`${id}-endpoint_url-hint`} className="text-muted text-sm">An HTTPS URL that serves the classifier model, for example https://llm.example.com/v1.</p>
        {fieldErr("endpoint_url")}
      </div>

      {creds.length === 0 && form.credential_ref === "" ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium">Credential <span aria-hidden="true" className="ds-field-required">*</span></p>
          <p id={`${id}-credential_ref-none`} className="text-muted text-sm">
            No credentials are set up yet. An operator adds them to the review deployment&rsquo;s secret
            settings, each tied to the hosts it may be sent to. Ask your operator to add one for this
            endpoint, then come back and choose it here.
          </p>
          {fieldErr("credential_ref")}
        </div>
      ) : (
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-credential_ref`}>
          Credential <span aria-hidden="true" className="ds-field-required">*</span>
        </label>
        <select className="ds-select"
          id={`${id}-credential_ref`}
          required
          value={form.credential_ref}
          onChange={(e) => {
            update("credential_ref", e.target.value);
          }}
          onBlur={() => {
            checkOnBlur("credential_ref");
          }}
          disabled={disabled}
          {...fieldProps("credential_ref")}
        >
          <option value="" disabled>
            Choose a credential
          </option>
          {creds.map((c) => (
            <option key={c.ref} value={c.ref}>
              {c.allowed_hosts ? `${c.ref} (bound to ${c.allowed_hosts.join(", ")})` : c.ref}
            </option>
          ))}
          {form.credential_ref !== "" && !creds.some((c) => c.ref === form.credential_ref) && (
            <option value={form.credential_ref}>{form.credential_ref}</option>
          )}
        </select>
        <p id={`${id}-credential_ref-hint`} className="text-muted text-sm">Authenticates to the endpoint. Credentials are set up by an operator and tied to the hosts they may be sent to.</p>
        {fieldErr("credential_ref")}
      </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-model`}>
          Model <span aria-hidden="true" className="ds-field-required">*</span>
        </label>
        <input className="ds-input"
          id={`${id}-model`}
          type="text"
          required
          placeholder="my-classifier-model"
          value={form.model}
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            update("model", e.target.value);
          }}
          onBlur={() => {
            checkOnBlur("model");
          }}
          readOnly={disabled}
          {...fieldProps("model")}
        />
<p id={`${id}-model-hint`} className="text-muted text-sm">The exact model name the endpoint serves.</p>
        {fieldErr("model")}
      </div>

      <div className="flex flex-col gap-2">
        {!readOnly && (
          <div>
            <button className="ds-button" data-intent="secondary"
              type="button"
              onClick={() => {
                void handleTest();
              }}
              aria-disabled={probe === "pending"}
            >
              {probe === "pending" ? "Testing…" : "Test connection"}
            </button>
          </div>
        )}
        {probe === null && !readOnly && <p className="text-muted text-sm">Not tested yet. Test the connection before saving.</p>}
        {probe !== null && probe !== "pending" && (
          <div role={probe.status === "ok" ? "status" : "alert"} className="flex flex-col gap-1">
            <p className="flex flex-wrap items-center gap-2">
              <ProbeBadge probe={probe} />
              <span>
                {probe.message}
                {probe.status === "ok" && probe.latency_ms != null ? ` (${probe.latency_ms} ms)` : ""}
              </span>
            </p>
            {stale && (
              <p className="text-warning text-sm">The connection values changed since this test. Test again before saving.</p>
            )}
            {probeDirty && !stale && (
              <p className="text-muted text-sm">Tested the values on screen. Not saved yet.</p>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-border pt-4">
      <h3>Turn it on</h3>
      {!readOnly && (
        <CheckboxField
          label="Turn the classifier on"
          checked={form.enabled}
          onChange={(v) => { update("enabled", v); }}
          disabled={disabled}
        />
      )}
      <RadioGroup
        legend="Mode"
        name={`${id}-mode`}
        value={form.mode}
        disabled={disabled}
        onChange={(v) => {
          update("mode", v === "active" ? "active" : "shadow");
        }}
        options={[
          {
            value: "shadow",
            label: "Shadow (recommended to start)",
            description:
              "Runs alongside the LLM judge and only records what it would have decided. The LLM judge still decides every finding.",
          },
          {
            value: "active",
            label: "Active",
            description:
              "The classifier keeps or rejects clear cases itself. Unclear cases, and any high or critical finding it would reject, still go to the LLM judge.",
          },
        ]}
      />

      <div className="ds-callout flex flex-col gap-1">
        <p className="font-medium">Data disclosure</p>
        <p id={`${id}-disclosure`}>
          {CLASSIFIER_EGRESS_DISCLOSURE}
        </p>
        <label className="flex min-h-11 items-center">
          <input
            id={`${id}-disclosure_acknowledged`}
            type="checkbox"
            checked={form.disclosure_acknowledged}
            onChange={(e) => {
              update("disclosure_acknowledged", e.target.checked);
            }}
            disabled={disabled}
            {...{ ...fieldProps("disclosure_acknowledged"), "aria-describedby": `${id}-disclosure ${id}-disclosure_acknowledged-error` }}
          />
          I have read and accept this disclosure {form.enabled && <span aria-hidden="true" className="ds-field-required">*</span>}
        </label>
        {fieldErr("disclosure_acknowledged")}
      </div>
      </div>

      {error && <InlineAlert kind="error">{error}</InlineAlert>}
      {savedMsg && <InlineAlert kind="success" onDismiss={() => { setSavedMsg(false); }}>Classifier settings saved.</InlineAlert>}
      {!readOnly && (
        <div>
          <button className="ds-button" data-intent="primary" type="submit" aria-disabled={saving}>
            {saving ? "Saving…" : "Save classifier"}
          </button>
        </div>
      )}
      {confirmUntested && (
        <ConfirmDialog
          title="Turn on without a passing test?"
          body={<p>This connection {probeNote}. If the endpoint is wrong, findings are checked by the LLM judge only until you fix it.</p>}
          confirmLabel="Save anyway"
          onConfirm={() => { void handleSave(); }}
          onCancel={() => { setConfirmUntested(false); }}
        />
      )}
    </form>
  );
}
