import type { JSX } from "react";
import { Link } from "react-router-dom";

import { EmptyState } from "../components/StateViews";
import type { ScopeSettings } from "../api/types";
import { ClassifierPanel } from "./ClassifierPanel";
import { useOrgPage } from "./OrganizationLayout";
import { SettingsList } from "./SettingsList";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

// /config/organizations/:orgId/settings
export function OrganizationSettings(): JSX.Element {
  const { org, onSaved } = useOrgPage();
  return (
    <section aria-labelledby="org-settings-heading">
      <h2 id="org-settings-heading">Settings</h2>
      <SettingsList node={org} onSaved={onSaved} />
    </section>
  );
}

// /config/organizations/:orgId/product-knowledge
export function OrganizationProductKnowledge(): JSX.Element {
  const { org, support, onSaved } = useOrgPage();
  return <ProductKnowledgePanel node={org} support={support} onSaved={onSaved} headingLevel={2} />;
}

// /config/organizations/:orgId/classifier (org scope only: the API refuses every other scope)
export function OrganizationClassifier(): JSX.Element {
  const { org, support, onSaved } = useOrgPage();
  return <ClassifierPanel node={org} support={support} onSaved={onSaved} headingLevel={2} />;
}

function ScopeList({
  heading,
  noun,
  empty,
  items,
  basePath,
}: {
  heading: string;
  noun: [string, string];
  empty: string;
  items: ScopeSettings[];
  basePath: string;
}): JSX.Element {
  return (
    <section aria-labelledby={`list-${heading}`}>
      <h2 id={`list-${heading}`}>{heading}</h2>
      {items.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <>
          <p className="mb-2 text-muted">{items.length} {items.length === 1 ? noun[0] : noun[1]}</p>
          <ul className="flex max-w-3xl flex-col gap-3">
            {items.map((item) => (
              <li key={item.id} className="ds-card p-4">
                <Link to={`${basePath}/${item.id}`} className="font-semibold">{item.name}</Link>
                {item.using_platform_defaults && <p className="text-muted">Using platform defaults</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// /config/organizations/:orgId/repositories
export function OrganizationRepositories(): JSX.Element {
  const { org } = useOrgPage();
  return (
    <ScopeList
      heading="Repositories"
      noun={["repository", "repositories"]}
      empty="No repositories connected yet."
      items={org.repos}
      basePath={`/config/organizations/${org.id}/repositories`}
    />
  );
}

// /config/organizations/:orgId/teams
export function OrganizationTeams(): JSX.Element {
  const { org } = useOrgPage();
  return (
    <ScopeList
      heading="Teams"
      noun={["team", "teams"]}
      empty="No teams yet."
      items={org.teams}
      basePath={`/config/organizations/${org.id}/teams`}
    />
  );
}
