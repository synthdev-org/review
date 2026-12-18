import type { JSX } from "react";
import { useCallback, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import { MODEL_ROUTING_STAGES } from "../api/types";

// US-A14, US-A15: effective model per stage + its source
// (org/platform/static default). The write form
// is Admin-only (isAdmin gate) — a Viewer sees the table with no edit
// controls at all.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ModelRoutingScreen(): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [orgId, setOrgId] = useState("");
  const [formStage, setFormStage] = useState<string>(MODEL_ROUTING_STAGES[0]);
  const [formOrgId, setFormOrgId] = useState("");
  const [formModelName, setFormModelName] = useState("");
  const [saving, setSaving] = useState(false);
  const { notice, showSuccess, showError, dismiss } = useNotice();

  const trimmedOrgId = orgId.trim();
  const orgIdInvalid = trimmedOrgId !== "" && !UUID_RE.test(trimmedOrgId);
  // An invalid id never reaches the API (it would silently fall back to defaults).
  const fetcher = useCallback(
    () => (orgIdInvalid ? new Promise<never>(() => undefined) : api.getModelRouting(trimmedOrgId || undefined)),
    [trimmedOrgId, orgIdInvalid]
  );
  const { state, reload } = useAsyncData(fetcher, [trimmedOrgId, orgIdInvalid]);

  async function handleSubmit(): Promise<void> {
    setSaving(true);
    dismiss();
    try {
      await api.setModelRouting(formStage, formModelName, formOrgId || null);
      showSuccess(`Updated ${formStage} routing.`);
      setFormModelName("");
      reload();
    } catch (error) {
      if (isSessionExpiredError(error)) {
        handleSessionExpired();
        return;
      }
      showError(error instanceof ApiError ? error.detail : "save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <h1>Model routing</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="routing-org-filter">Org id (optional)</label>
        <input className="ds-input min-w-64"
          id="routing-org-filter"
          type="text"
          value={orgId}
          onChange={(event) => { setOrgId(event.target.value); }}
          placeholder="leave blank for platform-wide"
          aria-invalid={orgIdInvalid}
          aria-describedby={orgIdInvalid ? "routing-org-filter-error" : undefined}
        />
        {orgIdInvalid && (
          <p id="routing-org-filter-error" role="alert" className="w-full font-semibold text-danger">
            Org id must be a UUID (for example 123e4567-e89b-12d3-a456-426614174000).
          </p>
        )}
      </div>

      {!orgIdInvalid && state.status === "loading" && <LoadingState label="Loading model routing…" />}
      {!orgIdInvalid && state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {!orgIdInvalid && state.status === "success" && (
        <table>
          <caption className="sr-only">Effective model per review stage</caption>
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col">Effective model</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {state.data.stages.map((stage) => (
              <tr key={stage.stage}>
                <td data-label="Stage">{stage.stage}</td>
                <td data-label="Effective model">{stage.model_name}</td>
                <td data-label="Source">{stage.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {isAdmin && (
        <div className="mb-4 flex max-w-sm flex-col gap-2 ds-card p-4">
          <h2>Set model routing</h2>
          <label htmlFor="form-stage">Stage</label>
          <select className="ds-select"
            id="form-stage"
            value={formStage}
            onChange={(event) => { setFormStage(event.target.value); }}
            disabled={saving}
          >
            {MODEL_ROUTING_STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {stage}
              </option>
            ))}
          </select>

          <label htmlFor="form-org-id">Org id (blank = platform-wide)</label>
          <input className="ds-input"
            id="form-org-id"
            type="text"
            value={formOrgId}
            onChange={(event) => { setFormOrgId(event.target.value); }}
            disabled={saving}
          />

          <label htmlFor="form-model-name">Model name</label>
          <input className="ds-input"
            id="form-model-name"
            type="text"
            required
            value={formModelName}
            onChange={(event) => { setFormModelName(event.target.value); }}
            disabled={saving}
          />

          <button className="ds-button" data-intent="primary"
            type="button"
            onClick={() => void handleSubmit()}
            disabled={saving || formModelName.trim() === ""}
          >
            {saving ? "Saving…" : "Save routing"}
          </button>
        </div>
      )}
    </div>
  );
}
