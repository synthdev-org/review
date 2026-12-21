import type { JSX } from "react";
import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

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

// Primary flow per the PRD's UX & Design section: "login → dashboard
// (stats + usage) → org/repo/team config → Memory review queue → model
// routing," each reachable from Layout.tsx's persistent nav, no forced
// linear wizard — every route below is independently reachable.
const TITLES: Readonly<Record<string, string>> = {
  "/login": "Sign in",
  "/dashboard": "Dashboard",
  "/memory": "Memory queue",
  "/architecture-rules": "Architecture rules",
  "/config/platform": "Platform settings",
  "/config/organizations": "Organizations",
  "/model-routing": "Model routing",
  "/users": "Users",
  "/users/new": "Add user",
  "/users/invite": "Invite user",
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
  return m ? ORG_TABS[m[1]] : TITLES[pathname];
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
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/memory"
          element={
            <ProtectedRoute>
              <MemoryQueueScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/architecture-rules"
          element={
            <ProtectedRoute>
              <ArchitectureRulesScreen />
            </ProtectedRoute>
          }
        />
        <Route path="/config" element={<Navigate to="/config/platform" replace />} />
        <Route
          path="/config/platform"
          element={
            <ProtectedRoute>
              <PlatformConfigScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/config/organizations"
          element={
            <ProtectedRoute>
              <OrganizationsScreen />
            </ProtectedRoute>
          }
        />
        {organizationRoutes((page) => (
          <ProtectedRoute>{page}</ProtectedRoute>
        ))}
        <Route
          path="/model-routing"
          element={
            <ProtectedRoute>
              <ModelRoutingScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/users"
          element={
            <ProtectedRoute>
              <UsersScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/users/new"
          element={
            <ProtectedRoute>
              <UserCreateScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/users/invite"
          element={
            <ProtectedRoute>
              <UserInviteScreen />
            </ProtectedRoute>
          }
        />
        <Route
          path="/sso"
          element={
            <ProtectedRoute>
              <SsoSettingsScreen />
            </ProtectedRoute>
          }
        />
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </AuthProvider>
  );
}
