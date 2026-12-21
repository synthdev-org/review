// Thin, typed wrappers over apiRequest — one function per
// apps/admin_api route. Screens call these, never `apiRequest` directly, so every
// endpoint's path/method/response type is named and typo-checked in one
// place.

import { apiRequest } from "./client";
import type {
  ClassifierProbeResult,
  AdminStatsView,
  AdminUser,
  BulkOperationResponse,
  ArchitectureRule,
  ArchitectureRuleInput,
  ConfigTree,
  ListArchitectureRulesResponse,
  DeleteMemoryEntryResponse,
  Invitation,
  ListMemoryEntriesResponse,
  ListUsersResponse,
  MemoryEntry,
  ModelRoutingView,
  ProductKnowledgeCredential,
  Role,
  SessionInfo,
  SettingRow,
  SsoConfigInput,
  SsoConfigView,
  SsoTestResult,
  TestConnectionResult,
} from "./types";

// --- Auth ---

export function login(username: string, password: string): Promise<SessionInfo> {
  return apiRequest<SessionInfo>("/auth/login", { method: "POST", body: { username, password } });
}

export function getOidcConfig(): Promise<{ enabled: boolean }> {
  return apiRequest<{ enabled: boolean }>("/auth/oidc/config");
}

export function logout(): Promise<{ logged_out: boolean }> {
  return apiRequest("/auth/logout", { method: "POST" });
}

export function changePassword(currentPassword: string, newPassword: string): Promise<SessionInfo> {
  return apiRequest<SessionInfo>("/auth/change-password", {
    method: "POST",
    body: { current_password: currentPassword, new_password: newPassword },
  });
}

export function getSession(): Promise<SessionInfo> {
  return apiRequest<SessionInfo>("/auth/session");
}

// --- Users ---

export async function listUsers(): Promise<AdminUser[]> {
  const response = await apiRequest<ListUsersResponse>("/users");
  return response.users;
}

export function createUser(username: string, password: string, role: Role): Promise<AdminUser> {
  return apiRequest<AdminUser>("/users", { method: "POST", body: { username, password, role } });
}

export function deactivateUser(userId: string): Promise<AdminUser> {
  return apiRequest<AdminUser>(`/users/${encodeURIComponent(userId)}/deactivate`, {
    method: "PATCH",
  });
}

export function setUserRole(userId: string, role: Role): Promise<AdminUser> {
  return apiRequest<AdminUser>(`/users/${encodeURIComponent(userId)}/role`, {
    method: "PATCH",
    body: { role },
  });
}

export function reactivateUser(userId: string): Promise<AdminUser> {
  return apiRequest<AdminUser>(`/users/${encodeURIComponent(userId)}/reactivate`, { method: "POST" });
}

export function setUserEmail(userId: string, email: string | null): Promise<AdminUser> {
  return apiRequest<AdminUser>(`/users/${encodeURIComponent(userId)}/email`, {
    method: "PATCH",
    body: { email },
  });
}

// --- Invitations ---

export function listInvitations(): Promise<Invitation[]> {
  return apiRequest<Invitation[]>("/invitations");
}

export function createInvitation(email: string, role: Role): Promise<Invitation> {
  return apiRequest<Invitation>("/invitations", { method: "POST", body: { email, role } });
}

export function revokeInvitation(invitationId: string): Promise<void> {
  return apiRequest<void>(`/invitations/${encodeURIComponent(invitationId)}`, { method: "DELETE" });
}

// --- Memory entries ---

export interface ListMemoryEntriesParams {
  orgId?: string;
  repoId?: string;
  teamId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

export function listMemoryEntries(
  params: ListMemoryEntriesParams = {}
): Promise<ListMemoryEntriesResponse> {
  const query = new URLSearchParams();
  if (params.orgId) query.set("org_id", params.orgId);
  if (params.repoId) query.set("repo_id", params.repoId);
  if (params.teamId) query.set("team_id", params.teamId);
  if (params.status) query.set("status", params.status);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  const qs = query.toString();
  return apiRequest<ListMemoryEntriesResponse>(`/memory-entries${qs ? `?${qs}` : ""}`);
}

export function approveMemoryEntry(
  entryId: string,
  entryType: "dismissed_finding" | "accepted_fix" | "correction"
): Promise<MemoryEntry> {
  return apiRequest<MemoryEntry>(`/memory-entries/${encodeURIComponent(entryId)}/approve`, {
    method: "POST",
    body: { entry_type: entryType },
  });
}

export function rejectMemoryEntry(entryId: string): Promise<MemoryEntry> {
  return apiRequest<MemoryEntry>(`/memory-entries/${encodeURIComponent(entryId)}/reject`, {
    method: "POST",
  });
}

export function deleteMemoryEntry(entryId: string): Promise<DeleteMemoryEntryResponse> {
  return apiRequest<DeleteMemoryEntryResponse>(
    `/memory-entries/${encodeURIComponent(entryId)}?confirm=true`,
    { method: "DELETE" }
  );
}

// US-A23: bulk-approve/bulk-reject — one explicit `entry_type` applied to
// every selected id for approve, none needed for reject (matches
// `_BulkApproveRequest`/`_BulkRejectRequest` on the backend).
export function bulkApproveMemoryEntries(
  entryIds: string[],
  entryType: "dismissed_finding" | "accepted_fix" | "correction"
): Promise<BulkOperationResponse> {
  return apiRequest<BulkOperationResponse>("/memory-entries/bulk-approve", {
    method: "POST",
    body: { entry_ids: entryIds, entry_type: entryType },
  });
}

export function bulkRejectMemoryEntries(entryIds: string[]): Promise<BulkOperationResponse> {
  return apiRequest<BulkOperationResponse>("/memory-entries/bulk-reject", {
    method: "POST",
    body: { entry_ids: entryIds },
  });
}

// --- Architecture rules ---

export function listArchitectureRules(
  params: { status?: string; limit?: number; offset?: number } = {}
): Promise<ListArchitectureRulesResponse> {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset) query.set("offset", String(params.offset));
  const qs = query.toString();
  return apiRequest<ListArchitectureRulesResponse>(`/architecture-rules${qs ? `?${qs}` : ""}`);
}

