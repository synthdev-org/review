import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useCallback, useMemo } from "react";

import * as api from "../api/endpoints";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useNotice } from "../hooks/useNotice";
import type { ConfigTree, ScopeSettings } from "../api/types";
import { ProductKnowledgePanel, type ProductKnowledgeSupport } from "./ProductKnowledgePanel";
import { SettingsList } from "./SettingsList";

// The platform page: every setting as its own row, then the product-knowledge panel.
function ScopeCard({
  node,
  onSaved,
  support,
}: {
  node: ScopeSettings;
  onSaved: (scope: string, key: string) => void;
  support: ProductKnowledgeSupport;
}): JSX.Element {
  return (
    <>
      <section aria-labelledby={`settings-${node.scope}`} className="mb-4 ds-card p-4">
        <h2 id={`settings-${node.scope}`}>Settings</h2>
        <SettingsList node={node} onSaved={onSaved} />
      </section>
      <div className="max-w-3xl">
        <ProductKnowledgePanel node={node} support={support} onSaved={onSaved} headingLevel={2} />
      </div>
    </>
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
export function useConfigData() {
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

// US-A12: the list of connected orgs; each links to its own sub-pages (see OrganizationLayout).
export function OrganizationsScreen(): JSX.Element {
  const { state, reload, notice, dismiss } = useConfigData();

  return (
    <div>
      <h1>Organizations</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading configuration…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && (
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
    </div>
  );
}
