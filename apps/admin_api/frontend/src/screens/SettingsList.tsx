import type { JSX } from "react";
import { useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { InlineAlert } from "../components/InlineAlert";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { StatusBadge } from "../components/StatusBadge";
import { useUnsavedChangesGuard } from "../hooks/useUnsavedChangesGuard";
import { CLASSIFIER_PROVIDER_KEY, PRODUCT_KNOWLEDGE_PROVIDER_KEY } from "../api/types";
import type { ScopeSettings, SettingKey } from "../api/types";
import { ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP } from "./productKnowledgeCopy";

const SEVERITIES = ["low", "medium", "high", "critical"] as const;
type Severity = (typeof SEVERITIES)[number];

interface ToggleDef {
  kind: "toggle";
  key: SettingKey;
  label: string;
  help: string;
  /** What applies when nothing is configured anywhere (tenancy defaults, see the specs). */
  fallback: boolean;
  appliesTo: (scope: string) => boolean;
}

interface ChoiceDef {
  kind: "choice";
  key: SettingKey;
  label: string;
  help: string;
  appliesTo: (scope: string) => boolean;
}

type Def = ToggleDef | ChoiceDef;

const ANY_SCOPE = (): boolean => true;

// The closed set of keys the API accepts here (tenancy.settings.SETTING_KEY_REGISTRY). Each
// is one row, so what is configurable is visible without opening anything.
const DEFS: readonly Def[] = [
  {
    kind: "toggle",
    key: "memory_suppression_enabled",
    label: "Memory suppression",
    help: "Hide findings that match something a person already dismissed in an earlier review. Only approved memories are used.",
    fallback: true,
    appliesTo: ANY_SCOPE,
  },
  {
    kind: "choice",
    key: "findings_severity_threshold",
    label: "Severity threshold",
    help: "Findings below this severity are not surfaced.",
    appliesTo: ANY_SCOPE,
  },
  {
    kind: "toggle",
    key: "findings_show_nits",
    label: "Show nit findings",
    help: "List nit-level findings, collapsed, in reviews. When off, nits are not posted at all. Platform and organization level only.",
    fallback: false,
    appliesTo: (scope) => scope === "platform" || scope.startsWith("org:"),
  },
  {
    kind: "toggle",
    key: "architecture_use_product_knowledge",
    label: "Product knowledge in architecture review",
    help: ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP,
    fallback: false,
    // Team scope is unsupported for this setting (the API answers 422).
    appliesTo: (scope) => !scope.startsWith("team:"),
  },
];

function isSeverity(value: unknown): value is Severity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
}

function titleCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Draft = boolean | Severity | null;

function readValue(def: Def, value: Record<string, unknown> | undefined): Draft {
  if (!value) return null;
  if (def.kind === "toggle") return typeof value.enabled === "boolean" ? value.enabled : null;
  return isSeverity(value.threshold) ? value.threshold : null;
}

/** Human name of a setting key, for messages. Keys outside the list (provider panels) get their own names. */
export function settingLabel(key: string): string {
  if (key === PRODUCT_KNOWLEDGE_PROVIDER_KEY) return "Product knowledge provider";
  if (key === CLASSIFIER_PROVIDER_KEY) return "Classifier provider";
  return DEFS.find((def) => def.key === key)?.label ?? key;
}

const valueText = (draft: Draft): string => (draft === true ? "On" : draft === false ? "Off" : draft ? titleCase(draft) : "Not set");

function sourceLabel(
  node: ScopeSettings,
  key: string,
  scopeNames: Record<string, string>
): { text: string; intent: "success" | "neutral" } {
  if (node.settings[key]) return { text: "Set here", intent: "success" };
  const effective = node.effective?.[key];
  if (effective) return { text: `Inherited from ${scopeNames[effective.source] ?? effective.source}`, intent: "neutral" };
  return { text: "Not set, default applies", intent: "neutral" };
}