export function createArchitectureRule(
  repoId: string,
  rule: ArchitectureRuleInput
): Promise<ArchitectureRule> {
  return apiRequest<ArchitectureRule>("/architecture-rules", {
    method: "POST",
    body: { repo_id: repoId, ...rule },
  });
}

export function editArchitectureRule(
  ruleId: string,
  rule: Omit<ArchitectureRuleInput, "kind">
): Promise<ArchitectureRule> {
  return apiRequest<ArchitectureRule>(`/architecture-rules/${encodeURIComponent(ruleId)}`, {
    method: "PATCH",
    body: rule,
  });
}

export function setArchitectureRuleStatus(
  ruleId: string,
  action: "enable" | "disable" | "approve" | "reject"
): Promise<ArchitectureRule> {
  return apiRequest<ArchitectureRule>(
    `/architecture-rules/${encodeURIComponent(ruleId)}/${action}`,
    { method: "POST" }
  );
}

export function deleteArchitectureRule(ruleId: string): Promise<{ deleted: boolean }> {
  return apiRequest<{ deleted: boolean }>(
    `/architecture-rules/${encodeURIComponent(ruleId)}?confirm=true`,
    { method: "DELETE" }
  );
}

// --- Org/repo/team configuration ---

export function getConfig(): Promise<ConfigTree> {
  return apiRequest<ConfigTree>("/config");
}

export function deleteConfig(scope: string, key: string): Promise<void> {
  return apiRequest<void>(`/config/${encodeURIComponent(scope)}/${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
}

export function setConfig(
  scope: string,
  key: string,
  value: Record<string, unknown>
): Promise<SettingRow> {
  return apiRequest<SettingRow>(
    `/config/${encodeURIComponent(scope)}/${encodeURIComponent(key)}`,
    { method: "PUT", body: { value } }
  );
}

// --- Product knowledge provider ---

export function getProductKnowledgeCredentials(): Promise<ProductKnowledgeCredential[]> {
  return apiRequest<ProductKnowledgeCredential[]>("/product-knowledge/credentials");
}

export function testProductKnowledgeConnection(
  endpointUrl: string,
  credentialRef: string | null,
  signal?: AbortSignal,
  toolMapping?: Record<string, unknown>,
  opts?: { discoverTools?: boolean }
): Promise<TestConnectionResult> {
  return apiRequest<TestConnectionResult>("/product-knowledge/test-connection", {
    method: "POST",
    body: {
      endpoint_url: endpointUrl,
      credential_ref: credentialRef,
      ...(toolMapping ? { tool_mapping: toolMapping } : {}),
      ...(opts?.discoverTools ? { discover_tools: true } : {}),
    },
    signal,
  });
}

// --- Classifier provider ---

export function testClassifierConnection(
  body: { org_id: string; endpoint_url: string; credential_ref: string; model: string },
  signal?: AbortSignal
): Promise<ClassifierProbeResult> {
  return apiRequest<ClassifierProbeResult>("/classifier/test-connection", {
    method: "POST",
    body,
    signal,
  });
}

// --- Model routing ---

export function getModelRouting(orgId?: string): Promise<ModelRoutingView> {
  const qs = orgId ? `?org_id=${encodeURIComponent(orgId)}` : "";
  return apiRequest<ModelRoutingView>(`/model-routing${qs}`);
}

export function setModelRouting(
  stage: string,
  modelName: string,
  orgId: string | null
): Promise<unknown> {
  return apiRequest(`/model-routing/${encodeURIComponent(stage)}`, {
    method: "PUT",
    body: { org_id: orgId, model_name: modelName },
  });
}

// --- Admin-stats dashboard ---

export function getStats(): Promise<AdminStatsView> {
  return apiRequest<AdminStatsView>("/stats");
}

// --- Single sign-on (admin only) ---

export function getSsoConfig(): Promise<SsoConfigView> {
  return apiRequest<SsoConfigView>("/sso/config");
}

export function saveSsoConfig(body: SsoConfigInput): Promise<SsoConfigView> {
  return apiRequest<SsoConfigView>("/sso/config", { method: "PUT", body });
}

export function testSsoConnection(issuer?: string): Promise<SsoTestResult> {
  return apiRequest<SsoTestResult>("/sso/test", { method: "POST", ...(issuer ? { body: { issuer } } : {}) });
}
