import type { JSX } from "react";
import { Outlet, useLocation, useOutletContext, useParams } from "react-router-dom";

import { Breadcrumbs, type Crumb } from "../components/Breadcrumbs";
import { Notice } from "../components/Notice";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { TabNav } from "../components/TabNav";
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

const TABS = [
  ["settings", "Settings"],
  ["product-knowledge", "Product knowledge"],
  ["classifier", "Classifier"],
  ["repositories", "Repositories"],
  ["teams", "Teams"],
] as const;

// Organizations / org / Repositories / repo, from the URL: /config/organizations/:orgId/:section/:id
function crumbsFor(org: OrgConfig | undefined, pathname: string): Crumb[] {
  const base = [{ label: "Organizations", to: "/config/organizations" }];
  if (!org) return [...base, { label: "Organization" }];
  const [, , , , section, id] = pathname.split("/");
  const orgPath = `/config/organizations/${org.id}`;
  if ((section !== "repositories" && section !== "teams") || !id) return [...base, { label: org.name }];
  const items = section === "repositories" ? org.repos : org.teams;
  return [
    ...base,
    { label: org.name, to: `${orgPath}/settings` },
    { label: section === "repositories" ? "Repositories" : "Teams", to: `${orgPath}/${section}` },
    { label: items.find((n) => n.id === id)?.name ?? "Not found" },
  ];
}

// US-A12, US-A13: shared frame of one organization's pages: breadcrumbs, h1, saved notice,
// the "Organization" tab bar, then the routed page. One config fetch serves every sub-page.
// The notice stays until dismissed: its text names the setting and scope it applies to.
export function OrganizationLayout(): JSX.Element {
  const { orgId } = useParams();
  const { state, reload, notice, dismiss, support, handleSaved } = useConfigData();
  const { pathname } = useLocation();
  const org = state.status === "success" ? state.data.orgs.find((o) => o.id === orgId) : undefined;

  return (
    <div>
      <Breadcrumbs items={crumbsFor(org, pathname)} />
      <h1>{org ? org.name : state.status === "loading" ? "Loading organization…" : "Organization"}</h1>
      <Notice notice={notice} onDismiss={dismiss} />

      {state.status === "loading" && <LoadingState label="Loading configuration…" />}
      {state.status === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.status === "success" && !org && (
        <EmptyState level={2} title="Organization not found." description="It may have been disconnected." />
      )}
      {org && (
        <>
          <TabNav
            label="Organization"
            items={TABS.map(([path, label]) => ({ to: `/config/organizations/${org.id}/${path}`, label }))}
          />
          <Outlet context={{ org, support, onSaved: handleSaved } satisfies OrgPageContext} />
        </>
      )}
    </div>
  );
}
