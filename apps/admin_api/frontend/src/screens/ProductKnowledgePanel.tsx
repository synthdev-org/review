import type { JSX } from "react";
import type { FocusEvent, InvalidEvent } from "react";
import { useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorState } from "../components/StateViews";
import type { AsyncState } from "../hooks/useAsyncData";
import {
  PRODUCT_KNOWLEDGE_PROVIDER_KEY,
  type ProductKnowledgeCredential,
  type ScopeSettings,
  type TestConnectionResult,
  type ToolDiscovery,
} from "../api/types";
import {
  ACK_TOOL_MISMATCH_CODE,
  ACK_TOOL_MISMATCH_COPY,
  ACK_REQUIRES_PIN_CODE,
  ACK_REQUIRES_PIN_COPY,
  PIN_CHANGED_COPY,
  PIN_HELP_COPY,
  SAVE_CHECK_COPY,
  PIN_MISMATCH_COPY,
  PIN_PREFILLED_COPY,
  NO_CONTRACT_NEXT_COPY,
  NO_CONTRACT_NEXT_NO_LIST_COPY,
  NO_CREDENTIALS_COPY,
  PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE,
  PURPOSE_COPY,
  TESTED_UNSAVED_COPY,
  WRITE_RISK_ACK_COPY,
  WRITE_RISK_CODE,
  WRITE_RISK_COPY,
  WRITE_RISK_REFUSED_COPY,
} from "./productKnowledgeCopy";
import { type ToolChoice, ToolDiscoverySection } from "./ToolDiscoverySection";

// US-PK8/PK10/PK15: the optional external product-knowledge provider
// for one platform/org/repo scope.

type FieldName =
  | "enabled"
  | "display_name"
  | "endpoint_url"
  | "credential_ref"
  | "allow_public_repos"
  | "issue_key_prefixes"
  | "tool_mapping";
const FIELD_ORDER: readonly FieldName[] = [
  "enabled",
  "display_name",
  "endpoint_url",
  "credential_ref",
  "allow_public_repos",
  "issue_key_prefixes",
  "tool_mapping",
];

interface FormState {
  enabled: boolean;
  display_name: string;
  endpoint_url: string;
  credential_ref: string; // "" = None (unauthenticated)
  allow_public_repos: boolean;
  issue_key_prefixes: string; // comma-separated
  // Advanced tool mapping (mapped mode); an empty search tool = the v1 contract.
  search_tool: string;
  query_arg: string;
  top_k_arg: string; // "" = send no result-count argument
  // The Admin accepts that the search tool may change data (audited by the server).
  // On the wire it is `acknowledged_write_risk_tool: <search tool>`, so it can only ever name
  // the tool it was given for; the server rejects a mismatch.
  acknowledge_write_risk: boolean;
  // sha256 of the tool definition the Admin reviewed ("" = not pinned). Filled by Test connection.
  pinned_definition_sha256: string;
}

// Saving a new provider expresses intent to use it, so it starts on; a saved provider keeps its value.
const DEFAULT_FORM: FormState = {
  enabled: true,
  display_name: "",
  endpoint_url: "",
  credential_ref: "",
  allow_public_repos: false,
  issue_key_prefixes: "",
  search_tool: "",
  query_arg: "query",
  top_k_arg: "top_k",
  acknowledge_write_risk: false,
  pinned_definition_sha256: "",
};

function fromSaved(saved: Record<string, unknown> | undefined): FormState {
  if (!saved) return DEFAULT_FORM;
  const prefixes = Array.isArray(saved.issue_key_prefixes) ? saved.issue_key_prefixes : [];
  const mapping =
    typeof saved.tool_mapping === "object" && saved.tool_mapping !== null
      ? (saved.tool_mapping as Record<string, unknown>)
      : null;
  return {
    enabled: saved.enabled !== false,
    display_name: typeof saved.display_name === "string" ? saved.display_name : "",
    endpoint_url: typeof saved.endpoint_url === "string" ? saved.endpoint_url : "",
    credential_ref: typeof saved.credential_ref === "string" ? saved.credential_ref : "",
    allow_public_repos: saved.allow_public_repos === true,
    issue_key_prefixes: prefixes.filter((p): p is string => typeof p === "string").join(", "),
    search_tool: typeof mapping?.search_tool === "string" ? mapping.search_tool : "",
    query_arg: typeof mapping?.query_arg === "string" ? mapping.query_arg : "query",
    top_k_arg: mapping ? (typeof mapping.top_k_arg === "string" ? mapping.top_k_arg : "") : "top_k",
    acknowledge_write_risk:
      typeof mapping?.search_tool === "string" && mapping.acknowledged_write_risk_tool === mapping.search_tool,
    pinned_definition_sha256:
      typeof mapping?.pinned_definition_sha256 === "string" ? mapping.pinned_definition_sha256 : "",
  };
}

