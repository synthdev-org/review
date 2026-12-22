import type { JSX } from "react";
import { useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";

import { AuthProvider } from "./auth/AuthContext";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { OrganizationsScreen, PlatformConfigScreen } from "./screens/Config";
import { organizationRoutes } from "./screens/organizationRoutes";
import { DashboardScreen } from "./screens/Dashboard";
import { LoginScreen } from "./screens/Login";
import { ArchitectureRulesScreen } from "./screens/ArchitectureRules";
import { MemoryQueueScreen } from "./screens/MemoryQueue";
import { ModelRoutingScreen } from "./screens/ModelRouting";
import { SsoSettingsScreen } from "./screens/SsoSettings";
import { UserInviteScreen } from "./screens/UserInvite";
import { UserCreateScreen } from "./screens/UserCreate";
import { UsersScreen } from "./screens/Users";
import { UserDetailScreen } from "./screens/UserDetail";
import { InvitationsScreen } from "./screens/Invitations";
import { RuleDetailScreen } from "./screens/RuleDetail";
import { RuleFormScreen } from "./screens/RuleForm";

// Primary flow per the PRD's UX & Design section: "login → dashboard
// (stats + usage) → org/repo/team config → Memory review queue → model
// routing," each reachable from Layout.tsx's persistent nav, no forced
// linear wizard — every route below is independently reachable.
const TITLES: Readonly<Record<string, string>> = {
  "/login": "Sign in",
  "/dashboard": "Dashboard",
  "/memory": "Memory queue",
  "/rules": "Architecture rules",
  "/rules/new": "Add rule",
  "/config/platform": "Platform settings",
  "/config/organizations": "Organizations",
  "/model-routing": "Model routing",
  "/users": "Users",
  "/users/new": "Add user",
  "/users/invite": "Invite with SSO",
  "/users/invitations": "Invitations",
  "/sso": "Single sign-on",
};

const ORG_TABS: Readonly<Record<string, string>> = {
  settings: "Organization settings",
  "product-knowledge": "Product knowledge",
  classifier: "Classifier",
  repositories: "Repositories",
  teams: "Teams",
};

function titleFor(pathname: string): string | undefined {
  const m = /^\/config\/organizations\/[^/]+\/([^/]+)/.exec(pathname);
  if (m) return ORG_TABS[m[1]];
  if (pathname in TITLES) return TITLES[pathname];
  if (/^\/rules\/[^/]+\/edit$/.test(pathname)) return "Edit rule";
  if (/^\/rules\/[^/]+$/.test(pathname)) return "Rule";
  if (/^\/users\/[^/]+$/.test(pathname)) return "User";
  if (pathname === "/architecture-rules") return undefined;
  // Redirect-only paths keep the default title; anything else is the not-found screen.
  return /^\/(config(\/organizations\/[^/]+)?)?\/?$/.test(pathname) ? undefined : "Page not found";
}

function NotFound(): JSX.Element {
  return (
    <div>
      <h1>Page not found</h1>
      <p>There is no page at this address. It may have moved, or the link may be wrong.</p>
      <p><Link to="/dashboard">Go to the Dashboard</Link></p>
    </div>
  );
}

export function App(): JSX.Element {
  const { pathname } = useLocation();
  useEffect(() => {
    const screen = titleFor(pathname);
    document.title = screen ? `${screen} - review Admin` : "review Admin";
  }, [pathname]);

  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginScreen />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/dashboard" element={<DashboardScreen />} />
          <Route path="/memory" element={<MemoryQueueScreen />} />
          <Route path="/rules" element={<ArchitectureRulesScreen />} />
          <Route path="/rules/new" element={<RuleFormScreen />} />
          <Route path="/rules/:id" element={<RuleDetailScreen />} />
          <Route path="/rules/:id/edit" element={<RuleFormScreen />} />
          <Route path="/config/platform" element={<PlatformConfigScreen />} />
          <Route path="/config/organizations" element={<OrganizationsScreen />} />
          {organizationRoutes()}
          <Route path="/model-routing" element={<ModelRoutingScreen />} />
          <Route path="/users" element={<UsersScreen />} />
          <Route path="/users/new" element={<UserCreateScreen />} />
          <Route path="/users/invite" element={<UserInviteScreen />} />
          <Route path="/users/invitations" element={<InvitationsScreen />} />
          <Route path="/users/:id" element={<UserDetailScreen />} />
          <Route path="/sso" element={<SsoSettingsScreen />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="/architecture-rules" element={<Navigate to="/rules" replace />} />
        <Route path="/config" element={<Navigate to="/config/platform" replace />} />
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </AuthProvider>
  );
}
