import type { JSX } from "react";
import { useCallback, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { Notice } from "../components/Notice";
import { ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { ModelRoutingSource } from "../api/types";

// US-A14, US-A15: effective model per stage + its source. The table is the editor: Admin-only
// Change buttons open a dialog; a Viewer sees the table and a read-only notice.
const PLATFORM = "platform";
// One scope select drives the table, so you cannot view one org and save another.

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
  const [editing, setEditing] = useState<{ stage: string; current: string } | null>(null);
  const [modelName, setModelName] = useState("");
  const [modelTouched, setModelTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const modelRef = useRef<HTMLInputElement>(null);
  const { notice, showSuccess, showError, dismiss } = useNotice();

  const { state: configState } = useAsyncData(useCallback(() => api.getConfig(), []), []);
  const orgs = configState.status === "success" ? configState.data.orgs : [];
  const scopeOptions = [
    { value: PLATFORM, label: "Platform-wide" },
    ...orgs.map((o) => ({ value: o.id, label: o.name })),
  ];
  const scopeName = scopeOptions.find((o) => o.value === scope)?.label ?? "Platform-wide";
  const orgId = scope === PLATFORM ? undefined : scope;

  const fetcher = useCallback(() => api.getModelRouting(orgId), [orgId]);
  const { state, reload } = useAsyncData(fetcher, [orgId]);

  const modelError = modelTouched && modelName.trim() === "" ? "Enter a model name, for example gpt-4o." : null;

  function openChange(stage: string, current: string): void {
    setEditing({ stage, current });
    setModelName(current);
    setModelTouched(false);
  }

  async function handleSubmit(): Promise<void> {
    if (!editing) return;
    if (modelName.trim() === "") {
      setModelTouched(true);
      modelRef.current?.focus();
      return;
    }
    setSaving(true);
    dismiss();
    try {
      await api.setModelRouting(editing.stage, modelName.trim(), orgId ?? null);
      showSuccess(`${stageLabel(editing.stage)} now uses ${modelName.trim()} for ${scopeName}.`);
      setEditing(null);
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      setEditing(null);
      showError(error instanceof ApiError ? error.detail : "Could not save the model. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <h1>Model routing</h1>
      <p className="text-muted mb-4">Choose which model handles each step of a review.</p>
      {!isAdmin && <ReadOnlyNotice />}

      <div className="mb-4 flex flex-col gap-1">
        <label htmlFor="routing-scope">Settings for</label>
        <select id="routing-scope" className="ds-select max-w-sm" value={scope} onChange={(e) => { setScope(e.target.value); dismiss(); }}>
          {scopeOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <p className="text-muted text-sm">
          {scope === PLATFORM
            ? "Applies to every organization without its own setting."
            : "Overrides the platform-wide setting for this organization."}
        </p>
        {configState.status === "error" && (
          <p className="text-muted text-sm">Organizations could not be loaded, so only platform-wide settings are shown.</p>
        )}
      </div>

      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading model routing…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && (
        <div className="ds-table-wrap">
          <table>
            <caption className="sr-only">Model per review step for {scopeName}</caption>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Model</th>
                <th scope="col">Set at</th>
                {isAdmin && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {state.data.stages.map((stage) => (
                <tr key={stage.stage}>
                  <td data-label="Step">
                    {stageLabel(stage.stage)}
                    {STAGE_COPY[stage.stage] && <span className="text-muted block text-sm">{STAGE_COPY[stage.stage]?.description}</span>}
                  </td>
                  <td data-label="Model">{stage.model_name}</td>
                  <td data-label="Set at">{SOURCE_LABEL[stage.source] ?? stage.source}</td>
                  {isAdmin && (
                    <td data-label="Actions">
                      <button
                        type="button"
                        className="ds-button"
                        data-intent="secondary"
                        aria-label={`Change model for ${stageLabel(stage.stage)}`}
                        onClick={() => { openChange(stage.stage, stage.model_name); }}
                      >
                        Change
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <ConfirmDialog
          title={`Change model: ${stageLabel(editing.stage)}`}
          confirmLabel="Save model"
          busy={saving}
          onCancel={() => { setEditing(null); }}
          onConfirm={() => void handleSubmit()}
          body={
            <div className="flex flex-col gap-2">
              <p>Scope: <strong>{scopeName}</strong>. Current model: <strong>{editing.current}</strong>.</p>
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
                value={modelName}
                onChange={(event) => { setModelName(event.target.value); }}
                onBlur={() => { setModelTouched(true); }}
                disabled={saving}
                aria-invalid={modelError !== null}
                aria-describedby={modelError ? "form-model-name-hint form-model-name-error" : "form-model-name-hint"}
              />
              <p id="form-model-name-hint" className="text-muted text-sm">The exact name your LLM endpoint uses.</p>
              {modelError && <p id="form-model-name-error" role="alert" className="font-semibold text-danger">{modelError}</p>}
            </div>
          }
        />
      )}
    </div>
  );
}