const INHERITANCE_NOTE: Record<string, string> = {
  platform: "Every organization, repository and team inherits these values unless it sets its own.",
  org: "Inherited from the platform. Repositories and teams in this organization inherit from here unless they set their own.",
  repo: "Inherited from the organization, which inherits from the platform. A value set here overrides them for this repository only.",
  team: "Inherited from the organization, which inherits from the platform. A value set here overrides them for this team only.",
};

const initialDrafts = (defs: readonly Def[], node: ScopeSettings): Record<string, Draft> =>
  Object.fromEntries(defs.map((def) => [def.key, shownValue(def, node)]));

function shownValue(def: Def, node: ScopeSettings): Draft {
  const saved = readValue(def, node.settings[def.key] ?? node.effective?.[def.key]?.value);
  return saved ?? (def.kind === "toggle" ? def.fallback : null);
}

// Every setting at one scope in one form (US-A13): what is set, where it comes from and how to
// change it live together, with one Save for all changed rows. Nothing is saved on change (a
// stray click must not reconfigure reviews), and a failed save keeps what was typed.
export function SettingsList({
  node,
  onSaved,
  scopeNames = {},
}: {
  node: ScopeSettings;
  onSaved: (scope: string, key: string) => void;
  scopeNames?: Record<string, string>;
}): JSX.Element {
  const { isAdmin, handleSessionExpired } = useAuth();
  const defs = DEFS.filter((def) => def.appliesTo(node.scope));
  const [drafts, setDrafts] = useState(() => initialDrafts(defs, node));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [resetting, setResetting] = useState<Def | null>(null);
  const shownRef = useRef(drafts);

  // A reload changes what is stored: adopt it for rows that changed, keep other rows' unsaved edits.
  useEffect(() => {
    const next = initialDrafts(defs, node);
    setDrafts((current) => {
      const merged = { ...current };
      for (const def of defs) if (next[def.key] !== shownRef.current[def.key]) merged[def.key] = next[def.key];
      return merged;
    });
    shownRef.current = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(node.settings), JSON.stringify(node.effective)]);

  const isDirty = (def: Def): boolean => drafts[def.key] !== shownRef.current[def.key] && drafts[def.key] !== null;
  const dirtyDefs = defs.filter(isDirty);
  useUnsavedChangesGuard(dirtyDefs.length > 0);

  function edit(def: Def, value: Draft): void {
    setDrafts((current) => ({ ...current, [def.key]: value }));
    setErrors(({ [def.key]: _gone, ...rest }) => rest);
    setStatus("");
  }

  async function handleSubmit(event: React.SyntheticEvent): Promise<void> {
    event.preventDefault();
    if (saving || dirtyDefs.length === 0) return;
    setSaving(true);
    setErrors({});
    setStatus("");
    const saved: Def[] = [];
    try {
      for (const def of dirtyDefs) {
        const draft = drafts[def.key];
        try {
          await api.setConfig(node.scope, def.key, def.kind === "toggle" ? { enabled: draft } : { threshold: draft });
          saved.push(def);
        } catch (submitError) {
          if (isSessionExpiredError(submitError)) {
            handleSessionExpired();
            return;
          }
          setErrors((current) => ({ ...current, [def.key]: describeError(submitError, "Could not save this setting. Try again.") }));
        }
      }
    } finally {
      setSaving(false);
      if (saved.length > 0) {
        setStatus(`Saved ${saved.map((def) => def.label).join(", ")}.`);
        for (const def of saved) onSaved(node.scope, def.key);
      }
    }
  }

  async function handleReset(def: Def): Promise<void> {
    setSaving(true);
    try {
      await api.deleteConfig(node.scope, def.key);
      setResetting(null);
      setStatus(`Reset ${def.label}. It is now inherited.`);
      onSaved(node.scope, def.key);
    } catch (resetError) {
      setResetting(null);
      if (isSessionExpiredError(resetError)) {
        handleSessionExpired();
        return;
      }
      setErrors((current) => ({ ...current, [def.key]: describeError(resetError, "Could not reset this setting. Try again.") }));
    } finally {
      setSaving(false);
    }
  }

  const kind = node.scope.split(":")[0] ?? "platform";
  const resetNote = (def: Def): string => {
    const effective = node.effective?.[def.key];
    return effective
      ? `${scopeNames[effective.source] ?? effective.source} gives ${valueText(readValue(def, effective.value))}`
      : "the default applies";
  };

  return (
    <div>
      {!isAdmin && <ReadOnlyNotice />}
      <p className="text-muted">{INHERITANCE_NOTE[kind]}</p>
      <form className="max-w-3xl" aria-label="Settings" onSubmit={(event) => void handleSubmit(event)}>
        {defs.map((def) => {
          const id = `setting-${node.scope}-${def.key}`;
          const source = sourceLabel(node, def.key, scopeNames);
          const draft = drafts[def.key] ?? null;
          const setHere = Boolean(node.settings[def.key]);
          return (
            <section key={def.key} aria-labelledby={`${id}-label`} className="flex flex-col gap-3 py-4 not-last:border-b not-last:border-border">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 id={`${id}-label`}>{def.label}</h3>
                <span className="flex flex-wrap items-center gap-2">
                  {isDirty(def) && <StatusBadge intent="warning">Unsaved change</StatusBadge>}
                  <StatusBadge intent={source.intent}>{source.text}</StatusBadge>
                </span>
              </div>
              <p id={`${id}-help`} className="text-muted">{def.help}</p>
              {def.kind === "toggle" ? (
                <label className="flex min-h-11 items-center gap-3">
                  <input
                    type="checkbox"
                    role="switch"
                    name={def.key}
                    checked={draft === true}
                    disabled={!isAdmin || saving}
                    aria-describedby={`${id}-help`}
                    onChange={(event) => { edit(def, event.target.checked); }}
                  />
                  <span>{draft === true ? "On" : "Off"}</span>
                </label>
              ) : (
                <fieldset className="flex flex-wrap gap-x-6 gap-y-1" aria-describedby={`${id}-help`} disabled={!isAdmin || saving}>
                  <legend className="sr-only">{def.label}</legend>
                  {SEVERITIES.map((option) => (
                    <label key={option} className="flex min-h-11 items-center gap-2">
                      <input type="radio" name={`${id}-choice`} value={option} checked={draft === option} onChange={() => { edit(def, option); }} />
                      {titleCase(option)}
                    </label>
                  ))}
                </fieldset>
              )}
              {isAdmin && setHere && (
                <div>
                  <button className="ds-button" data-intent="secondary" type="button" disabled={saving} onClick={() => { setResetting(def); }}>
                    Reset to inherited
                  </button>
                </div>
              )}
              {errors[def.key] && <InlineAlert kind="error">{errors[def.key]}</InlineAlert>}
            </section>
          );
        })}
        {isAdmin && (
          <div className="bg-surface sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-border py-3">
            <button className="ds-button" data-intent="primary" type="submit" aria-disabled={saving || dirtyDefs.length === 0}>
              {saving ? "Saving…" : "Save changes"}
            </button>
            <span className="text-muted">
              {dirtyDefs.length === 0 ? "No unsaved changes." : `${String(dirtyDefs.length)} unsaved ${dirtyDefs.length === 1 ? "change" : "changes"}.`}
            </span>
            <span role="status" className="text-muted">{status}</span>
          </div>
        )}
      </form>
      {resetting && (
        <ConfirmDialog
          title={`Reset ${resetting.label}?`}
          body={
            <p>
              This removes the value set here ({valueText(readValue(resetting, node.settings[resetting.key]))}). Afterwards {resetNote(resetting)}.
            </p>
          }
          confirmLabel="Reset to inherited"
          busy={saving}
          onConfirm={() => void handleReset(resetting)}
          onCancel={() => { setResetting(null); }}
        />
      )}
    </div>
  );
}
