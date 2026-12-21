import type { JSX } from "react";
import { useEffect, useRef, useState } from "react";

import * as api from "../api/endpoints";
import { isSessionExpiredError } from "../api/client";
import { describeError } from "../api/errorText";
import { useAuth } from "../auth/AuthContext";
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

function sourceLabel(node: ScopeSettings, key: string): { text: string; intent: "success" | "neutral" } {
  if (node.settings[key]) return { text: "Set here", intent: "success" };
  const effective = node.effective?.[key];
  if (effective) return { text: `Inherited from ${effective.source}`, intent: "neutral" };
  return { text: "Not set, default applies", intent: "neutral" };
}

interface RowProps {
  def: Def;
  node: ScopeSettings;
  canEdit: boolean;
  onSaved: (scope: string, key: string) => void;
  /** Set by the list when this row was just reset; it survives the row remounting on reload. */
  wasReset: boolean;
  /** Same for a save: a successful save changes the stored value, which remounts the row. */
  wasSaved: boolean;
  onReset: (key: string) => void;
  onSaveDone: (key: string) => void;
}

// One small form per setting: the label, the control, what it does, where its value comes
// from, and its own Save. Nothing is saved on change (a stray click must not reconfigure
// reviews), and a failed save keeps what was typed.
function SettingRow({ def, node, canEdit, onSaved, wasReset, wasSaved, onReset, onSaveDone }: RowProps): JSX.Element {
  const { handleSessionExpired } = useAuth();
  const saved = readValue(def, node.settings[def.key] ?? node.effective?.[def.key]?.value);
  const shown: Draft = saved ?? (def.kind === "toggle" ? def.fallback : null);
  const [draft, setDraft] = useState<Draft>(shown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // The remount after a save or reset drops the pressed button; keep the keyboard user in the row.
  useEffect(() => {
    if (wasSaved || wasReset) formRef.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const id = `setting-${node.scope}-${def.key}`;
  const source = sourceLabel(node, def.key);
  const dirty = draft !== shown;
  const setHere = Boolean(node.settings[def.key]);

  async function handleSubmit(event: React.SyntheticEvent): Promise<void> {
    event.preventDefault();
    // An untouched inherited value can still be pinned here; only a no-op on a value set here is refused.
    if (draft === null) {
      setError("Choose a value first, then save.");
      return;
    }
    if (!dirty && setHere) {
      setError("No changes to save.");
      return;
    }
    setSaving(true);
    setError(null);
    setDone(false);
    try {
      await api.setConfig(node.scope, def.key, def.kind === "toggle" ? { enabled: draft } : { threshold: draft });
      setDone(true);
      onSaveDone(def.key);
      onSaved(node.scope, def.key);
    } catch (submitError) {
      if (isSessionExpiredError(submitError)) {
        handleSessionExpired();
        return;
      }
      setError(describeError(submitError, "Could not save this setting. Try again."));
    } finally {
      setSaving(false);
    }
  }

  // Reversible by saving again, so no confirmation. The tree reloads and the badge follows.
  async function handleReset(): Promise<void> {
    setSaving(true);
    setError(null);
    setDone(false);
    try {
      await api.deleteConfig(node.scope, def.key);
      onReset(def.key);
      onSaved(node.scope, def.key);
    } catch (resetError) {
      if (isSessionExpiredError(resetError)) {
        handleSessionExpired();
        return;
      }
      setError(describeError(resetError, "Could not reset this setting. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const effective = node.effective?.[def.key];
  // Shown once the reloaded tree no longer has the key at this scope.
  const resetText =
    wasReset && !setHere ? (effective ? `Reset. Now inherited from ${effective.source}` : "Reset. The default applies.") : "";

  return (
    <form
      ref={formRef}
      className="flex max-w-3xl flex-col gap-3 py-4 not-last:border-b not-last:border-border"
      aria-labelledby={`${id}-label`}
      onSubmit={(event) => void handleSubmit(event)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={`${id}-label`}>{def.label}</h3>
        <span className="ds-badge" data-intent={source.intent}>
          {source.text}
        </span>
      </div>
      <p id={`${id}-help`} className="text-muted">
        {def.help}
      </p>

      {def.kind === "toggle" ? (
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            name={def.key}
            checked={draft === true}
            disabled={!canEdit || saving}
            aria-describedby={`${id}-help`}
            onChange={(event) => {
              setDraft(event.target.checked);
              setDone(false);
              setError(null);
            }}
          />
          <span>{draft === true ? "On" : "Off"}</span>
        </label>
      ) : (
        <fieldset className="flex flex-wrap gap-x-6 gap-y-1" aria-describedby={`${id}-help`} disabled={!canEdit || saving}>
          <legend className="sr-only">{def.label}</legend>
          {SEVERITIES.map((option) => (
            <label key={option} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name={`${id}-choice`}
                value={option}
                checked={draft === option}
                onChange={() => {
                  setDraft(option);
                  setDone(false);
                  setError(null);
                }}
              />
              {titleCase(option)}
            </label>
          ))}
        </fieldset>
      )}

      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <button className="ds-button" data-intent="primary" type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          {setHere && (
            <button className="ds-button" data-intent="secondary" type="button" disabled={saving} onClick={() => void handleReset()}>
              Reset to inherited
            </button>
          )}
          <span role="status" className="text-muted">
            {(done || (wasSaved && !dirty)) ? "Saved." : resetText}
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="font-semibold text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

// Every setting at one scope as its own row (US-A13). Replaces the old pick-a-setting
// dropdown plus separate "current settings" list: what is set, where it comes from and how to
// change it now live in one place.
export function SettingsList({
  node,
  onSaved,
}: {
  node: ScopeSettings;
  onSaved: (scope: string, key: string) => void;
}): JSX.Element {
  const { isAdmin } = useAuth();
  const defs = DEFS.filter((def) => def.appliesTo(node.scope));
  const [resetKeys, setResetKeys] = useState<readonly string[]>([]);
  const [savedKeys, setSavedKeys] = useState<readonly string[]>([]);
  return (
    <div>
      {!isAdmin && <p className="mb-2 text-muted">Viewers can see configuration but not change it.</p>}
      {defs.map((def) => (
        // Remount when the stored value changes so the draft resets to what was saved.
        <SettingRow
          key={`${def.key}:${JSON.stringify(node.settings[def.key] ?? node.effective?.[def.key]?.value ?? null)}`}
          def={def}
          node={node}
          canEdit={isAdmin}
          onSaved={onSaved}
          wasReset={resetKeys.includes(def.key)}
          wasSaved={savedKeys.includes(def.key)}
          onSaveDone={(key) => { setSavedKeys((keys) => [...keys, key]); }}
          onReset={(key) => { setResetKeys((keys) => [...keys, key]); }}
        />
      ))}
    </div>
  );
}
