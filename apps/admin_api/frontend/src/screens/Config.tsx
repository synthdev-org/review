import type { JSX, ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useCallback, useMemo, useState } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { ConfigTree, ScopeSettings, SettingKey } from "../api/types";
import { ClassifierPanel } from "./ClassifierPanel";
import { ProductKnowledgePanel, type ProductKnowledgeSupport } from "./ProductKnowledgePanel";
import { ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP } from "./productKnowledgeCopy";

const SEVERITY_OPTIONS = ["low", "medium", "high", "critical"] as const;

interface SettingFormProps {
  scope: string;
  onSaved: (scope: string, key: string) => void;
}

// US-A13: one small form per scope, closed against
// tenancy.settings.SETTING_KEY_REGISTRY's known keys — an unknown key
// is rejected server-side (422), so this form only ever offers the known
// set, never a free-text key field.
function SettingForm({ scope, onSaved }: SettingFormProps): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const [key, setKey] = useState<SettingKey>("memory_suppression_enabled");
  const [enabled, setEnabled] = useState(true);
  const [threshold, setThreshold] = useState<(typeof SEVERITY_OPTIONS)[number]>("medium");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isAdmin) {
    return <p className="text-muted">Viewers can see configuration but not change it.</p>;
  }

  async function handleSubmit(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      const value = key === "findings_severity_threshold" ? { threshold } : { enabled };
      await api.setConfig(scope, key, value);
      onSaved(scope, key);
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      setError(submitError instanceof ApiError ? submitError.detail : "save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mb-4 flex flex-col gap-2 ds-card p-4">
      <label htmlFor={`setting-key-${scope}`}>Setting</label>
      <select className="ds-select"
        id={`setting-key-${scope}`}
        value={key}
        onChange={(event) => { setKey(event.target.value as SettingKey); }}
        disabled={saving}
      >
        <option value="memory_suppression_enabled">Memory suppression enabled</option>
        <option value="findings_severity_threshold">Findings severity threshold</option>
        {/* Team scope is unsupported for this setting (the API answers 422). */}
        {!scope.startsWith("team:") && (
          <option value="architecture_use_product_knowledge">Use product knowledge in architecture review</option>
        )}
      </select>

      {key !== "findings_severity_threshold" ? (
        <>
          <label className="flex min-h-11 items-center">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => { setEnabled(event.target.checked); }}
              disabled={saving}
              aria-describedby={key === "architecture_use_product_knowledge" ? `setting-help-${scope}` : undefined}
            />
            Enabled
          </label>
          {key === "architecture_use_product_knowledge" && (
            <p id={`setting-help-${scope}`} className="text-muted">{ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP}</p>
          )}
        </>
      ) : (
        <label>
          Threshold
          <select className="ds-select"
            value={threshold}
            onChange={(event) => { setThreshold(event.target.value as (typeof SEVERITY_OPTIONS)[number]); }}
            disabled={saving}
          >
            {SEVERITY_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      )}

      <button className="ds-button" data-intent="secondary" type="button" onClick={() => void handleSubmit()} disabled={saving}>
        {saving ? "Saving…" : "Save setting"}
      </button>
      {error && (
        <p role="alert" className="font-semibold text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function titleCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Known keys get a label and a badge; anything else shows raw key + JSON so nothing is hidden.
function SettingValue({ settingKey, value }: { settingKey: string; value: Record<string, unknown> }): JSX.Element {
  if ((settingKey === "memory_suppression_enabled" || settingKey === "architecture_use_product_knowledge") && typeof value.enabled === "boolean") {
    return <span className="ds-badge" data-intent={value.enabled ? "success" : "neutral"}>{value.enabled ? "On" : "Off"}</span>;
  }
  if (settingKey === "findings_severity_threshold" && typeof value.threshold === "string") {
    return <span className="ds-badge" data-intent="neutral">{titleCase(value.threshold)}</span>;
  }
  return <code className="font-mono text-xs">{JSON.stringify(value)}</code>;
}

const SETTING_LABELS: Record<string, string> = {
  memory_suppression_enabled: "Memory suppression",
  findings_severity_threshold: "Severity threshold",
  architecture_use_product_knowledge: "Product knowledge in architecture review",
};

function ScopeCard({
  title,
  node,
  onSaved,
  support,
}: {
  title?: string;
  node: ScopeSettings;
  onSaved: (scope: string, key: string) => void;
  support: ProductKnowledgeSupport;
}): JSX.Element {
  const entries = Object.entries(node.settings);
  return (
    <div className="mb-4 ds-card p-4">
      {title ? <h3>{title}</h3> : <h2>Current settings</h2>}
      {node.using_platform_defaults ? (
        <EmptyState title="Using platform defaults." />
      ) : entries.length === 0 ? (
        <EmptyState title="Nothing configured yet at this scope." />
      ) : (
        <dl className="flex max-w-3xl flex-col gap-3">
          {entries.map(([settingKey, value]) => (
            <div key={settingKey} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <dt>
                {SETTING_LABELS[settingKey] ?? settingKey}
                {SETTING_LABELS[settingKey] && <span className="block font-mono text-xs text-muted">{settingKey}</span>}
              </dt>
              <dd>
                <SettingValue settingKey={settingKey} value={value} />
                {node.effective?.[settingKey] && (
                  <span className="ml-2 text-muted">from {node.effective[settingKey].source}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-4 flex max-w-3xl flex-col gap-6">
        <div role="group" aria-labelledby={`change-${node.scope}`}>
          {/* One level under the card's own heading (h2 "Current settings" or h3 title) */}
          {title ? (
            <h4 id={`change-${node.scope}`}>Change a setting</h4>
          ) : (
            <h3 id={`change-${node.scope}`}>Change a setting</h3>
          )}
          <p className="mb-2 text-muted">Saving applies the value at this scope and overrides what it inherits.</p>
          <SettingForm scope={node.scope} onSaved={onSaved} />
        </div>
        {/* Provider settings are team-scope-unsupported (tenancy.settings). */}
        {!node.scope.startsWith("team:") && (
          <ProductKnowledgePanel node={node} support={support} onSaved={onSaved} />
        )}
        {/* The classifier is org scope only (the API refuses every other scope). */}
        {node.scope.startsWith("org:") && (
          <ClassifierPanel node={node} support={support} onSaved={onSaved} />
        )}
      </div>
    </div>
  );
}

function scopeNamesOf(tree: ConfigTree | null): Record<string, string> {
  const names: Record<string, string> = { platform: "platform" };
  for (const org of tree?.orgs ?? []) {
    names[org.scope] = `org ${org.name}`;
    for (const repo of org.repos) names[repo.scope] = `repo ${repo.name}`;
  }
  return names;
}

// One fetch of the config tree plus the credential list (kept separate so a credentials
// failure never blanks the forms), shared by both configuration pages.
function useConfigData() {
  const fetcher = useCallback(() => api.getConfig(), []);
  const { state, reload } = useAsyncData(fetcher);
  const credentialsFetcher = useCallback(() => api.getProductKnowledgeCredentials(), []);
  const { state: credentials, reload: reloadCredentials } = useAsyncData(credentialsFetcher);
  const { notice, showSuccess, dismiss } = useNotice();
  const tree = state.status === "success" ? state.data : null;
  const support: ProductKnowledgeSupport = useMemo(
    () => ({
      credentials,
      onRetryCredentials: reloadCredentials,
      scopeNames: scopeNamesOf(tree),
    }),
    [credentials, reloadCredentials, tree]
  );

  function handleSaved(_scope: string, key: string): void {
    showSuccess(`Saved ${key}.`);
    reload();
  }

  return { state, reload, notice, dismiss, support, handleSaved };
}

// US-A13: platform-wide settings and integrations.
export function PlatformConfigScreen(): JSX.Element {
  const { state, reload, notice, dismiss, support, handleSaved } = useConfigData();

  return (
    <div>
      <h1>Platform settings</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading configuration…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && (
        <ScopeCard
          node={{
            id: "platform",
            name: "Platform",
            scope: "platform",
            settings: state.data.platform_settings,
            using_platform_defaults: false,
            effective: state.data.platform_effective,
          }}
          onSaved={handleSaved}
          support={support}
        />
      )}
    </div>
  );
}

function ScopeSection({ heading, children }: { heading: string; children: ReactNode }): JSX.Element {
  return (
    <section aria-label={heading}>
      <h2>{heading}</h2>
      {children}
    </section>
  );
}

// US-A12, US-A13: org list, and one org's own settings with its repos and teams.
export function OrganizationsScreen(): JSX.Element {
  const { orgId } = useParams();
  const { state, reload, notice, dismiss, support, handleSaved } = useConfigData();
  const org = state.status === "success" ? state.data.orgs.find((o) => o.id === orgId) : undefined;

  return (
    <div>
      <h1>{orgId ? (org ? org.name : "Organization") : "Organizations"}</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading configuration…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && !orgId && (
        state.data.orgs.length === 0 ? (
          <EmptyState
            title="No organizations connected yet."
            description="An org appears here once the GitHub App is installed on it. See Connect a GitHub App in the README."
          />
        ) : (
          <ul className="flex max-w-3xl flex-col gap-3">
            {state.data.orgs.map((o) => (
              <li key={o.id} className="ds-card p-4">
                <Link to={`/config/organizations/${o.id}`} className="font-semibold">{o.name}</Link>
                <p className="text-muted">
                  {o.repos.length} {o.repos.length === 1 ? "repository" : "repositories"}, {o.teams.length}{" "}
                  {o.teams.length === 1 ? "team" : "teams"}
                  {o.using_platform_defaults && " · using platform defaults"}
                </p>
              </li>
            ))}
          </ul>
        )
      )}
      {state.status === "success" && orgId && !org && (
        <EmptyState title="Organization not found." description="It may have been disconnected." />
      )}
      {org && (
        <>
          <p><Link to="/config/organizations">← All organizations</Link></p>
          <ScopeCard node={org} onSaved={handleSaved} support={support} />
          {org.repos.length > 0 && (
            <ScopeSection heading="Repositories">
              {org.repos.map((repo) => (
                <ScopeCard key={repo.id} title={repo.name} node={repo} onSaved={handleSaved} support={support} />
              ))}
            </ScopeSection>
          )}
          {org.teams.length > 0 && (
            <ScopeSection heading="Teams">
              {org.teams.map((team) => (
                <ScopeCard key={team.id} title={team.name} node={team} onSaved={handleSaved} support={support} />
              ))}
            </ScopeSection>
          )}
        </>
      )}
    </div>
  );
}
