import type { JSX } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { ListFilter } from "../components/ListFilter";
import { EmptyState } from "../components/StateViews";
import { StatusBadge } from "../components/StatusBadge";
import type { ScopeSettings } from "../api/types";
import { ClassifierPanel } from "./ClassifierPanel";
import { useOrgPage } from "./OrganizationLayout";
import { SettingsList } from "./SettingsList";
import { ProductKnowledgePanel } from "./ProductKnowledgePanel";

const FILTER_FROM = 5;

// /config/organizations/:orgId/settings
export function OrganizationSettings(): JSX.Element {
  const { org, support, onSaved } = useOrgPage();
  return (
    <section aria-labelledby="org-settings-heading">
      <h2 id="org-settings-heading">Settings</h2>
      <SettingsList node={org} onSaved={onSaved} scopeNames={support.scopeNames} />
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
  const [query, setQuery] = useState("");
  const shown = items.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const plural = (n: number): string => `${String(n)} ${n === 1 ? noun[0] : noun[1]}`;
  return (
    <section aria-labelledby={`list-${heading}`}>
      <h2 id={`list-${heading}`}>{heading}</h2>
      {items.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <>
          {items.length >= FILTER_FROM && <ListFilter label={`Filter ${noun[1]}`} value={query} onChange={setQuery} />}
          <p className="mb-2 text-muted" role="status">
            {query ? `${String(shown.length)} of ${plural(items.length)}` : plural(items.length)}
          </p>
          {shown.length === 0 ? (
            <EmptyState title={`No ${noun[1]} match.`} description="Try a different name." />
          ) : (
            <ul className="flex max-w-3xl flex-col gap-3">
              {shown.map((item) => (
                <li key={item.id} className="ds-card flex flex-wrap items-center justify-between gap-2 p-4">
                  <Link to={`${basePath}/${item.id}`} className="font-semibold">{item.name}</Link>
                  <StatusBadge>{item.using_platform_defaults ? "Using inherited settings" : "Custom settings"}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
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
