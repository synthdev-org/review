// Types mirroring apps/admin_api's pydantic response models. Kept
// hand-written (not codegen'd from an OpenAPI schema) since no codegen
// pipeline exists anywhere else in this repo yet — matches every field
// name/shape in the Python route modules exactly, checked against source
// during drafting, not guessed.

export type Role = "admin" | "viewer";

export interface SessionInfo {
  username: string;
  role: Role;
  // True for the bootstrap admin until they choose their own password.
  must_change_password: boolean;
}

// --- Users ---

export interface AdminUser {
  id: string;
  username: string;
  role: Role;
  email?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export interface Invitation {
  id: string;
  email: string;
  role: Role;
  invited_by: string;
  expires_at: string;
  status: InvitationStatus;
}

export interface ListUsersResponse {
  users: AdminUser[];
}

// --- Memory entries ---

export type MemoryStatus = "pending" | "approved" | "rejected";
export type MemoryEntryType = "dismissed_finding" | "accepted_fix" | "correction" | null;

export interface MemoryEntry {
  id: string;
  repo_id: string;
  org_id: string | null;
  team_id: string | null;
  entry_type: MemoryEntryType;
  status: MemoryStatus;
  raw_signal_type: string;
  raw_signal_detail: Record<string, unknown>;
  posted_finding_comment_id: number;
  embedding: number[] | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ListMemoryEntriesResponse {
  entries: MemoryEntry[];
  total: number;
}

export interface DeleteMemoryEntryResponse {
  deleted: boolean;
  entry_id: string;
}

// US-A23: one selected id's own outcome inside a bulk-approve/bulk-reject
// call — mirrors `apps/admin_api/memory_routes.py`'s `_BulkItemResult`.
export interface BulkItemResult {
  entry_id: string;
  success: boolean;
  error: string | null;
}

export interface BulkOperationResponse {
  results: BulkItemResult[];
}

// --- Architecture rules (mirrors memory/architecture_rule.py) ---

export type ArchitectureRuleKind = "boundary" | "guidance";

export interface ArchitectureRule {
  id: string;
  org_id: string | null;
  repo_id: string | null;
  team_id: string | null;
  kind: ArchitectureRuleKind;
  source: "authored" | "inferred";
  status: MemoryStatus;
  source_pattern: string | null;
  target_pattern: string | null;
  guidance_text: string | null;
  evidence_import_count: number | null;
  evidence_file_count: number | null;
  created_at: string;
  updated_at: string;
}

export interface ListArchitectureRulesResponse {
  rules: ArchitectureRule[];
  total: number;
}

export interface ArchitectureRuleInput {
  kind: ArchitectureRuleKind;
  source_pattern?: string;
  target_pattern?: string;
  guidance_text?: string;
}

// --- Org/repo/team configuration ---

// One key's resolved value at a node plus the scope descriptor it came from
// (`tenancy.settings.EffectiveSetting`). Computed server-side so the UI never
// re-implements precedence.
export interface EffectiveSetting {
  value: Record<string, unknown>;
  source: string;
}

export interface ScopeSettings {
  id: string;
  name: string;
  scope: string;
  settings: Record<string, Record<string, unknown>>;
  using_platform_defaults: boolean;
  effective?: Record<string, EffectiveSetting>;
}

export interface OrgConfig extends ScopeSettings {
  repos: ScopeSettings[];
  teams: ScopeSettings[];
}

export interface ConfigTree {
  platform_settings: Record<string, Record<string, unknown>>;
  platform_effective?: Record<string, EffectiveSetting>;
  orgs: OrgConfig[];
}

export interface SettingRow {
  org_id: string | null;
  repo_id: string | null;
  team_id: string | null;
  key: string;
  value: Record<string, unknown>;
}

// The generic setting form's keys (tenancy/settings.py's
// SETTING_KEY_REGISTRY, minus `product_knowledge_provider`) — kept in sync by
// hand, same rationale as the rest of this file. `product_knowledge_provider`
// is deliberately NOT here: its value has a multi-field shape the generic
// form cannot build, so it is only ever written by ProductKnowledgePanel.
export const SETTING_KEYS = [
  "memory_suppression_enabled",
  "findings_severity_threshold",
  "architecture_use_product_knowledge",
  "findings_show_nits",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const PRODUCT_KNOWLEDGE_PROVIDER_KEY = "product_knowledge_provider";

// --- Product knowledge provider ---

// `allowed_hosts` is null for a Viewer (bound hosts are Admin-only).
export interface ProductKnowledgeCredential {
  ref: string;
  allowed_hosts: string[] | null;
}

export type TestConnectionStatus =
  | "ok"
  | "blocked_by_policy"
  | "disabled"
  | "unreachable"
  | "no_contract"
  | "malformed"
  | "auth_failed"
  | "unsupported_version"
  | "deprecated_version"
  | "timeout";

export type DiscoveryReason =
  | "name_search_word"
  | "desc_search_word"
  | "has_query_arg"
  | "has_top_k_arg"
  | "read_only_hint"
  | "write_word"
  | "destructive_hint"
  | "not_read_only_hint";
export interface DiscoveredToolParam {
  name: string;
  type: string;
  required: boolean;
  description: string | null;
  selectable: boolean;
}
export interface DiscoveredTool {
  name: string;
  description: string | null;
  params: DiscoveredToolParam[];
  params_truncated: boolean;
  write_risk: boolean;
  score: number;
  reasons: DiscoveryReason[];
  selectable: boolean;
  query_arg: string | null;
  top_k_arg: string | null;
  definition_sha256: string;
}
export interface ToolSuggestion {
  search_tool: string;
  query_arg: string;
  top_k_arg: string | null;
  confidence: "high" | "medium";
}
// Provider text: capped and sanitised by the server, but still untrusted. Render as text only.
export interface ToolDiscovery {
  status: "ok" | "empty" | "failed";
  tools: DiscoveredTool[];
  total_tools: number;
  truncated: boolean;
  suggestion: ToolSuggestion | null;
}

export interface TestConnectionResult {
  status: TestConnectionStatus;
  message: string;
  negotiated_version?: string | null;
  provider_supported_versions?: string[] | null;
  tools_present?: string[] | null;
  latency_ms?: number | null;
  discovery?: ToolDiscovery | null;
  // sha256 of the mapped tool's live definition (mapped mode, after a successful call).
  mapped_tool_sha256?: string | null;
}

// --- Model routing ---

export type ModelRoutingSource = "org" | "platform" | "static_default" | "fallback_on_error";

export const MODEL_ROUTING_STAGES = ["intent_summary", "review_generation", "verification"] as const;
export type ModelRoutingStage = (typeof MODEL_ROUTING_STAGES)[number];

export interface ModelRoutingStageView {
  stage: string;
  model_name: string;
  source: ModelRoutingSource;
}

export interface ModelRoutingView {
  org_id: string | null;
  stages: ModelRoutingStageView[];
}

// --- Admin-stats dashboard ---

export interface QueueDepthStats {
  depth: number;
  window: string;
}

export interface LLMTokenUsageEntry {
  stage: string;
  model: string;
  token_type: string;
  tokens: number;
}

export interface LLMTokenUsageStats {
  entries: LLMTokenUsageEntry[];
  window: string;
}

export interface VerificationFunnelStats {
  judged: number;
  rejected: number;
  unmatched: number;
  window: string;
}

export interface FindingsBySeverityEntry {
  severity: string;
  source: string;
  count: number;
}

export interface FindingsStats {
  entries: FindingsBySeverityEntry[];
  window: string;
}

export interface AdminStatsView {
  queue_depth: QueueDepthStats;
  llm_token_usage: LLMTokenUsageStats;
  verification_funnel: VerificationFunnelStats;
  findings_by_severity: FindingsStats;
}

// --- Classifier provider ---

export const CLASSIFIER_PROVIDER_KEY = "classifier_provider";

export type ClassifierProbeStatus = "ok" | "unauthorized" | "unreachable" | "malformed" | "rate_limited";

export interface ClassifierProbeResult {
  status: ClassifierProbeStatus;
  message: string;
  latency_ms?: number | null;
  model?: string | null;
}

// --- Single sign-on ---

export interface SsoConfigView {
  configured: boolean;
  key_available: boolean;
  issuer: string;
  client_id: string;
  secret_set: boolean;
  scopes: string;
  allowed_email_domain: string | null;
  enabled: boolean;
  redirect_uri: string;
  updated_at: string | null;
}

export interface SsoConfigInput {
  issuer: string;
  client_id: string;
  client_secret?: string;
  clear_secret?: boolean;
  scopes: string;
  allowed_email_domain: string | null;
  enabled: boolean;
}

export interface SsoTestResult {
  ok: boolean;
  step: "discovery" | "jwks" | null;
  reason: "unreachable" | "blocked" | "malformed" | "issuer_mismatch" | "timeout" | null;
  message: string;
}
