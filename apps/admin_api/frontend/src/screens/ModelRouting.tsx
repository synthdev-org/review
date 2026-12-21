import type { JSX } from "react";
import { useCallback, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { RadioGroup } from "../components/RadioGroup";
import { Notice } from "../components/Notice";
import { ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { MODEL_ROUTING_STAGES } from "../api/types";
import type { ModelRoutingSource } from "../api/types";

// US-A14, US-A15: effective model per stage + its source. The write form is Admin-only
// (isAdmin gate) - a Viewer sees the table with no edit controls at all.
const PLATFORM = "platform";
// One scope control drives both the table and the form, so you cannot view one org and save another.
// shortcut: radios up to 5 scopes, a select beyond that.
const MAX_RADIO_SCOPES = 5;

const STAGE_COPY: Record<string, { label: string; description: string }> = {
  intent_summary: { label: "Summarise the change", description: "Reads the diff and writes a short summary of what it is for." },
  review_generation: { label: "Write findings", description: "Reviews the diff and drafts the findings." },
  verification: { label: "Check findings", description: "Double-checks each drafted finding before it is posted." },
};
const stageLabel = (stage: string): string => STAGE_COPY[stage]?.label ?? stage;

const SOURCE_LABEL: Record<ModelRoutingSource, string> = {
  org: "This organization",
  platform: "Platform setting",
  static_default: "Default",
  fallback_on_error: "Default (routing was unavailable)",
};

export function ModelRoutingScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [scope, setScope] = useState(PLATFORM);
  const [formStage, setFormStage] = useState<string>(MODEL_ROUTING_STAGES[0]);
  const [formModelName, setFormModelName] = useState("");
  const [modelTouched, setModelTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const modelRef = useRef<HTMLInputElement>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();

  const { state: configState } = useAsyncData(useCallback(() => api.getConfig(), []), []);
  const orgs = configState.status === "success" ? configState.data.orgs : [];
  const scopeOptions = [
    { value: PLATFORM, label: "Platform-wide", description: "Applies to every organization without its own setting." },
    ...orgs.map((o) => ({ value: o.id, label: o.name })),
  ];
  const scopeName = scopeOptions.find((o) => o.value === scope)?.label ?? "Platform-wide";
  const orgId = scope === PLATFORM ? undefined : scope;

  const fetcher = useCallback(() => api.getModelRouting(orgId), [orgId]);
  const { state, reload } = useAsyncData(fetcher, [orgId]);

  const modelError = modelTouched && formModelName.trim() === "" ? "Enter a model name, for example gpt-4o." : null;

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (formModelName.trim() === "") {
      setModelTouched(true);
      modelRef.current?.focus();
      return;
    }
    setSaving(true);
    dismiss();
    try {
      await api.setModelRouting(formStage, formModelName.trim(), orgId ?? null);
      showSuccess(`${stageLabel(formStage)} now uses ${formModelName.trim()} for ${scopeName}.`);
      setFormModelName("");
      setModelTouched(false);
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(error instanceof ApiError ? error.detail : "Could not save the model. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <h1>Model routing</h1>
      <p className="text-muted mb-4">Choose which model handles each step of a review.</p>
      <Notice notice={notice} onDismiss={dismiss} />

      <div className="mb-4">
        {scopeOptions.length <= MAX_RADIO_SCOPES ? (
          <RadioGroup legend="Settings for" name="routing-scope" options={scopeOptions} value={scope} onChange={setScope} />
        ) : (
          <div className="flex flex-col gap-1">
            <label htmlFor="routing-scope">Settings for</label>
            <select id="routing-scope" className="ds-select max-w-sm" value={scope} onChange={(e) => { setScope(e.target.value); }}>
              {scopeOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        )}
        {configState.status === "error" && (
          <p className="text-muted mt-1 text-sm">Organizations could not be loaded, so only platform-wide settings are shown.</p>
        )}
      </div>

      {state.status === "loading" && <LoadingState label="Loading model routing…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && (
        <table>
          <caption className="sr-only">Model per review step for {scopeName}</caption>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Model</th>
              <th scope="col">Where it comes from</th>
            </tr>
          </thead>
          <tbody>
            {state.data.stages.map((stage) => (
              <tr key={stage.stage}>
                <td data-label="Step">{stageLabel(stage.stage)}</td>
                <td data-label="Model">{stage.model_name}</td>
                <td data-label="Where it comes from">{SOURCE_LABEL[stage.source] ?? stage.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {isAdmin && (
        <form className="mt-4 mb-4 flex max-w-sm flex-col gap-3 ds-card p-4" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <h2>Change a model</h2>
          <p>Saving for: <strong>{scopeName}</strong></p>
          <RadioGroup
            legend="Step"
            name="routing-stage"
            options={MODEL_ROUTING_STAGES.map((s) => ({ value: s, ...STAGE_COPY[s] }))}
            value={formStage}
            onChange={setFormStage}
            disabled={saving}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="form-model-name">Model name</label>
            <input
              ref={modelRef}
              className="ds-input"
              id="form-model-name"
              type="text"
              required
              placeholder="gpt-4o"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={formModelName}
              onChange={(event) => { setFormModelName(event.target.value); }}
              onBlur={() => { setModelTouched(true); }}
              disabled={saving}
              aria-invalid={modelError !== null}
              aria-describedby={modelError ? "form-model-name-hint form-model-name-error" : "form-model-name-hint"}
            />
            <p id="form-model-name-hint" className="text-muted text-sm">The exact name your LLM endpoint uses.</p>
            {modelError && <p id="form-model-name-error" role="alert" className="font-semibold text-danger">{modelError}</p>}
          </div>
          <button className="ds-button" data-intent="primary" type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save model"}
          </button>
        </form>
      )}
    </div>
  );
}
