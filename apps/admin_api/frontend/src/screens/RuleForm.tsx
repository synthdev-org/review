import type { JSX } from "react";
import { useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import * as api from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { FormField, RequiredLegend } from "../components/FormField";
import { InlineAlert } from "../components/InlineAlert";
import { RadioGroup } from "../components/RadioGroup";
import { ReadOnlyNotice } from "../components/ReadOnlyNotice";
import { ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";
import { useUnsavedChangesGuard } from "../hooks/useUnsavedChangesGuard";
import type { ArchitectureRule, ArchitectureRuleKind } from "../api/types";
import {
  MAX_GUIDANCE_LENGTH, MAX_PATTERN_LENGTH, findRule, normalizePattern, useRepos, validate, writeErrorMessage,
  type Field, type FormErrors, type FormValues,
} from "./ruleShared";

const prefixProps = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false } as const;

// /rules/new and /rules/:id/edit. Kind and repository are fixed once a rule exists.
export function RuleFormScreen(): JSX.Element {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const location = useLocation();
  const handed = (location.state as { rule?: ArchitectureRule } | null)?.rule;
  const { state, reload } = useAsyncData(() => (id ? findRule(id, handed) : Promise.resolve(null)), [id]);
  const crumbs = [{ label: "Architecture rules", to: "/rules" }];
  const title = id ? "Edit rule" : "Add rule";

  if (!isAdmin) {
    return (
      <div>
        <Breadcrumbs items={[...crumbs, { label: title }]} />
        <h1>{title}</h1>
        <ReadOnlyNotice>Only admins can add or edit rules.</ReadOnlyNotice>
      </div>
    );
  }
  if (state.status === "loading") return <LoadingState label="Loading rule…" />;
  if (state.status === "error") {
    return (
      <div>
        <Breadcrumbs items={[...crumbs, { label: title }]} />
        <ErrorState title="Couldn’t load this rule" message={state.message} onRetry={reload} />
      </div>
    );
  }
  return <RuleForm rule={state.data} title={title} />;
}

function RuleForm({ rule, title }: { rule: ArchitectureRule | null; title: string }): JSX.Element {
  const { handleSessionExpired } = useAuth();
  const navigate = useNavigate();
  const { repos, repoName, error: repoError, reload: reloadRepos } = useRepos();
  const initial: FormValues = {
    repoId: rule?.repo_id ?? "",
    kind: rule?.kind ?? "boundary",
    source: rule?.source_pattern ?? "",
    target: rule?.target_pattern ?? "",
    guidance: rule?.guidance_text ?? "",
  };
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<FormErrors>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const refs = {
    repo: useRef<HTMLSelectElement>(null),
    source: useRef<HTMLInputElement>(null),
    target: useRef<HTMLInputElement>(null),
    guidance: useRef<HTMLTextAreaElement>(null),
  };
  useUnsavedChangesGuard(!saved && JSON.stringify(values) !== JSON.stringify(initial));

  // Typing clears that field's error; leaving a field validates it.
  const set = (patch: Partial<FormValues>, field?: Field) => {
    setValues((v) => ({ ...v, ...patch }));
    if (field) setErrors((e) => ({ ...e, [field]: undefined }));
  };
  const blur = (field: Field) => { setErrors((e) => ({ ...e, [field]: validate(values, rule !== null)[field] })); };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = validate(values, rule !== null);
    setErrors(found);
    const first = (["repo", "source", "target", "guidance"] as const).find((f) => found[f]);
    if (first) {
      refs[first].current?.focus();
      return;
    }
    setBusy(true);
    setApiError(null);
    const body =
      values.kind === "boundary"
        ? { source_pattern: values.source, target_pattern: values.target }
        : { guidance_text: values.guidance };
    try {
      const result = rule
        ? await api.editArchitectureRule(rule.id, body)
        : await api.createArchitectureRule(values.repoId, { kind: values.kind, ...body });
      setSaved(true);
      void navigate(`/rules/${encodeURIComponent(result.id)}`, {
        state: { rule: result, notice: rule ? "Rule updated." : "Rule created." },
      });
    } catch (error) {
      const message = writeErrorMessage(error, handleSessionExpired);
      if (message) setApiError(message);
      setBusy(false);
    }
  }

  const cancelTo = rule ? `/rules/${encodeURIComponent(rule.id)}` : "/rules";
  const preview =
    values.kind === "boundary"
      ? `Files under "${normalizePattern(values.source) || "…"}" must not import from "${normalizePattern(values.target) || "…"}".`
      : values.guidance.trim() || "Your guidance appears here.";

  return (
    <div>
      <Breadcrumbs items={[{ label: "Architecture rules", to: "/rules" }, { label: title }]} />
      <h1>{title}</h1>
      {repoError && (
        <InlineAlert kind="error" onRetry={reloadRepos}>Could not load repositories: {repoError}</InlineAlert>
      )}
      {apiError && <InlineAlert kind="error" onDismiss={() => { setApiError(null); }}>{apiError}</InlineAlert>}
      <RequiredLegend />
      <form className="ds-card flex max-w-2xl flex-col gap-4 p-4" onSubmit={(e) => void submit(e)} noValidate aria-label={title}>
        {rule ? (
          <p className="my-0">
            <strong>Repository:</strong> {repoName(rule.repo_id)}. Kind: {rule.kind}. These cannot change once a rule exists.
          </p>
        ) : (
          <>
            <FormField label="Repository" required error={errors.repo}>
              {(p) => (
                <select {...p} ref={refs.repo} className="ds-select" value={values.repoId}
                  onChange={(e) => { set({ repoId: e.target.value }, "repo"); }} onBlur={() => { blur("repo"); }}>
                  <option value="">Select a repository</option>
                  {repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              )}
            </FormField>
            <RadioGroup
              legend="Kind"
              name="rule-kind"
              value={values.kind}
              onChange={(kind) => { set({ kind: kind as ArchitectureRuleKind }); setErrors({}); }}
              options={[
                { value: "boundary", label: "Boundary", description: "Files under the source path must not import from the target path." },
                { value: "guidance", label: "Guidance", description: "A free-text instruction the reviewer applies." },
              ]}
            />
          </>
        )}
        {values.kind === "boundary" ? (
          <>
            <FormField label="Source prefix" required error={errors.source}
              hint={`A path from the repository root, for example apps/web. Up to ${String(MAX_PATTERN_LENGTH)} characters.`}>
              {(p) => (
                <input {...p} {...prefixProps} ref={refs.source} className="ds-input" value={values.source}
                  onChange={(e) => { set({ source: e.target.value }, "source"); }} onBlur={() => { blur("source"); }} />
              )}
            </FormField>
            <FormField label="Target prefix" required error={errors.target}
              hint="The path the source files must not import from, for example apps/db.">
              {(p) => (
                <input {...p} {...prefixProps} ref={refs.target} className="ds-input" value={values.target}
                  onChange={(e) => { set({ target: e.target.value }, "target"); }} onBlur={() => { blur("target"); }} />
              )}
            </FormField>
          </>
        ) : (
          <FormField label="Guidance text" required error={errors.guidance}
            hint={`What the reviewer should watch for. ${String(values.guidance.length)} of ${String(MAX_GUIDANCE_LENGTH)} characters used.`}>
            {(p) => (
              <textarea {...p} ref={refs.guidance} className="ds-input" rows={6} value={values.guidance}
                onChange={(e) => { set({ guidance: e.target.value }, "guidance"); }} onBlur={() => { blur("guidance"); }} />
            )}
          </FormField>
        )}
        <div>
          <h2 className="mt-0 text-base">Preview</h2>
          <p className="ds-callout my-0 whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="rule-preview">{preview}</p>
        </div>
        <div className="flex gap-2">
          <button className="ds-button" type="submit" aria-disabled={busy}>
            {busy ? "Saving…" : rule ? "Save changes" : "Create rule"}
          </button>
          <Link className="ds-button" data-intent="secondary" to={cancelTo}>Cancel</Link>
        </div>
      </form>
    </div>
  );
}