function toolMappingOf(form: FormState): Record<string, unknown> | undefined {
  const searchTool = form.search_tool.trim();
  if (searchTool === "") return undefined;
  return {
    search_tool: searchTool,
    query_arg: form.query_arg.trim() || "query",
    top_k_arg: form.top_k_arg.trim() === "" ? null : form.top_k_arg.trim(),
    ...(form.acknowledge_write_risk ? { acknowledged_write_risk_tool: searchTool } : {}),
    ...(form.pinned_definition_sha256 !== "" ? { pinned_definition_sha256: form.pinned_definition_sha256 } : {}),
  };
}

function validityMessage(label: string, el: HTMLInputElement): string {
  if (el.validity.valueMissing) return `${label} is required.`;
  if (el.validity.typeMismatch) return "Enter a full web address, such as https://knowledge.example.com/mcp.";
  return el.validationMessage || `Check ${label.toLowerCase()}.`;
}

function toValue(form: FormState): Record<string, unknown> {
  const toolMapping = toolMappingOf(form);
  return {
    enabled: form.enabled,
    display_name: form.display_name.trim(),
    endpoint_url: form.endpoint_url.trim(),
    credential_ref: form.credential_ref === "" ? null : form.credential_ref,
    allow_public_repos: form.allow_public_repos,
    issue_key_prefixes: form.issue_key_prefixes
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p !== ""),
    ...(toolMapping ? { tool_mapping: toolMapping } : {}),
  };
}

const PRODUCT_KNOWLEDGE_MAPPING_HELP =
  "Only needed if your server is a general tool server, not one built for review. Review calls the one search tool you name, sending the search text and, if you want, how many results to return. It reads the answer and does not fetch anything else. Leave the search tool empty if your server is built for review.";

const UNAUTHENTICATED_HOST_COPY =
  "This host isn't allowed without a credential. Choose a credential bound to this host, or ask your operator to add the host to the endpoint allow-list.";

// 422 `detail` is either a write-time code (credential binding, team scope)
// or the registry's "<field>: <message>; ..." string.
type FieldErrors = ReadonlyMap<FieldName, string>;

function mapFieldErrors(detail: string): FieldErrors {
  const errors = new Map<FieldName, string>();
  if (detail === "unauthenticated_host_not_allowed") {
    errors.set("endpoint_url", UNAUTHENTICATED_HOST_COPY);
    return errors;
  }
  if (detail === WRITE_RISK_CODE) {
    errors.set("tool_mapping", WRITE_RISK_REFUSED_COPY);
    return errors;
  }
  if (detail === ACK_TOOL_MISMATCH_CODE) {
    errors.set("tool_mapping", ACK_TOOL_MISMATCH_COPY);
    return errors;
  }
  if (detail === ACK_REQUIRES_PIN_CODE) {
    errors.set("tool_mapping", ACK_REQUIRES_PIN_COPY);
    return errors;
  }
  if (CREDENTIAL_CODES.has(detail)) {
    errors.set("credential_ref", detail);
    return errors;
  }
  for (const part of detail.split("; ")) {
    const parsed = parseFieldMessage(part);
    if (parsed && !errors.has(parsed.field)) errors.set(parsed.field, parsed.message);
  }
  return errors;
}

// Map lookup on a plain record: no computed property access on a variable key.
function lookup<T>(record: Record<string, T>, key: string): T | undefined {
  return new Map(Object.entries(record)).get(key);
}

function isFieldName(value: string): value is FieldName {
  return (FIELD_ORDER as readonly string[]).includes(value);
}

const CREDENTIAL_CODES = new Set([
  "unknown_credential_ref",
  "credential_host_not_bound",
  "credential_map_unavailable",
]);

// One "<field>[.<n>]: <message>" segment of the registry's 422 detail.
function parseFieldMessage(part: string): { field: FieldName; message: string } | null {
  const sep = part.indexOf(": ");
  if (sep < 0) return null;
  const head = part.slice(0, sep);
  const dot = head.indexOf(".");
  const field = dot < 0 ? head : head.slice(0, dot);
  const index = dot < 0 ? "0" : head.slice(dot + 1);
  if (!isFieldName(field) || !/^\w+$/.test(index)) return null;
  return { field, message: part.slice(sep + 2) };
}

