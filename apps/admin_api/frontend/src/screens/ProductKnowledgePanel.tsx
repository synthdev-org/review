import type { JSX } from "react";
import type { FocusEvent, InvalidEvent } from "react";
import { useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CheckboxField } from "../components/CheckboxField";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FormField, RequiredLegend } from "../components/FormField";
import { InlineAlert } from "../components/InlineAlert";
import { ErrorState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import { useUnsavedChangesGuard } from "../hooks/useUnsavedChangesGuard";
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
  NOT_TESTED_COPY,
  PRODUCT_KNOWLEDGE_MAPPING_HELP,
  REMOVE_OVERRIDE_COPY,
  REMOVE_PIN_COPY,
  STALE_TEST_COPY,
  WRITE_RISK_BLOCK_COPY,
  PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE,
  PURPOSE_COPY,
  TESTED_UNSAVED_COPY,
  WRITE_RISK_ACK_COPY,
  WRITE_RISK_CODE,
  WRITE_RISK_COPY,
  WRITE_RISK_REFUSED_COPY,
} from "./productKnowledgeCopy";
import { ProductKnowledgeOverview } from "./ProductKnowledgeOverview";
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

const URL_HELP = "Enter a full web address, such as https://knowledge.example.com/mcp.";

function isWebUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function validityMessage(label: string, el: HTMLInputElement): string {
  if (el.validity.valueMissing) return `${label} is required.`;
  if (el.validity.typeMismatch) return URL_HELP;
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


type StepId = "connect" | "tool" | "scope" | "review";
const STEPS: readonly { id: StepId; label: string }[] = [
  { id: "connect", label: "Connect and test" },
  { id: "tool", label: "Search tool" },
  { id: "scope", label: "Scope and rules" },
  { id: "review", label: "Review and save" },
];
const STEP_OF: Record<FieldName, StepId> = {
  display_name: "connect",
  endpoint_url: "connect",
  credential_ref: "connect",
  tool_mapping: "tool",
  enabled: "scope",
  allow_public_repos: "scope",
  issue_key_prefixes: "scope",
};

export interface ProductKnowledgeSupport {
  credentials: AsyncState<ProductKnowledgeCredential[]>;
  onRetryCredentials: () => void;
  scopeNames: Record<string, string>;
}

type Confirm = "remove" | "pin" | "discard" | null;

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
  const StepHeading = `h${headingLevel + 1}` as "h3" | "h4" | "h5";
  const toolsLevel = Math.min(headingLevel + 2, 5) as 4 | 5;
  const { isAdmin, handleSessionExpired } = useAuth();
  const saved = lookup(node.settings, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
  const savedKey = JSON.stringify(saved ?? null);
  const [form, setForm] = useState<FormState>(() => fromSaved(saved));
  const [editing, setEditing] = useState(false);
  const [step, setStep] = useState<StepId>("connect");
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(new Map());
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [testState, setTestState] = useState<TestState>({ kind: "idle" });
  // The connection settings the last test used; a result for other settings is shown as stale.
  const [testedSig, setTestedSig] = useState("");
  // Kept apart from testState: choosing a tool dirties the form.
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
  const canEdit = isAdmin && editing;

  const dirty = JSON.stringify(toValue(form)) !== JSON.stringify(toValue(fromSaved(saved)));
  useUnsavedChangesGuard(canEdit && dirty);

  // Re-sync the form when the saved value changes underneath it (after save + reload).
  useEffect(() => {
    setForm(fromSaved(saved));
    setFieldErrors(new Map());
    setGeneralError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  // A test belongs to one scope; a different scope drops it. Edits do not: the result is marked stale instead.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTestState({ kind: "idle" });
    setDiscovery(null);
    setChosenNote("");
    setEditing(false);
    setStep("connect");
    setSavedNote(null);
  }, [node.scope]);
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (focusRequest) fieldRefs.current.get(focusRequest.field)?.focus();
  }, [focusRequest]);

  const connectionSig = (f: FormState): string =>
    JSON.stringify([f.endpoint_url.trim(), f.credential_ref, toolMappingOf({ ...f, pinned_definition_sha256: "" }) ?? null]);
  const testFresh = testedSig === connectionSig(form);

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
    setForm((current) => ({
      ...current,
      ...choice,
      // A different tool is a new decision: its acknowledgement and pin do not carry over.
      ...(current.search_tool === choice.search_tool ? {} : { acknowledge_write_risk: false, pinned_definition_sha256: "" }),
    }));
    setWriteFlagged(false);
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
    if (mapped.get("tool_mapping") === WRITE_RISK_REFUSED_COPY) setWriteFlagged(true);
    const first = FIELD_ORDER.find((f) => mapped.has(f));
    if (first) {
      setStep(STEP_OF[first]);
      setFocusRequest({ field: first });
    }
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

  const mappingAcceptRequired = (writeFlagged || discovery?.tools.find((t) => t.name === form.search_tool.trim())?.write_risk === true) && !form.acknowledge_write_risk;

  async function handleSave(): Promise<void> {
    firstInvalid.current = false;
    if (form.display_name.trim() === "") {
      showFieldErrors(new Map([["display_name", "Display name is required."]]));
      return;
    }
    if (form.endpoint_url.trim() === "") {
      showFieldErrors(new Map([["endpoint_url", "Endpoint URL is required."]]));
      return;
    }
    if (!isWebUrl(form.endpoint_url.trim())) {
      showFieldErrors(new Map([["endpoint_url", URL_HELP]]));
      return;
    }
    if (form.search_tool.trim() !== "" && mappingAcceptRequired) {
      showFieldErrors(new Map([["tool_mapping", WRITE_RISK_BLOCK_COPY]]));
      return;
    }
    setSaving(true);
    setGeneralError(null);
    setFieldErrors(new Map());
    try {
      await api.setConfig(node.scope, PRODUCT_KNOWLEDGE_PROVIDER_KEY, toValue(form));
      setSavedNote("Product knowledge provider saved.");
      setEditing(false);
      setStep("connect");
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

  async function handleRemove(): Promise<void> {
    setConfirm(null);
    setGeneralError(null);
    try {
      await api.deleteConfig(node.scope, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
      setSavedNote("Override removed.");
      onSaved(node.scope, PRODUCT_KNOWLEDGE_PROVIDER_KEY);
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      setGeneralError(error instanceof ApiError ? error.detail : "remove failed");
    }
  }

  async function handleTest(): Promise<void> {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setTestState({ kind: "pending" });
    setTestedSig(connectionSig(form));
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

  function startEditing(): void {
    setSavedNote(null);
    setGeneralError(null);
    setStep("connect");
    setEditing(true);
  }

  function leaveEditing(): void {
    setForm(fromSaved(saved));
    setFieldErrors(new Map());
    setGeneralError(null);
    setWriteFlagged(false);
    setConfirm(null);
    setEditing(false);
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
  const hasTool = form.search_tool.trim() !== "";
  const showAck = writeFlagged || chosenTool?.write_risk || form.acknowledge_write_risk;

  const disabled = saving;
  const err = (f: FieldName): string | null => fieldErrors.get(f) ?? null;
  const ref = (f: FieldName) => (el: HTMLElement | null): void => {
    fieldRefs.current.set(f, el);
  };

  const testDisabled = form.endpoint_url.trim() === "" || testState.kind === "pending";
  const testFailed = testState.kind === "result" && !OK_STATUSES.has(testState.result.status);
  const testOk = testState.kind === "result" && !testFailed && testFresh;
  const idAttrs = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false, autoComplete: "off" } as const;

  const testBlock = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="ds-button"
          data-intent="secondary"
          type="button"
          onClick={() => {
            void handleTest();
          }}
          disabled={testDisabled}
          aria-describedby={form.endpoint_url.trim() === "" ? `${id}-test-reason` : undefined}
        >
          {testState.kind === "pending" ? "Testing…" : "Test connection"}
        </button>
        <span className="text-muted">A test can take up to 10 s.</span>
      </div>
      {form.endpoint_url.trim() === "" && (
        <p id={`${id}-test-reason`} className="text-muted my-0">Enter an endpoint URL to test it.</p>
      )}
      {/* Mounted before any result arrives so a screen reader announces it. */}
      <div role="status" aria-live="polite" className="pk-test-result flex flex-col gap-1 empty:hidden">
        {testState.kind === "pending" && <span>Testing connection&hellip;</span>}
        {testState.kind === "disabled" && (
          <span>
            <StatusBadge intent="warning">disabled</StatusBadge> {testState.message}
          </span>
        )}
        {testState.kind === "result" && !testFailed && (
          <span>
            <StatusBadge intent="success">{testState.result.status.replace(/_/g, " ")}</StatusBadge> {testState.result.message}
            {/* Mapped mode negotiates no review contract, so never name a version there. */}
            {testState.result.negotiated_version && !hasTool ? ` (contract v${testState.result.negotiated_version}` : ""}
            {testState.result.negotiated_version && !hasTool
              ? testState.result.latency_ms != null ? `, ${testState.result.latency_ms} ms)` : ")"
              : testState.result.latency_ms != null ? ` (${testState.result.latency_ms} ms)` : ""}
          </span>
        )}
        {(testState.kind === "result" || testState.kind === "disabled") && !testFresh && (
          <span className="text-muted">{STALE_TEST_COPY}</span>
        )}
        {(testState.kind === "result" || testState.kind === "disabled") && testFresh && testedUnsaved && dirty && (
          <span className="text-muted">{TESTED_UNSAVED_COPY}</span>
        )}
      </div>
      {testFailed && (
        <InlineAlert kind={testState.result.status === "no_contract" ? "info" : "error"}>
          <StatusBadge intent="warning">{testState.result.status.replace(/_/g, " ")}</StatusBadge> {testState.result.message}
          {testState.result.status === "no_contract" && (
            <>
              {" "}
              {discovery ? NO_CONTRACT_NEXT_COPY : NO_CONTRACT_NEXT_NO_LIST_COPY}{" "}
              {step === "connect" && (
                <button
                  type="button"
                  className="ds-button"
                  data-intent="secondary"
                  onClick={() => {
                    setStep("tool");
                  }}
                >
                  Go to Search tool
                </button>
              )}
            </>
          )}
        </InlineAlert>
      )}
      {testState.kind === "rate_limited" && (
        <InlineAlert kind="error">Too many connection tests. Wait a minute and try again.</InlineAlert>
      )}
      {testState.kind === "error" && <InlineAlert kind="error">{testState.message}</InlineAlert>}
      {chosenNote !== "" && <InlineAlert kind="info">{chosenNote}</InlineAlert>}
    </div>
  );

  // --- overview (read view) ---
  const savedForm = fromSaved(saved);
  const credName = (ref: string): string => (ref === "" ? "None (no sign-in)" : ref);
  const details = saved
    ? [
        { label: "Display name", value: savedForm.display_name },
        { label: "Endpoint URL", value: savedForm.endpoint_url },
        { label: "Credential", value: credName(savedForm.credential_ref) },
        { label: "Search tool", value: savedForm.search_tool || "Review contract (no mapping)" },
        { label: "Public repositories", value: savedForm.allow_public_repos ? "Also consulted" : "Not consulted" },
        { label: "Issue key prefixes", value: savedForm.issue_key_prefixes || "None" },
        { label: "Used in reviews", value: savedForm.enabled ? "Yes" : "No" },
      ]
    : null;

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const last = stepIndex === STEPS.length - 1;

  const connectStep = (
    <>
      <FormField label="Display name" required error={err("display_name")}>
        {(p) => (
          <input
            className="ds-input"
            ref={ref("display_name")}
            type="text"
            autoComplete="off"
            placeholder="Acme Confluence"
            value={form.display_name}
            maxLength={40}
            onChange={(event) => {
              update("display_name", event.target.value);
            }}
            onBlur={blurHandler("display_name", "Display name")}
            onInvalid={invalidHandler("display_name", "Display name")}
            disabled={disabled}
            {...p}
          />
        )}
      </FormField>
      <FormField label="Endpoint URL" required hint={PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE} error={err("endpoint_url")}>
        {(p) => (
          <input
            className="ds-input"
            ref={ref("endpoint_url")}
            type="url"
            inputMode="url"
            {...idAttrs}
            placeholder="https://knowledge.example.com/mcp"
            value={form.endpoint_url}
            maxLength={512}
            onChange={(event) => {
              update("endpoint_url", event.target.value);
            }}
            onBlur={blurHandler("endpoint_url", "Endpoint URL")}
            onInvalid={invalidHandler("endpoint_url", "Endpoint URL")}
            disabled={disabled}
            {...p}
          />
        )}
      </FormField>
      <FormField
        label="Credential"
        error={err("credential_ref")}
        hint={creds.status === "success" && loadedCreds.length === 0 ? NO_CREDENTIALS_COPY : undefined}
      >
        {(p) => (
          <>
            <select
              className="ds-select"
              ref={ref("credential_ref")}
              value={form.credential_ref}
              onChange={(event) => {
                update("credential_ref", event.target.value);
              }}
              // Until the list is known the select would offer only "None", which could be saved by mistake.
              disabled={disabled || creds.status !== "success"}
              {...p}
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
              <p className="text-muted my-0" role="status">
                Loading credentials&hellip;
              </p>
            )}
            {creds.status === "error" && (
              <ErrorState
                title="Couldn&rsquo;t load credentials"
                message={creds.message}
                onRetry={support.onRetryCredentials}
              />
            )}
          </>
        )}
      </FormField>
      {testBlock}
    </>
  );

  const toolStep = (
    <>
      {testBlock}
      {discovery && testState.kind !== "pending" ? (
        <ToolDiscoverySection
          discovery={discovery}
          selected={form.search_tool}
          disabled={disabled}
          onChoose={applyChoice}
          idPrefix={id}
          headingLevel={toolsLevel}
        />
      ) : (
        <p className="text-muted my-0">
          Run Test connection on the Connect and test step to list this server&rsquo;s tools, or type the tool name below.
        </p>
      )}
      <FormField label="Search tool name" hint={PRODUCT_KNOWLEDGE_MAPPING_HELP} error={err("tool_mapping")}>
        {(p) => (
          <>
            <input
              className="ds-input"
              ref={ref("tool_mapping")}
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
              disabled={disabled}
              {...p}
            />
            <p className="text-muted my-0 text-sm">{SAVE_CHECK_COPY}</p>
          </>
        )}
      </FormField>
      {hasTool && showAck && (
        <div className="ds-callout flex flex-col gap-1" role="group" aria-label="Write risk">
          <p className="my-0 font-semibold">This tool might change data</p>
          <p className="my-0">{WRITE_RISK_COPY}</p>
          <CheckboxField
            label="I accept that this tool may change data"
            hint={WRITE_RISK_ACK_COPY}
            checked={form.acknowledge_write_risk}
            onChange={(checked) => {
              update("acknowledge_write_risk", checked);
            }}
            disabled={disabled}
          />
        </div>
      )}
      {hasTool && (
        <>
          <FormField label="Search text argument" hint="The tool argument that receives the search text.">
            {(p) =>
              chosenTool ? (
                <select
                  className="ds-select"
                  value={form.query_arg}
                  onChange={(event) => {
                    update("query_arg", event.target.value);
                  }}
                  disabled={disabled}
                  {...p}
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
                  type="text"
                  {...idAttrs}
                  value={form.query_arg}
                  maxLength={64}
                  onChange={(event) => {
                    update("query_arg", event.target.value);
                  }}
                  disabled={disabled}
                  {...p}
                />
              )
            }
          </FormField>
          <FormField label="Result count argument (optional)" hint="The tool argument that sets how many results to return. Leave empty to send none.">
            {(p) =>
              chosenTool ? (
                <select
                  className="ds-select"
                  value={form.top_k_arg}
                  onChange={(event) => {
                    update("top_k_arg", event.target.value);
                  }}
                  disabled={disabled}
                  {...p}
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
                  type="text"
                  {...idAttrs}
                  value={form.top_k_arg}
                  maxLength={64}
                  placeholder="Leave empty to send no result count"
                  onChange={(event) => {
                    update("top_k_arg", event.target.value);
                  }}
                  disabled={disabled}
                  {...p}
                />
              )
            }
          </FormField>
        </>
      )}
      {form.pinned_definition_sha256 !== "" && (
        <div className="flex flex-col gap-2">
          <p id={`${id}-pin-hint`} className="text-muted my-0">
            Pinned definition: <code>{form.pinned_definition_sha256.slice(0, 12)}</code>. {PIN_HELP_COPY}
          </p>
          <div>
            <button
              className="ds-button"
              data-intent="secondary"
              type="button"
              onClick={() => {
                setConfirm("pin");
              }}
              disabled={disabled}
              aria-describedby={`${id}-pin-hint`}
            >
              Remove pin
            </button>
          </div>
        </div>
      )}
    </>
  );

  const scopeStep = (
    <>
      <CheckboxField
        label="Use this provider in reviews"
        hint="Turn off to keep the settings but have reviews use the codebase only."
        checked={form.enabled}
        onChange={(checked) => {
          update("enabled", checked);
        }}
        disabled={disabled}
      />
      <CheckboxField
        label="Also consult for public repositories and fork pull requests"
        hint="Off by default: provider content could be paraphrased into a comment anyone can read."
        checked={form.allow_public_repos}
        onChange={(checked) => {
          update("allow_public_repos", checked);
        }}
        disabled={disabled}
      />
      <FormField
        label="Issue key prefixes (optional)"
        hint="Comma-separated. Only issue keys that start with these prefixes are sent, for example HR, ENG."
        error={err("issue_key_prefixes")}
      >
        {(p) => (
          <input
            className="ds-input"
            ref={ref("issue_key_prefixes")}
            type="text"
            {...idAttrs}
            value={form.issue_key_prefixes}
            placeholder="HR, ENG"
            onChange={(event) => {
              update("issue_key_prefixes", event.target.value);
            }}
            disabled={disabled}
            {...p}
          />
        )}
      </FormField>
    </>
  );

  const reviewStep = (
    <>
      <dl className="my-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        {[
          ["Display name", form.display_name.trim() || "Not set"],
          ["Endpoint URL", form.endpoint_url.trim() || "Not set"],
          ["Credential", credName(form.credential_ref)],
          ["Search tool", form.search_tool.trim() || "Review contract (no mapping)"],
          ["Public repositories", form.allow_public_repos ? "Also consulted" : "Not consulted"],
          ["Issue key prefixes", form.issue_key_prefixes.trim() || "None"],
          ["Used in reviews", form.enabled ? "Yes" : "No"],
        ].map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {testOk ? (
        <p className="my-0">
          <StatusBadge intent="success">Tested</StatusBadge> The connection settings were tested.
        </p>
      ) : (
        <p className="ds-callout my-0" data-testid="pk-not-tested">
          {testState.kind === "result" || testState.kind === "disabled" ? STALE_TEST_COPY : NOT_TESTED_COPY}
        </p>
      )}
      {form.pinned_definition_sha256 !== "" && (
        <p className="text-muted my-0">
          Saving pins the tool definition <code>{form.pinned_definition_sha256.slice(0, 12)}</code>.
        </p>
      )}
    </>
  );

  const stepBody = { connect: connectStep, tool: toolStep, scope: scopeStep, review: reviewStep }[step];

  return (
    <div className="mb-4 flex flex-col gap-4 ds-card p-4" aria-labelledby={`${id}-heading`} role="group">
      <div className="flex flex-col gap-1">
        <Heading id={`${id}-heading`}>Product knowledge</Heading>
        <p className="text-muted my-0">{PURPOSE_COPY}</p>
      </div>
      {savedNote && <InlineAlert kind="success" onDismiss={() => { setSavedNote(null); }}>{savedNote}</InlineAlert>}
      {generalError && !canEdit && <InlineAlert kind="error">{generalError}</InlineAlert>}

      {!canEdit ? (
        <ProductKnowledgeOverview
          status={!effective ? "none" : effective.value.enabled === false ? "disabled" : "active"}
          preview={preview}
          details={details}
          tested={testState.kind === "result" && !testFailed && testFresh && !dirty}
          isAdmin={isAdmin}
          inherited={effective !== undefined && effective.source !== node.scope}
          onEdit={startEditing}
          onRemove={() => {
            setConfirm("remove");
          }}
        />
      ) : (
        <form
          className="flex flex-col gap-4"
          aria-labelledby={`${id}-heading`}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (last) void handleSave();
            else setStep(STEPS[stepIndex + 1].id);
          }}
        >
          <nav aria-label="Setup steps">
            <ol className="m-0 flex list-none flex-wrap gap-2 p-0">
              {STEPS.map((s, i) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="ds-button"
                    data-intent={s.id === step ? "primary" : "secondary"}
                    aria-current={s.id === step ? "step" : undefined}
                    onClick={() => {
                      setStep(s.id);
                    }}
                  >
                    {i + 1}. {s.label}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <RequiredLegend />
          <section className="flex flex-col gap-4" aria-labelledby={`${id}-step-heading`}>
            <StepHeading id={`${id}-step-heading`} className="my-0">
              {STEPS[stepIndex].label}
            </StepHeading>
            {stepBody}
          </section>
          {generalError && <InlineAlert kind="error">{generalError}</InlineAlert>}
          {fieldErrors.size > 0 && (
            <InlineAlert kind="error">Not saved. Fix the marked field{fieldErrors.size > 1 ? "s" : ""}.</InlineAlert>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="ds-button"
              data-intent="secondary"
              onClick={() => {
                if (dirty) setConfirm("discard");
                else leaveEditing();
              }}
            >
              Cancel
            </button>
            {stepIndex > 0 && (
              <button
                type="button"
                className="ds-button"
                data-intent="secondary"
                onClick={() => {
                  setStep(STEPS[stepIndex - 1].id);
                }}
              >
                Back
              </button>
            )}
            {last ? (
              <button
                className="ds-button"
                data-intent="primary"
                type="submit"
                disabled={disabled}
                onClick={() => {
                  firstInvalid.current = false;
                }}
              >
                {saving ? "Saving…" : "Save provider"}
              </button>
            ) : (
              <button className="ds-button" data-intent="primary" type="submit">
                Next
              </button>
            )}
            {dirty && <span className="text-muted">Unsaved changes</span>}
          </div>
        </form>
      )}

      {confirm === "remove" && (
        <ConfirmDialog
          title="Remove this override?"
          body={<p>{REMOVE_OVERRIDE_COPY}</p>}
          confirmLabel="Remove override"
          danger
          onCancel={() => {
            setConfirm(null);
          }}
          onConfirm={() => {
            void handleRemove();
          }}
        />
      )}
      {confirm === "pin" && (
        <ConfirmDialog
          title="Remove the pin?"
          body={<p>{REMOVE_PIN_COPY}</p>}
          confirmLabel="Remove pin"
          danger
          onCancel={() => {
            setConfirm(null);
          }}
          onConfirm={() => {
            update("pinned_definition_sha256", "");
            setConfirm(null);
          }}
        />
      )}
      {confirm === "discard" && (
        <ConfirmDialog
          title="Discard your changes?"
          body={<p>The edits you made to this provider are not saved.</p>}
          confirmLabel="Discard changes"
          danger
          onCancel={() => {
            setConfirm(null);
          }}
          onConfirm={leaveEditing}
        />
      )}
    </div>
  );
}
