import type { JSX } from "react";
import { Navigate, Route } from "react-router-dom";

import { OrganizationLayout } from "./OrganizationLayout";
import {
  OrganizationClassifier,
  OrganizationProductKnowledge,
  OrganizationRepositories,
  OrganizationSettings,
  OrganizationTeams,
} from "./OrganizationPages";
import { RepositoryPage, RepositoryProductKnowledge, RepositorySettings, repositoryIndex, TeamPage } from "./ScopePage";

// The organization route tree, shared by App (wrapped in ProtectedRoute) and the screen tests.
// Not a component: <Routes> only accepts <Route> elements as children.
export function organizationRoutes(wrap: (page: JSX.Element) => JSX.Element = (page) => page): JSX.Element {
  return (
    <Route path="/config/organizations/:orgId" element={wrap(<OrganizationLayout />)}>
      <Route index element={<Navigate to="settings" replace />} />
      <Route path="settings" element={<OrganizationSettings />} />
      <Route path="product-knowledge" element={<OrganizationProductKnowledge />} />
      <Route path="classifier" element={<OrganizationClassifier />} />
      <Route path="repositories" element={<OrganizationRepositories />} />
      <Route path="repositories/:repoId" element={<RepositoryPage />}>
        <Route index element={repositoryIndex} />
        <Route path="settings" element={<RepositorySettings />} />
        <Route path="product-knowledge" element={<RepositoryProductKnowledge />} />
      </Route>
      <Route path="teams" element={<OrganizationTeams />} />
      <Route path="teams/:teamId" element={<TeamPage />} />
    </Route>
  );
}
