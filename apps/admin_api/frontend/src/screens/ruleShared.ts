// Shared by the architecture-rule list, detail and form screens.
import { useCallback } from "react";

import * as api from "../api/endpoints";
import { ApiError, isSessionExpiredError } from "../api/client";
import { useAsyncData } from "../hooks/useAsyncData";
import type { ArchitectureRule, ArchitectureRuleKind, MemoryStatus } from "../api/types";

// Mirror memory/architecture_rule.py; the API stays the authority.
export const MAX_PATTERN_LENGTH = 512;
export const MAX_GUIDANCE_LENGTH = 2000;
export const PAGE_SIZE = 200;

export const STATUS_LABEL: Record<MemoryStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
export const KIND_LABEL: Record<ArchitectureRuleKind, string> = { boundary: "Boundary", guidance: "Guidance" };
export const SOURCE_LABEL: Record<ArchitectureRule["source"], string> = { authored: "Authored", inferred: "Inferred" };
export const statusIntent = (status: MemoryStatus) =>
  status === "approved" ? "success" : status === "pending" ? "warning" : "danger";

// What each status means and which action moves a rule on, shown under the status tabs.
export const STATUS_HELP: Record<MemoryStatus | "all", string> = {
  pending: "Proposed by the review and not applied yet. Approve a rule to start applying it. Reject it to stop it being proposed again.",
  approved: "Applied to every review. Disable a rule to stop applying it.",
  rejected: "Not applied. Enable a rule to apply it again.",
  all: "Every rule, whatever its status.",
};

export const ruleText = (rule: ArchitectureRule): string =>
  rule.kind === "boundary" ? `${rule.source_pattern ?? ""} must not import ${rule.target_pattern ?? ""}` : (rule.guidance_text ?? "");

// Plain-text description of a rule, used in accessible names so they never show UUIDs.
export function ruleSummary(rule: ArchitectureRule): string {
  const text = ruleText(rule);
  return rule.kind === "boundary" || text.length <= 60 ? text : `${text.slice(0, 60)}…`;
}

// Mirrors the server's normalisation (memory/architecture_rule.py normalize_pattern).
export const normalizePattern = (v: string) => v.trim().replace(/^(\.\/)+/, "").replace(/\/{2,}/g, "/").replace(/\/$/, "");

export type Field = "repo" | "source" | "target" | "guidance";
export type FormErrors = Partial<Record<Field, string>>;
export interface FormValues {
  repoId: string;
  kind: ArchitectureRuleKind;
  source: string;
  target: string;
  guidance: string;
}

export function validate(values: FormValues, editing: boolean): FormErrors {
  const errors: FormErrors = {};
  if (!editing && !values.repoId) errors.repo = "Choose a repository.";
  if (values.kind === "boundary") {
    for (const [field, label, value] of [
      ["source", "Source prefix", values.source],
      ["target", "Target prefix", values.target],
    ] as const) {
      if (value.trim() === "") errors[field] = `${label} is required.`;
      else if (value.length > MAX_PATTERN_LENGTH)
        errors[field] = `${label} must be at most ${String(MAX_PATTERN_LENGTH)} characters.`;
    }
    if (!errors.source && !errors.target && normalizePattern(values.source) === normalizePattern(values.target))
      errors.target = "Target prefix must differ from the source prefix.";
  } else if (values.guidance.trim() === "") {
    errors.guidance = "Guidance text is required.";
  } else if (values.guidance.length > MAX_GUIDANCE_LENGTH) {
    errors.guidance = `Guidance text must be at most ${String(MAX_GUIDANCE_LENGTH)} characters.`;
  }
  return errors;
}

// Scope picker and repo names reuse the config tree.
export function useRepos() {
  const fetcher = useCallback(async () => {
    const tree = await api.getConfig();
    return tree.orgs.flatMap((org) => org.repos.map((r) => ({ id: r.id, name: `${org.name} / ${r.name}` })));
  }, []);
  const { state, reload } = useAsyncData(fetcher, []);
  const repos = state.status === "success" ? state.data : [];
  const repoName = (id: string | null) => (id === null ? "Whole organization" : (repos.find((r) => r.id === id)?.name ?? id));
  return { repos, repoName, error: state.status === "error" ? state.message : null, reload };
}

// shortcut: the API has no get-by-id, so a deep link scans pages; add GET /architecture-rules/{id}.
export async function findRule(id: string, preloaded?: ArchitectureRule | null): Promise<ArchitectureRule> {
  if (preloaded?.id === id) return preloaded;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await api.listArchitectureRules({ limit: PAGE_SIZE, offset });
    const hit = page.rules.find((r) => r.id === id);
    if (hit) return hit;
    if (offset + PAGE_SIZE >= page.total) throw new ApiError(404, "That rule no longer exists.");
  }
}

// One message for a failed write; null means the session expired and the caller must hand over to login.
export function writeErrorMessage(error: unknown, onExpired: () => void): string | null {
  if (isSessionExpiredError(error)) {
    onExpired();
    return null;
  }
  return error instanceof ApiError ? error.detail : "The action failed. Try again.";
}