// Failure of the test request itself, mapped to what the panel should do.
type TestFailure =
  | { kind: "rate_limited" }
  | { kind: "invalid" }
  | { kind: "error"; message: string };

function classifyTestFailure(error: unknown): TestFailure {
  if (error instanceof ApiError && error.status === 429) return { kind: "rate_limited" };
  if (error instanceof ApiError && error.status === 422) return { kind: "invalid" };
  return { kind: "error", message: error instanceof ApiError ? error.detail : "test failed" };
}

type TestState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "result"; result: TestConnectionResult }
  | { kind: "rate_limited" }
  | { kind: "disabled"; message: string }
  // Not a probe status: a transport/server failure of the test request itself.
  | { kind: "error"; message: string };

const OK_STATUSES = new Set(["ok", "deprecated_version"]);

export interface ProductKnowledgeSupport {
  credentials: AsyncState<ProductKnowledgeCredential[]>;
  onRetryCredentials: () => void;
  scopeNames: Record<string, string>;
}

export function ProductKnowledgePanel({
  node,
  support,
  onSaved,
  headingLevel = 4,
}: {
  node: ScopeSettings;
  support: ProductKnowledgeSupport;
  onSaved: (...saved: [scope: string, key: string]) => void;
  /** Heading level of the panel title, so it nests under the page's own headings. */
  headingLevel?: 2 | 3 | 4;
}): JSX.Element {
  const Heading = `h${headingLevel}` as const;
  const { isAdmin, handleSessionExpired } = useAuth();
  const saved = lookup(node.settings, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
  const savedKey = JSON.stringify(saved ?? null);
  const [form, setForm] = useState<FormState>(() => fromSaved(saved));
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(new Map());
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [testState, setTestState] = useState<TestState>({ kind: "idle" });
  const [advancedOpen, setAdvancedOpen] = useState(() => toolMappingOf(fromSaved(saved)) !== undefined);
  // Kept apart from testState: choosing a tool dirties the form, which clears the test result.
  const [discovery, setDiscovery] = useState<ToolDiscovery | null>(null);
  const [chosenNote, setChosenNote] = useState("");
  const [testedUnsaved, setTestedUnsaved] = useState(false);
  const firstInvalid = useRef(false);
  // Set when the server refused the search tool as write-like; gates the acknowledge checkbox.
  const [writeFlagged, setWriteFlagged] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ field: FieldName } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fieldRefs = useRef(new Map<FieldName, HTMLElement | null>());
  const id = `pk-${node.scope}`;

  const dirty = JSON.stringify(toValue(form)) !== JSON.stringify(toValue(fromSaved(saved)));

  // Re-sync the form when the saved value changes underneath it (after save + reload).
  useEffect(() => {
    setForm(fromSaved(saved));
    setFieldErrors(new Map());
    setGeneralError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  // The test result is only ever about the values currently saved: dirtying
  // the form or changing scope aborts any in-flight probe and clears it.
  // The pin is pre-filled by a test itself, so it must not count as an edit that clears the result.
  const editSig = JSON.stringify(toValue({ ...form, pinned_definition_sha256: "" }));
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTestState({ kind: "idle" });
  }, [editSig, node.scope, savedKey]);
  useEffect(() => {
    setDiscovery(null);
    setChosenNote("");
  }, [node.scope]);
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (focusRequest) fieldRefs.current.get(focusRequest.field)?.focus();
  }, [focusRequest]);

  function update<K extends keyof FormState>(field: K, value: FormState[K]): void {
    setForm((current) => ({ ...current, [field]: value }));
    if (field === "endpoint_url" || field === "credential_ref") setDiscovery(null); // tools belong to the tested endpoint and credential
    setFieldErrors((current) => {
      const next = new Map(current);
      next.delete(field as FieldName); // mapping inputs are not error keys; harmless no-op
      return next;
    });
  }

  // Fills unsaved form fields only; Save stays the sole writer.
  function applyChoice(choice: ToolChoice): void {
    setForm((current) => ({ ...current, ...choice }));
    setAdvancedOpen(true);
    setWriteFlagged(false);
    // A different tool is a new decision: its acknowledgement and pin do not carry over.
    setForm((current) =>
      current.search_tool === choice.search_tool
        ? current
        : { ...current, acknowledge_write_risk: false, pinned_definition_sha256: "" }
    );
    setChosenNote(`Search tool set to ${choice.search_tool}. Not saved.`);
    setFocusRequest({ field: "tool_mapping" });
  }

  function applyApiError(error: unknown, fallback: string): FieldErrors | null {
    if (error instanceof ApiError && error.status === 422) {
      const mapped = mapFieldErrors(error.detail);
      if (mapped.size > 0) return mapped;
      setGeneralError(error.detail);
      return null;
    }
    setGeneralError(error instanceof ApiError ? error.detail : fallback);
    return null;
  }

  function showFieldErrors(mapped: FieldErrors | null): void {
    if (!mapped) return;
    setFieldErrors(mapped);
    if (mapped.has("tool_mapping")) setAdvancedOpen(true);
    if (mapped.get("tool_mapping") === WRITE_RISK_REFUSED_COPY) setWriteFlagged(true);
    const first = FIELD_ORDER.find((f) => mapped.has(f));
    if (first) setFocusRequest({ field: first });
  }

  // Native constraint failures become field errors tied to their input, with focus on the first.
  function invalidHandler(field: FieldName, label: string) {
    return (event: InvalidEvent<HTMLInputElement>): void => {
      event.preventDefault();
      showMessage(field, validityMessage(label, event.currentTarget));
      if (!firstInvalid.current) {
        firstInvalid.current = true;
        setFocusRequest({ field });
      }
    };
  }
  function showMessage(field: FieldName, message: string): void {
    setFieldErrors((current) => new Map(current).set(field, message));
  }
  function blurHandler(field: FieldName, label: string) {
    return (event: FocusEvent<HTMLInputElement>): void => {
      if (!event.currentTarget.validity.valid) showMessage(field, validityMessage(label, event.currentTarget));
    };
  }

  async function handleSave(): Promise<void> {
    firstInvalid.current = false;
    if (form.display_name.trim() === "") {
      showFieldErrors(new Map([["display_name", "Display name is required."]]));
      return;
    }
    setSaving(true);
    setGeneralError(null);
    setFieldErrors(new Map());
    try {
      await api.setConfig(node.scope, PRODUCT_KNOWLEDGE_PROVIDER_KEY, toValue(form));
      onSaved(node.scope, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showFieldErrors(applyApiError(error, "save failed"));
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(): Promise<void> {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setTestState({ kind: "pending" });
    setTestedUnsaved(dirty);
    setGeneralError(null);
    try {
      const body = toValue(form);
      const mapping = body.tool_mapping as Record<string, unknown> | undefined;
      const args = [body.endpoint_url as string, body.credential_ref as string | null, controller.signal] as const;
      const result = await api.testProductKnowledgeConnection(...args, mapping, { discoverTools: true });
      if (controller.signal.aborted) return;
      setDiscovery(result.discovery ?? null);
      setChosenNote("");
      const live = result.mapped_tool_sha256;
      const listed = result.discovery?.tools.find((t) => t.name === (mapping?.search_tool as string | undefined));
      if (typeof live === "string" && listed?.definition_sha256 && listed.definition_sha256 !== live) {
        // The listing the Admin read and the session that answered disagree: pin nothing.
        setChosenNote(PIN_MISMATCH_COPY);
      } else if (typeof live === "string" && live !== form.pinned_definition_sha256) {
        // Pre-fill only: Save is the sole writer. The Admin has just seen this tool answer.
        setForm((current) => ({ ...current, pinned_definition_sha256: live }));
        setChosenNote(form.pinned_definition_sha256 === "" ? PIN_PREFILLED_COPY : PIN_CHANGED_COPY);
      }
      setTestState(
        result.status === "disabled"
          ? { kind: "disabled", message: result.message }
          : { kind: "result", result }
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      const failure = classifyTestFailure(error);
      if (failure.kind === "invalid") {
        setTestState({ kind: "idle" });
        showFieldErrors(applyApiError(error, "test failed"));
      } else {
        setTestState(failure);
      }
    }
  }

  // --- effective preview (server-computed; never re-derived here) ---
  const effective = node.effective && lookup(node.effective, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
  let preview: string;
  if (!effective) {
    preview = "Not configured yet — reviews use the codebase only until you save a provider.";
  } else {
    const where =
      effective.source === node.scope
        ? "set at this scope"
        : `inherited from ${lookup(support.scopeNames, effective.source) ?? effective.source}`;
    const name = typeof effective.value.display_name === "string" ? effective.value.display_name : "provider";
    preview =
      effective.value.enabled === false
        ? `Disabled (${where}) — reviews use the codebase only.`
        : `Using: ${name} (${where})`;
  }

  // --- credentials dropdown ---
  const creds = support.credentials;
  const loadedCreds = creds.status === "success" ? creds.data : [];
  const storedRefMissing =
    creds.status === "success" && form.credential_ref !== "" &&
    !loadedCreds.some((c) => c.ref === form.credential_ref);

  const chosenTool = discovery?.tools.find((t) => t.name === form.search_tool.trim());
  const withCurrent = (names: string[], current: string): string[] =>
    current === "" || names.includes(current) ? names : [current, ...names];
  const queryOptions = chosenTool
    ? withCurrent(chosenTool.params.filter((p) => p.selectable && p.type === "string").map((p) => p.name), form.query_arg)
    : [];
  const countOptions = chosenTool
    ? withCurrent(
        chosenTool.params.filter((p) => p.selectable && (p.type === "integer" || p.type === "number")).map((p) => p.name),
        form.top_k_arg
      )
    : [];

  const readOnly = !isAdmin;
  const disabled = readOnly || saving;
  const errorId = (f: FieldName): string => `${id}-${f}-error`;
  const invalid = (f: FieldName): { "aria-invalid": boolean; "aria-describedby"?: string } => ({
    "aria-invalid": fieldErrors.has(f),
    ...(fieldErrors.has(f) ? { "aria-describedby": errorId(f) } : {}),
  });
  // Help text always; the error (and, for the tool field, the write-risk copy) only while shown.
  const showAck = writeFlagged || chosenTool?.write_risk || form.acknowledge_write_risk;
  const mappingDescribedBy = (extra: (string | false | undefined)[] = []): string =>
    [`${id}-mapping-hint`, ...extra, fieldErrors.has("tool_mapping") && errorId("tool_mapping")]
      .filter(Boolean)
      .join(" ");
  const fieldError = (f: FieldName): JSX.Element | null =>
    fieldErrors.has(f) ? (
      <p id={errorId(f)} className="font-semibold text-danger">
        {fieldErrors.get(f)}
      </p>
    ) : null;

  const testDisabled = readOnly || form.endpoint_url.trim() === "" || testState.kind === "pending";
  const testReason = readOnly
    ? "Viewers can't test the connection."
    : form.endpoint_url.trim() === ""
      ? "Enter an endpoint URL to test it."
      : null;
  const testFailed =
    testState.kind === "result" && !OK_STATUSES.has(testState.result.status);

  const lock = disabled; // selects and checkboxes cannot be read-only, so they stay disabled
  const idAttrs = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false, autoComplete: "off" } as const;
  const roProps = { readOnly, disabled: saving };
  const groupGap = "flex flex-col gap-4 min-w-0 border-0 p-0 m-0";
  const fieldGap = "flex flex-col gap-1";
  const legendClass = "mb-2 p-0 text-lg font-semibold";
  const req = "after:ml-1 after:content-['*']";

  const testResult = (
    // Mounted before any result arrives so a screen reader announces it.
    <div role="status" aria-live="polite" className="pk-test-result flex flex-col gap-1 empty:hidden">
      {testState.kind === "pending" && <span>Testing connection&hellip;</span>}
      {testState.kind === "disabled" && (
        <span>
          <span className="ds-badge" data-intent="warning">&#9888; disabled</span> {testState.message}
        </span>
      )}
      {testState.kind === "result" && !testFailed && (
        <span>
          <span className="ds-badge" data-intent="success">&#10003; {testState.result.status.replace(/_/g, " ")}</span> {testState.result.message}
          {/* Mapped mode negotiates no review contract, so never name a version there. */}
          {testState.result.negotiated_version && form.search_tool.trim() === "" ? ` (contract v${testState.result.negotiated_version}` : ""}
          {testState.result.negotiated_version && form.search_tool.trim() === ""
            ? testState.result.latency_ms != null ? `, ${testState.result.latency_ms} ms)` : ")"
            : testState.result.latency_ms != null ? ` (${testState.result.latency_ms} ms)` : ""}
        </span>
      )}
      {(testState.kind === "result" || testState.kind === "disabled") && testedUnsaved && (
        <span className="text-muted">{TESTED_UNSAVED_COPY}</span>
      )}
    </div>
  );

  return (
    <div className="mb-4 flex flex-col gap-4 ds-card p-4" aria-labelledby={`${id}-heading`} role="group">
      <div className="flex flex-col gap-1">
        <Heading id={`${id}-heading`}>Product knowledge</Heading>
        <p className="text-muted">{PURPOSE_COPY}</p>
        <p data-testid="pk-effective-preview" className="text-muted">
          {preview}
        </p>
        {readOnly && <p className="text-muted">Viewers can see configuration but not change it.</p>}
      </div>

      <form
        className="flex flex-col gap-6"
        aria-labelledby={`${id}-heading`}
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        <fieldset className={groupGap}>
          <legend className={legendClass}>Connection</legend>
          <div className={fieldGap}>
            <label htmlFor={`${id}-display_name`} className={req}>Display name</label>
            <input className="ds-input"
              id={`${id}-display_name`}
              ref={(el) => {
                fieldRefs.current.set("display_name", el);
              }}
              type="text"
              autoComplete="off"
              placeholder="Acme Confluence"
              value={form.display_name}
              maxLength={40}
              required
              onChange={(event) => {
                update("display_name", event.target.value);
              }}
              onBlur={blurHandler("display_name", "Display name")}
              onInvalid={invalidHandler("display_name", "Display name")}
              {...roProps}
              {...invalid("display_name")}
            />
            {fieldError("display_name")}
          </div>

          <div className={fieldGap}>
            <label htmlFor={`${id}-endpoint_url`} className={req}>Endpoint URL</label>
            <p id={`${id}-disclosure`} className="text-muted">
              {PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE}
            </p>
            <input className="ds-input"
              id={`${id}-endpoint_url`}
              ref={(el) => {
                fieldRefs.current.set("endpoint_url", el);
              }}
              type="url"
              inputMode="url"
              {...idAttrs}
              placeholder="https://knowledge.example.com/mcp"
              value={form.endpoint_url}
              maxLength={512}
              required
              onChange={(event) => {
                update("endpoint_url", event.target.value);
              }}
              onBlur={blurHandler("endpoint_url", "Endpoint URL")}
              onInvalid={invalidHandler("endpoint_url", "Endpoint URL")}
              {...roProps}
              aria-invalid={fieldErrors.has("endpoint_url")}
              aria-describedby={
                fieldErrors.has("endpoint_url")
                  ? `${id}-disclosure ${errorId("endpoint_url")}`
                  : `${id}-disclosure`
              }
            />
            {fieldError("endpoint_url")}
          </div>

          <div className={fieldGap}>
            <label htmlFor={`${id}-credential_ref`}>Credential</label>
            <select className="ds-select"
              id={`${id}-credential_ref`}
              ref={(el) => {
                fieldRefs.current.set("credential_ref", el);
              }}
              value={form.credential_ref}
              onChange={(event) => {
                update("credential_ref", event.target.value);
              }}
              disabled={lock}
              {...invalid("credential_ref")}
            >
              <option value="">None (unauthenticated)</option>
              {loadedCreds.map((credential) => (
                <option key={credential.ref} value={credential.ref}>
                  {credential.allowed_hosts
                    ? `${credential.ref} (bound to ${credential.allowed_hosts.join(", ")})`
                    : credential.ref}
                </option>
              ))}
              {storedRefMissing && (
                <option value={form.credential_ref} disabled>
                  Unknown credential &ldquo;{form.credential_ref}&rdquo; (removed by operator)
                </option>
              )}
              {creds.status !== "success" && form.credential_ref !== "" && (
                <option value={form.credential_ref}>{form.credential_ref}</option>
              )}
            </select>
            {creds.status === "loading" && (
              <p className="text-muted" role="status">
                Loading credentials&hellip;
              </p>
            )}
            {creds.status === "success" && loadedCreds.length === 0 && (
              <p className="text-muted">{NO_CREDENTIALS_COPY}</p>
            )}
            {creds.status === "error" && (
              <ErrorState
                title="Couldn&rsquo;t load credentials"
                message={creds.message}
                onRetry={support.onRetryCredentials}
              />
            )}
            {fieldError("credential_ref")}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button className="ds-button" data-intent="secondary"
                type="button"
                onClick={() => {
                  void handleTest();
                }}
                disabled={testDisabled}
                aria-disabled={testDisabled}
                aria-describedby={testReason ? `${id}-test-reason` : undefined}
              >
                {testState.kind === "pending" ? "Testing…" : "Test connection"}
              </button>
              <span className="text-muted">A test can take up to 10 s.</span>
            </div>
            {testReason && (
              <p id={`${id}-test-reason`} className="text-muted">
                {testReason}
              </p>
            )}
            {testResult}
            {testFailed && (
              // "No contract" is the normal result for a plain tool server: not an alarm.
              <div className="flex flex-col gap-1">
                <p
                  role={testState.result.status === "no_contract" ? "status" : "alert"}
                  className={testState.result.status === "no_contract" ? "" : "font-semibold text-danger"}
                >
                  <span className="ds-badge" data-intent="warning">&#10007; {testState.result.status.replace(/_/g, " ")}</span>{" "}
                  {testState.result.message}
                </p>
                {testState.result.status === "no_contract" && (
                  <p>{discovery ? NO_CONTRACT_NEXT_COPY : NO_CONTRACT_NEXT_NO_LIST_COPY}</p>
                )}
                {testedUnsaved && <p className="text-muted">{TESTED_UNSAVED_COPY}</p>}
              </div>
            )}
            {discovery && testState.kind !== "pending" && (
              <ToolDiscoverySection
                discovery={discovery}
                selected={form.search_tool}
                disabled={disabled}
                onChoose={applyChoice}
                idPrefix={id}
                headingLevel={Math.min(headingLevel + 1, 5) as 3 | 4 | 5}
              />
            )}
            {testState.kind === "rate_limited" && (
              <p role="alert" className="font-semibold text-danger">
                <span className="ds-badge" data-intent="warning">&#10007; rate limited</span> Too many connection tests.
                Wait a minute and try again.
              </p>
            )}
            {testState.kind === "error" && (
              <p role="alert" className="font-semibold text-danger">
                {testState.message}
              </p>
            )}
          </div>
        </fieldset>

        <fieldset className={groupGap}>
          <legend className={legendClass}>When to use it</legend>
          <div className={fieldGap}>
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                ref={(el) => {
                  fieldRefs.current.set("allow_public_repos", el);
                }}
                checked={form.allow_public_repos}
                onChange={(event) => {
                  update("allow_public_repos", event.target.checked);
                }}
                disabled={lock}
                aria-describedby={`${id}-public-hint`}
                {...invalid("allow_public_repos")}
              />
              Also consult for public repositories and fork pull requests
            </label>
            <p id={`${id}-public-hint`} className="text-muted">
              Off by default: provider content could be paraphrased into a comment anyone can read.
            </p>
            {fieldError("allow_public_repos")}
          </div>

          <div className={fieldGap}>
            <label htmlFor={`${id}-issue_key_prefixes`}>Issue key prefixes (optional, comma-separated)</label>
            <input className="ds-input"
              id={`${id}-issue_key_prefixes`}
              ref={(el) => {
                fieldRefs.current.set("issue_key_prefixes", el);
              }}
              type="text"
              {...idAttrs}
              value={form.issue_key_prefixes}
              placeholder="HR, ENG"
              onChange={(event) => {
                update("issue_key_prefixes", event.target.value);
              }}
              {...roProps}
              {...invalid("issue_key_prefixes")}
            />
            {fieldError("issue_key_prefixes")}
          </div>
        </fieldset>

        <details
          open={advancedOpen}
          onToggle={(event) => {
            setAdvancedOpen(event.currentTarget.open);
          }}
        >
          <summary className="min-h-11 cursor-pointer text-lg font-semibold">Advanced: tool mapping</summary>
          <div className="flex flex-col gap-4">
            <p id={`${id}-mapping-hint`} className="text-muted">
              {PRODUCT_KNOWLEDGE_MAPPING_HELP}
            </p>
            <div className={fieldGap}>
              <label htmlFor={`${id}-search_tool`}>Search tool name</label>
              <input
                className="ds-input"
                id={`${id}-search_tool`}
                ref={(el) => {
                  fieldRefs.current.set("tool_mapping", el);
                }}
                type="text"
                {...idAttrs}
                value={form.search_tool}
                placeholder="Leave empty for the review contract"
                maxLength={64}
                onChange={(event) => {
                  update("search_tool", event.target.value);
                  update("acknowledge_write_risk", false); // a different tool is a new decision
                  update("pinned_definition_sha256", "");
                  setWriteFlagged(false);
                  setFieldErrors((current) => {
                    const next = new Map(current);
                    next.delete("tool_mapping");
                    return next;
                  });
                }}
                {...roProps}
                aria-invalid={fieldErrors.has("tool_mapping")}
                aria-describedby={mappingDescribedBy([
                  `${id}-save-check`,
                  chosenTool?.write_risk && `${id}-write-risk`,
                  showAck && `${id}-ack-hint`,
                ])}
              />
              <p id={`${id}-save-check`} className="text-muted">
                {SAVE_CHECK_COPY}
              </p>
            </div>
            {chosenTool?.write_risk && (
              <p id={`${id}-write-risk`} role="alert" className="font-semibold text-danger">
                {WRITE_RISK_COPY}
              </p>
            )}
            {showAck && (
              <div className={fieldGap}>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.acknowledge_write_risk}
                    onChange={(event) => {
                      update("acknowledge_write_risk", event.target.checked);
                    }}
                    disabled={lock}
                    aria-describedby={`${id}-ack-hint`}
                  />
                  I accept that this tool may change data
                </label>
                <p id={`${id}-ack-hint`} className="text-muted">
                  {WRITE_RISK_ACK_COPY}
                </p>
              </div>
            )}
            <div className={fieldGap}>
              <label htmlFor={`${id}-query_arg`}>Query argument name</label>
              {chosenTool ? (
                <select
                  className="ds-select"
                  id={`${id}-query_arg`}
                  value={form.query_arg}
                  onChange={(event) => {
                    update("query_arg", event.target.value);
                  }}
                  disabled={lock}
                  aria-describedby={mappingDescribedBy()}
                  aria-invalid={fieldErrors.has("tool_mapping")}
                >
                  {queryOptions.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="ds-input"
                  id={`${id}-query_arg`}
                  type="text"
                  {...idAttrs}
                  value={form.query_arg}
                  maxLength={64}
                  onChange={(event) => {
                    update("query_arg", event.target.value);
                  }}
                  readOnly={readOnly}
                  disabled={saving || form.search_tool.trim() === ""}
                  aria-describedby={mappingDescribedBy()}
                  aria-invalid={fieldErrors.has("tool_mapping")}
                />
              )}
            </div>
            <div className={fieldGap}>
              <label htmlFor={`${id}-top_k_arg`}>Result-count argument name (empty = not sent)</label>
              {chosenTool ? (
                <select
                  className="ds-select"
                  id={`${id}-top_k_arg`}
                  value={form.top_k_arg}
                  onChange={(event) => {
                    update("top_k_arg", event.target.value);
                  }}
                  disabled={lock}
                  aria-describedby={mappingDescribedBy()}
                  aria-invalid={fieldErrors.has("tool_mapping")}
                >
                  <option value="">None (send no count)</option>
                  {countOptions.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="ds-input"
                  id={`${id}-top_k_arg`}
                  type="text"
                  {...idAttrs}
                  value={form.top_k_arg}
                  maxLength={64}
                  placeholder="Leave empty to send no result count"
                  onChange={(event) => {
                    update("top_k_arg", event.target.value);
                  }}
                  readOnly={readOnly}
                  disabled={saving || form.search_tool.trim() === ""}
                  aria-describedby={mappingDescribedBy()}
                  aria-invalid={fieldErrors.has("tool_mapping")}
                />
              )}
            </div>
            {form.pinned_definition_sha256 !== "" && (
              <div className="flex flex-col gap-2">
                <p id={`${id}-pin-hint`} className="text-muted">
                  Pinned definition: <code>{form.pinned_definition_sha256.slice(0, 12)}</code>. {PIN_HELP_COPY}
                </p>
                <div>
                  <button
                    className="ds-button"
                    data-intent="secondary"
                    type="button"
                    onClick={() => {
                      update("pinned_definition_sha256", "");
                    }}
                    disabled={lock}
                    aria-describedby={`${id}-pin-hint`}
                  >
                    Remove pin
                  </button>
                </div>
              </div>
            )}
            {fieldError("tool_mapping")}
          </div>
        </details>

        {chosenNote !== "" && (
          <p role="status" aria-live="polite" className="text-muted">
            {chosenNote}
          </p>
        )}
        <div className="flex flex-col gap-2">
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              ref={(el) => {
                fieldRefs.current.set("enabled", el);
              }}
              checked={form.enabled}
              onChange={(event) => {
                update("enabled", event.target.checked);
              }}
              disabled={lock}
              {...invalid("enabled")}
            />
            Use this provider in reviews
          </label>
          {fieldError("enabled")}
          <div className="flex flex-wrap items-center gap-2">
            <button className="ds-button" data-intent="primary" type="submit" disabled={lock}
              onClick={() => {
                firstInvalid.current = false;
              }}>
              {saving ? "Saving…" : "Save provider"}
            </button>
            {dirty && <span className="text-muted">Unsaved changes</span>}
          </div>
          {fieldErrors.has("tool_mapping") && (
            <p className="font-semibold text-danger">Not saved. Fix the marked field under Advanced: tool mapping.</p>
          )}
          {generalError && (
            <p role="alert" className="font-semibold text-danger">
              {generalError}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
