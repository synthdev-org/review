import { useEffect, type JSX } from "react";
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams } from "react-router-dom";

import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import type { OrgConfig } from "../api/types";
import type { ProductKnowledgeSupport } from "./ProductKnowledgePanel";
import { useConfigData } from "./Config";

export interface OrgPageContext {
  org: OrgConfig;
  support: ProductKnowledgeSupport;
  onSaved: (scope: string, key: string) => void;
}

export function useOrgPage(): OrgPageContext {
  return useOutletContext<OrgPageContext>();
}

// Same look as the primary nav's links (components/Layout.tsx).
const tabLink =
  "flex min-h-11 items-center px-0.5 text-muted no-underline aria-[current=page]:text-primary aria-[current=page]:font-bold aria-[current=page]:underline";

const TABS = [
  ["settings", "Settings"],
  ["product-knowledge", "Product knowledge"],
  ["classifier", "Classifier"],
  ["repositories", "Repositories"],
  ["teams", "Teams"],
] as const;

// US-A12, US-A13: shared frame of one organization's pages: h1, saved notice, the
// "Organization" tab bar, then the routed page. One config fetch serves every sub-page.
export function OrganizationLayout(): JSX.Element {
  const { orgId } = useParams();
  const { state, reload, notice, dismiss, support, handleSaved } = useConfigData();
  const { pathname } = useLocation();
  // A saved notice only applies to the page it was saved on.
  useEffect(() => dismiss(), [pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  const org = state.status === "success" ? state.data.orgs.find((o) => o.id === orgId) : undefined;

  return (
    <div>
      <h1>{org ? org.name : "Organization"}</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading configuration…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && !org && (
        <>
          <EmptyState title="Organization not found." description="It may have been disconnected." />
          <p><Link to="/config/organizations">← All organizations</Link></p>
        </>
      )}
      {org && (
        <>
          <p><Link to="/config/organizations">← All organizations</Link></p>
          <nav aria-label="Organization" className="mb-4 border-b border-border">
            <ul className="flex flex-wrap gap-x-6 gap-y-1">
              {TABS.map(([path, label]) => (
                <li key={path}>
                  <NavLink className={tabLink} to={`/config/organizations/${org.id}/${path}`}>{label}</NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <Outlet context={{ org, support, onSaved: handleSaved } satisfies OrgPageContext} />
        </>
      )}
    </div>
  );
}
