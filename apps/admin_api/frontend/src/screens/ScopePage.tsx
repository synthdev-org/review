import type { JSX } from "react";
import { Navigate, Outlet, useOutletContext, useParams } from "react-router-dom";

import { EmptyState } from "../components/StateViews";
import { TabNav } from "../components/TabNav";
import type { ScopeSettings } from "../api/types";
import { useOrgPage, type OrgPageContext } from "./OrganizationLayout";
import { SettingsList } from "./SettingsList";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

interface RepoPageContext extends OrgPageContext {
  node: ScopeSettings;
}

// /config/organizations/:orgId/repositories/:repoId: Settings and Product knowledge are sub-tabs
// (the breadcrumbs above come from OrganizationLayout).
export function RepositoryPage(): JSX.Element {
  const ctx = useOrgPage();
  const { repoId } = useParams();
  const node = ctx.org.repos.find((n) => n.id === repoId);
  if (!node) return <EmptyState level={2} title="Repository not found." description="It may have been removed." />;
  const base = `/config/organizations/${ctx.org.id}/repositories/${node.id}`;
  return (
    <>
      <h2>{node.name}</h2>
      <TabNav
        label="Repository"
        items={[
          { to: `${base}/settings`, label: "Settings" },
          { to: `${base}/product-knowledge`, label: "Product knowledge" },
        ]}
      />
      <Outlet context={{ ...ctx, node } satisfies RepoPageContext} />
    </>
  );
}

export const repositoryIndex = <Navigate to="settings" replace />;

export function RepositorySettings(): JSX.Element {
  const { node, onSaved, support } = useOutletContext<RepoPageContext>();
  return <SettingsList node={node} onSaved={onSaved} scopeNames={support.scopeNames} />;
}

export function RepositoryProductKnowledge(): JSX.Element {
  const { node, onSaved, support } = useOutletContext<RepoPageContext>();
  return <ProductKnowledgePanel node={node} support={support} onSaved={onSaved} headingLevel={3} />;
}

// /config/organizations/:orgId/teams/:teamId
export function TeamPage(): JSX.Element {
  const { org, support, onSaved } = useOrgPage();
  const { teamId } = useParams();
  const node = org.teams.find((n) => n.id === teamId);
  if (!node) return <EmptyState level={2} title="Team not found." description="It may have been removed." />;
  return (
    <>
      <h2>{node.name}</h2>
      <p className="text-muted">
        Product knowledge is not set per team. Configure it for the organization or a repository.
      </p>
      <SettingsList node={node} onSaved={onSaved} scopeNames={support.scopeNames} />
    </>
  );
}
