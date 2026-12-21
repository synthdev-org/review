import type { JSX } from "react";
import { Link, useParams } from "react-router-dom";

import { EmptyState } from "../components/StateViews";
import { ChangeSetting, CurrentSettings } from "./Config";
import { useOrgPage } from "./OrganizationLayout";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

function ScopePage({ kind }: { kind: "repo" | "team" }): JSX.Element {
  const { org, support, onSaved } = useOrgPage();
  const params = useParams();
  const id = kind === "repo" ? params.repoId : params.teamId;
  const label = kind === "repo" ? "repositories" : "teams";
  const node = (kind === "repo" ? org.repos : org.teams).find((n) => n.id === id);
  const back = (
    <p><Link to={`/config/organizations/${org.id}/${label}`}>← All {label}</Link></p>
  );

  if (!node) {
    return (
      <>
        {back}
        <EmptyState title={kind === "repo" ? "Repository not found." : "Team not found."} description="It may have been removed." />
      </>
    );
  }
  return (
    <>
      {back}
      <h2>{node.name}</h2>
      <CurrentSettings node={node} level={3} />
      <ChangeSetting node={node} onSaved={onSaved} level={3} />
      {/* Provider settings are team-scope-unsupported (tenancy.settings). */}
      {kind === "repo" && <ProductKnowledgePanel node={node} support={support} onSaved={onSaved} headingLevel={3} />}
    </>
  );
}

// /config/organizations/:orgId/repositories/:repoId
export function RepositoryPage(): JSX.Element {
  return <ScopePage kind="repo" />;
}

// /config/organizations/:orgId/teams/:teamId
export function TeamPage(): JSX.Element {
  return <ScopePage kind="team" />;
}
