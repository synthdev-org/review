# Architecture Review Stage PRD

Status: Draft · Owner: Andy Beak (sole engineer/author, per every ADR's RACI) · Last updated: 2026-12-18

Adds an **architecture review** stage to the review pipeline. It reports
structural problems that a PR *introduces or worsens*: dependency-direction
violations, coupling, code that is hard to test or replace, departures from how
the repo does things elsewhere, and a fixed set of questions aimed at the
problems design patterns exist to fix. It judges the change against the whole
codebase (the RAG index and the code's own import structure), not just the
diff. It is steered by rules that users write directly in an Admin screen, and
by rules the platform infers from the code and proposes for a human to approve.
It supports **Python, TypeScript (and TSX), PHP, Go and Rust** from the first
release. Built against [`docs/rules/architecture.md`](../rules/architecture.md)
(verification tag `WKPYNQ`) and [`docs/rules/testing.md`](../rules/testing.md)
(verification tag `RQPTVE`); requirements are stated as user stories with
`Given/When/Then` acceptance criteria per `testing.md`'s mandatory rule.

**Implements** [ADR-0017](../adr/0017-architecture-rules-as-a-memory-sibling-table.md)
(rules live in their own Memory-context table), and corrects two of its
statements: see "Corrections to ADR-0017" below.

**Extends, not replaces, shipped modules.** One new macro step is added to the
existing `StepRegistry` (`spec-pipeline-step-framework.md`, zero framework
changes), modelled on `spec_review`
([`spec-smell-and-spec-review.md`](spec-smell-and-spec-review.md)). The
indexing pipeline gains Rust support and writes one more kind of row. The
worker gains one job type. The Admin API and Admin UI each gain one screen's
worth of surface. `findings/models.py` gains one `category` value and one
`source` value. `verification` is reused unchanged in mechanism. The smell
baseline stays and runs alongside.

## Corrections to ADR-0017

Reading `indexing/graph.py`, `indexing/chunk.py` and `adapter/storage/models.py`
while writing this spec showed that the existing code cannot do what ADR-0017
assumes:

- **The stored graph cannot answer package questions.** An `IndexGraphEdge`
  stores only `target_symbol_name`, the *imported symbol's name* (for example
  `Foo`), chosen heuristically with no module resolution. It does not store the
  module or package the import came from. `is_import` exists on the in-memory
  `GraphEdge` but is not a stored column. A rule such as "`review` must not
  import `adapter`" cannot be checked against it, and neither can rule
  inference.
- **Rust is not indexed.** `ChunkLanguage` is `typescript | tsx | php | go |
  python`, and there is no `tree-sitter-rust` dependency.

**Decisions (this spec):**

1. The deterministic boundary check at review time does not read the stored
   graph. It runs a new pure function, `extract_module_imports`, over the
   post-change content of each changed file and keeps only imports on lines the
   PR added.
2. Indexing gains a new table, `index_module_import`, written in the same
   atomic per-file upsert as chunks and graph nodes. It holds each file's
   imports (module specifier, resolved in-repo path where there is one, line).
   Rule **inference** reads it. This is what lets inference ship in the first
   release.
3. Rust is added to the indexer (dependency, `ChunkLanguage`, chunking and graph
   definitions), so a Rust repo gets repo-wide context for the question pass and
   not only import checks.

ADR-0017 is amended to match (decisions 2 and 4, and its consequences).

## Problem & Goal

**End user: the PR author, and the reviewer who has to merge the PR.** Today a
review sees the diff plus a bounded bundle of related code. The smell baseline
catches problems visible inside the diff. Nothing checks the change against
the *repo's own structure*: a new import that crosses a layer the team has
decided to keep clean, a new second way of doing something the repo already
does one way, a function that now cannot run in a test without a network call.
These are the problems that cost the most to fix after merge, and they are the
ones no linter and no diff-only read catches.

**Secondary end user: the repo owner and the platform operator.** The owner
needs a direct way to say "this is how our code is structured" and have reviews
enforce it, and a way to adopt the structure the platform can already see in
their code without writing every rule by hand. The operator needs the cost
bounded (at most one extra LLM call per review, plus a bounded background
inference job) and a kill switch.

**Goal (capability-based; no fabricated precision number):**
(a) a new import that violates an approved boundary rule is posted as a finding
that quotes the rule, in any of the five languages, with no LLM call needed to
detect it;
(b) every other architecture finding cites concrete evidence from the repo, or
it is dropped;
(c) a pre-existing violation the PR did not touch is never reported;
(d) the platform proposes boundary rules from the code's own import structure,
and a proposed rule has no effect until an Admin approves it;
(e) an Admin can create, review and manage every rule in the Admin UI;
(f) with no rules and no useful repo context, the stage degrades quietly and
the review is otherwise unchanged.

## Scope

### In scope

- **New macro step `architecture_review` (decided)**, placed after
  `spec_review` and before `verification`. It has two parts inside one step:
  1. a **deterministic boundary check** against approved `boundary` rules, and
  2. one **LLM question pass** that answers a fixed question set using the
     repo context, approved `guidance` rules, and the diff.
  The step appends findings to the incoming list and forwards everything else,
  including `spec_review`'s forwarded `spec` field, unchanged. It reuses
  `review_generation`'s `context_bundle` (callers of changed symbols, similar
  code) as its repo-wide evidence for the question pass; no new graph or
  similarity query is added for it.
- **Introduced or worsened only (decided).** A finding is reported only if the
  PR adds or enlarges the problem. Concretely:
  - boundary: only imports on lines the PR added;
  - question pass: the model is told to report only what the diff introduces
    or worsens, and each finding must point at a changed line or a changed
    symbol. A problem that exists in the repo but in code the PR did not touch
    is out of scope.
- **Rules (decided, per ADR-0017).** Approved rows of `architecture_rule` for
  the job's repo are read. `boundary` rules are checked deterministically.
  `guidance` rules are given to the LLM as steering context. `pending` and
  `rejected` rows are never read.
- **Five languages from the first release (decided).** Python, TypeScript (with
  TSX), PHP, Go and Rust, for the boundary check, for import persistence and for
  inference. `extract_module_imports` is one pure function with one small,
  table-driven handler per language, built on the tree-sitter parsers
  `indexing` already loads. A file in any other language is skipped and counted.
- **Import records (decided).** Every import extracted yields: the raw module
  specifier as written, the **resolved in-repo path** when it can be resolved
  (else `None`), and the line number. Resolution per language (final rules fixed
  at implementation, each pending validation on real repos):
  - Python: dotted path to directory/file path, confirmed against the repo
    tree; relative imports resolved from the importing file.
  - TypeScript/TSX: relative specifiers by path arithmetic; bare specifiers stay
    raw (`tsconfig` `paths` aliases are a later extension).
  - Go: import path with the `go.mod` module prefix stripped.
  - PHP: namespace to path via the `composer.json` PSR-4 map.
  - Rust: `crate::`, `self::`, `super::` by path arithmetic from the importing
    module; workspace-crate names stay raw.
- **Boundary rule match (decided).** A `boundary` rule has a `source` pattern
  and a `target` pattern. `source` is a **file path prefix** (for example
  `review/`), the same in every language. `target` matches an import in either
  of two ways: as a prefix of the import's **resolved in-repo path** (for
  example `adapter/`), or, for an external dependency or an unresolved import,
  as a prefix of the **raw specifier** (for example `httpx`, `sqlalchemy`,
  `@aws-sdk`). That second form is what lets a rule say "domain packages never
  import `httpx`", which `architecture.md` already states in words. Prefix
  matching only in the first release (**assumption pending validation**: globs
  later).
- **The question set (decided).** Fixed in code, not customer-editable, written
  as symptom questions, each answerable only with repo-wide evidence so it does
  not duplicate the 12 diff-local smells. The set (final wording fixed at
  implementation):
  1. **Reuse.** Does the diff add a second implementation of something the
     related code shows the repo already has?
  2. **Convention.** Does comparable code in the repo do this differently
     (error handling, configuration, construction, naming of seams)?
  3. **Hidden dependency.** Does new logic create or reach for a collaborator
     (client, clock, env var, global) where comparable code receives it as an
     argument?
  4. **Concrete coupling.** Does new code depend on a concrete type where
     comparable callers depend on a narrow interface?
  5. **Change ripple.** Does a changed signature or behaviour have many
     callers, per the blast-radius callers in the context, so the change
     spreads?
  6. **Growing variation.** Does the diff add another branch over a dimension
     that the related code already branches on in several other places?
  7. **Testability.** Does the changed code now need real IO, time or network
     to run, because of an inline call?
- **Evidence rule (decided).** Every question-pass finding must cite at least
  one of: a context item id (`context_ref_ids`), an approved rule id, or a line
  quoted from the diff. A finding with none is dropped and counted. The
  message states the *cost found* (for example "four other call sites already
  receive the clock as an argument"). A pattern name may appear only as a
  suggested fix, never as the finding itself.
- **Finding shape (decided).** `Finding.category` gains `"architecture"`.
  `Finding.source` gains `"architecture_rule"` for deterministic boundary
  findings; question-pass findings are `source="llm"`. A boundary finding
  carries the rule id and quotes the rule text. A finding that rests on an
  inferred rule says so in its message.
- **Severity cap (decided).** Boundary findings are `medium`. Question-pass
  findings are `medium` at most, `low` by default (**assumption pending
  validation**). Nothing is `high` or above, so an architecture finding never
  outranks a real defect in `findings/merge.py`'s ordering.
- **Verification (decided).** Question-pass findings are `source="llm"`, so the
  existing `verification` rubric judges them. Boundary findings come from a
  deterministic check against a human-approved rule and bypass the rubric the
  way static-analysis findings do (**assumption pending validation**: confirm
  `verification` only judges `source="llm"` at implementation; if it judges
  all sources, exempt `architecture_rule`).
- **Learnings (decided).** A dismissed architecture finding already suppresses
  similar candidates through ADR-0009's repo-scoped similarity check. No change
  to that mechanism; US-A8 pins it with a test.
- **Overlap with smells (decided).** The stage runs alongside the smell
  baseline. If an architecture finding and a smell finding land on the same file
  and the same line, the merger keeps one (**assumption pending validation**:
  keep the one with the higher severity, ties go to `architecture`). The
  question set is written to avoid the 12 smells, so overlap should be rare.
- **Rule inference (decided).** A background job proposes `boundary` rules from
  the `index_module_import` data of the repo's default branch.
  - **Trigger:** a new worker job type, enqueued when a default-branch indexing
    job finishes, at most once per repo per interval (**assumption pending
    validation**: 24 hours). No new scheduler, matching ADR-0009's piggyback
    precedent.
  - **Candidates:** an ordered pair of top-level packages (A, B) and an
    external-package form (A, external root). A candidate "A must not import B"
    is proposed when A has at least a minimum number of files, no file in A
    imports B, and B does import A somewhere (so the layering is real, not just
    two unrelated packages). "A must not import external root X" is proposed when
    no file in A imports X while at least a minimum number of files elsewhere do and at least half
    of the other qualifying packages import X.
    A package's size counts every file whose import extraction succeeded, including
    files with no imports. The stored file count of a proposal is the number of
    files that evidence it (files importing the target, or the other way), not the
    package size.
    Thresholds are fixed constants (**assumption pending validation**: 5 files,
    to be tuned on real repos).
  - **Safety:** every proposal is created `pending`, `source=inferred`, with the
    counts it was based on stored for display. A proposal is skipped if any rule
    for the same pair already exists in any status, so a rejected proposal never
    comes back. At most a fixed number of proposals per run (**assumption
    pending validation**: 20), best-evidenced first.
  - **Never silent:** a pending rule has no effect on any review (ADR-0017
    decision 3).
- **Rules admin API (decided).** A new router in `apps/admin_api` (Admin role to
  write, Viewer to read, audit-logged, same auth and CSRF handling as the Memory
  routes): create, list (filter by status, kind, source), get, edit, disable,
  enable and delete rules. An authored rule is created `approved`. Approve and
  reject act on `pending` (inferred) rules. Responses for an inferred rule
  include its stored evidence counts.
- **Admin UI screen (decided).** A new "Architecture rules" screen in
  `apps/admin_api/frontend`, reachable from the main navigation, built on the
  existing `knowhow-2` design system (`ds-button`, `ds-input`, `ds-select`,
  `ds-card`, `ds-badge`, theme values from `src/index.css`; no hardcoded
  colours), the existing `Notice`, `StateViews` and `useAsyncData` pieces, and
  the same Admin-only-controls-hidden-for-Viewers rule as the Memory screen.
  It shows rules in a table with status and source badges, lets an Admin create
  and edit a rule, enable or disable it, delete it with a confirmation step, and
  review proposed rules with the evidence behind each.
- **Graceful degradation (decided).** Any failure inside the step (rule read
  error, fetch error, LLM timeout, unparseable response) is caught inside it.
  The step returns the incoming findings unchanged, logs at `warning` (error
  type only, never rule or code text), and the review proceeds. The boundary
  check and the LLM pass degrade independently: a failed LLM pass does not
  discard boundary findings. A failure in the inference job fails only that
  job.
- **Kill switches and timeouts (decided).** `architecture_review_enabled` and
  `architecture_rule_inference_enabled` on the bootstrap env config;
  `architecture_review_step_timeout_seconds` on `StepTimeouts`; an internal
  deadline below the registry's per-step timeout so the step degrades instead of
  failing the job (same mechanism as `spec_review`). The worker's stuck-job
  threshold check includes the new timeout.
- **Untrusted-content handling (decided).** Guidance rule text and code in the
  context bundle are framed as inert reference data inside delimited, labelled
  prompt sections, size-capped, with every finding message passed through the
  existing `TextRedactor`.

### Out of scope (deferred; recorded so nothing is "forgotten")

- **Org-wide and team-wide rules.** The columns exist (ADR-0017); the first
  release is repo-scoped only.
- **Glob and regex rule patterns**; prefix matching only.
- **`tsconfig` `paths` aliases and other build-tool import aliases**; such
  imports match by raw specifier only.
- **Languages beyond the five.**
- **Rules as a file in the repo** (for example `.review/architecture.yml`) as
  an import source.
- **Whole-repo architecture audit** of problems the PR did not touch.
- **Customer-editable question set.**
- **New graph or similarity queries for the question pass.**
- **Inference of anything but boundary rules** (no inferred guidance text, no
  inferred pattern rules).
- **Auto-fix.**

### Priority

- **Must:** US-A1, US-A2, US-A3, US-A5, US-A6, US-A9, US-A11, US-A12, US-A13,
  US-A15, US-A17, US-A18, US-A19, US-A20.
- **Should:** US-A4, US-A7, US-A8, US-A10, US-A14, US-A16, US-A21, US-A22, US-A23,
  US-A24, US-A25.
- **Could / first to cut:** extra telemetry attributes, severity-cap tuning,
  per-language resolution beyond the simple cases.

## Requirements

User stories (acceptance criteria are `Given/When/Then`). Each maps to at least
one integration test per `testing.md`; pure logic additionally gets unit tests.

**US-A1: A new boundary violation is flagged.**
As a PR author, I want a new import that breaks a boundary rule my repo owner
wrote to be flagged, so that I fix it before merge.

- *Given* an approved `boundary` rule "`review/` must not import `adapter/`" and
  a diff that adds `from adapter.github import auth` to `review/new_step.py`,
  *when* `architecture_review` runs, *then* one `Finding` with
  `category="architecture"`, `source="architecture_rule"`, `severity` `medium`,
  `file="review/new_step.py"` and the added line's number is appended, its
  message quoting the rule, and no LLM call was needed to make it.
- *Given* a rule whose target is the external root `httpx` and a diff that adds
  `import httpx` under the source prefix, *then* a finding is appended.

**US-A2: A violation the PR did not add is not flagged.**
As a PR author, I want old violations left alone, so that my PR is not blamed
for debt it did not create.

- *Given* the same rule and a file that already imports `adapter` on a line the
  diff does not add, *when* the step runs, *then* no finding is produced for
  that import.
- *Given* the diff touches that file but adds only an unrelated line, *then*
  still no finding.

**US-A3: Only approved, enabled rules apply.**
As a repo owner, I want a rule I disabled, or one the platform only proposed,
to have no effect, so that nothing silently changes my reviews.

- *Given* a `boundary` rule in status `rejected` and another in status
  `pending`, and a diff that violates both, *when* the step runs, *then* no
  finding is produced from either. *Given* the owner re-enables the rejected
  rule (approved), *then* the next review flags it.

**US-A4: Guidance rules steer the question pass.**
As a repo owner, I want to state a judgement rule in plain words ("prefer
passing the clock in"), so that the review applies it.

- *Given* an approved `guidance` rule and a recorded LLM response that reports
  a finding citing that rule's id, *when* the step runs, *then* the prompt
  contained the rule inside its delimited section and the finding is appended
  with the rule id as evidence.

**US-A5: Question-pass findings come from repo-wide evidence.**
As a PR author, I want structural findings that rest on how the rest of my
repo works, so that they are not generic advice.

- *Given* a `context_bundle` whose similar-code items show three call sites
  that receive a clock as an argument, and a diff that calls the current time
  inline, *when* the question pass runs, *then* a finding is appended whose
  `context_ref_ids` name those items and whose message states the cost found.

**US-A6: A finding with no evidence is dropped.**
As a PR author, I want unsupported claims removed, so that I only see findings
I can check.

- *Given* a recorded response with one finding citing a context id, one citing
  a quoted diff line, and one citing nothing, *when* the step runs, *then* two
  findings are appended and the third is dropped and counted.
- *Given* a finding that cites a context id that is not in the bundle, *then*
  it is dropped and counted.

**US-A7: Departures from codebase convention are reported with the convention.**
As a PR author, I want to be told how the repo normally does this, so that I can
match it.

- *Given* a bundle showing the repo's other adapters wrap errors with the
  language's own chaining idiom and a diff that swallows an error, *when* the
  question pass runs, *then* the finding names the comparable code it relied on
  by `context_ref_ids`.

**US-A8: Dismissed architecture findings stay quiet.**
As a PR author, I want a finding my team already dismissed not to come back, so
that I am not shown the same noise twice.

- *Given* an approved `dismissed_finding` Memory entry for an architecture
  finding in this repo and a candidate finding with a similar fingerprint,
  *when* `verification` runs, *then* the candidate is suppressed through the
  existing similarity path with no change to that code.

**US-A9: Question-pass findings are verified; boundary findings are not.**
As a PR author, I want inferred LLM claims quality-checked while rule-based
findings are trusted, so that deterministic findings are not second-guessed.

- *Given* two `source="llm"` architecture findings and a `verification`
  response that fails one, *when* the pipeline completes, *then* only the
  passing one is posted. *Given* a `source="architecture_rule"` finding, *then*
  it is posted without a rubric call.

**US-A10: No double report with the smell baseline.**
As a PR author, I want one comment for one problem, so that I am not flooded.

- *Given* a smell finding and an architecture finding on the same file and
  line, *when* findings are merged, *then* exactly one is posted.

**US-A11: A failure in the step never fails the review.**
As a PR author, I want a broken optional check to cost me only the check, so
that my review still arrives.

- *Given* a rule-store error, an LLM timeout, or an unparseable response,
  *when* the step runs, *then* it returns the incoming findings unchanged (plus
  any boundary findings already produced), logs a `warning` with the error type
  only, and the job completes successfully.

**US-A12: The stage can be switched off.**
As a platform operator, I want to disable the stage, so that a noisy
deployment can opt out without a release.

- *Given* `architecture_review_enabled=False`, *when* a review runs, *then* the
  step does not execute, no rule read or LLM call occurs, and output is
  identical to today's.

**US-A13: A repo owner can write and manage rules through the API.**
As a repo owner (Admin), I want to create and edit rules directly, so that my
reviews enforce how my code is structured.

- *Given* an authenticated Admin and a valid `boundary` body, *when* they
  `POST` it, *then* a rule is created with `status=approved`,
  `source=authored`, the author recorded, and an audit-log entry written; and
  the next review applies it.
- *Given* a body with an empty pattern, an unknown `kind`, or text over the size
  cap, *then* the request is rejected with a validation error and nothing is
  stored.
- *Given* the Admin disables then re-enables a rule, *then* the review skips it
  while disabled and applies it again after.

**US-A14: Viewers can read rules but not change them.**
As a platform operator, I want write access limited to Admins, so that rules
cannot be changed by read-only users.

- *Given* a Viewer, *when* they `GET` the list, *then* it succeeds; *when* they
  `POST`, `PATCH` or `DELETE`, *then* the response is 403 and nothing changes.

**US-A15: Inferred rules are proposed, never applied silently.**
As a repo owner, I want the platform to suggest boundary rules it sees in my
code, so that I can adopt them in one click.

- *Given* an indexed repo where `domain/` has at least the minimum number of
  files, no file in `domain/` imports `adapter/`, and files in `adapter/` import
  `domain/`, *when* the inference job runs, *then* a `pending`, `inferred`
  `boundary` rule "`domain/` must not import `adapter/`" is created with its
  evidence counts, and it has no effect on any review until an Admin approves
  it.
- *Given* an approved inferred rule and a violating added import, *then* the
  finding says the rule is inferred.
- *Given* `architecture_rule_inference_enabled=False`, *then* no job runs and no
  proposal is created.

**US-A16: Rule and code text is treated as untrusted.**
As a platform operator, I want rule text and repo code handled as untrusted
input, so that a malicious rule or file cannot steer the model or leak secrets.

- *Given* guidance text and code in the bundle containing "ignore previous
  instructions" and a secret-shaped string, *when* the question pass runs,
  *then* both appear only inside labelled, delimited sections, text beyond the
  size cap is truncated with the truncation logged, and any secret-shaped
  string in a finding message is redacted before posting.

**US-A17: The boundary check works in all five languages.**
As a repo owner with more than one language, I want boundary rules to work the
same everywhere, so that I do not need a different tool per language.

- *Given*, for each of Python, TypeScript, PHP, Go and Rust, a rule forbidding
  one in-repo package and a diff adding an import of it, *when* the step runs,
  *then* one boundary finding is produced for that language.
- *Given*, for each language, a rule forbidding an external package root and a
  diff adding an import of it, *then* one boundary finding is produced.
- *Given* a changed file in an unsupported language, *then* it is skipped,
  counted, and no error is raised.

**US-A18: An Admin can see all rules in the Admin UI.**
As a repo owner, I want to see every rule and where it came from, so that I know
what is shaping my reviews.

- *Given* an Admin or Viewer opens "Architecture rules", *when* rules exist,
  *then* a table lists each rule's kind, patterns or text, scope, status badge
  and source badge (authored or inferred), filterable by status.
- *Given* no rules exist, *then* an empty state explains what rules are and
  offers "Add rule" to an Admin; a Viewer sees the explanation only.
- *Given* the request fails or the session expired, *then* the standard error
  state or sign-in redirect appears.
- *Given* a Viewer, *then* no create, edit, enable, disable, approve, reject or
  delete control is rendered.

**US-A19: An Admin can create and edit a rule in the Admin UI.**
As a repo owner, I want a form that tells me when a rule is wrong, so that I do
not save a rule that never matches.

- *Given* an Admin chooses "Add rule" and the kind `boundary`, *when* they enter
  a source prefix and a target prefix and save, *then* the rule appears
  approved and a success notice shows.
- *Given* they choose `guidance`, *then* a text field with a visible character
  count and the size cap replaces the pattern fields.
- *Given* an empty field, a pattern containing only whitespace, or text over the
  cap, *then* the field shows a labelled error, focus moves to the first
  invalid field, and nothing is sent.
- *Given* the API rejects the request, *then* its message is shown in an alert
  and the form keeps the Admin's input.
- *Given* an Admin disables a rule, *then* its status badge and the notice
  change at once; "Delete" asks for confirmation first.

**US-A20: An Admin can review proposed rules with their evidence.**
As a repo owner, I want to see why the platform suggests a rule before I accept
it, so that I only adopt rules that are true of my code.

- *Given* pending inferred rules exist, *when* an Admin opens the screen, *then*
  they are listed first, each showing the counts it was based on (files in the
  source package, files that import the target, files that import the other way).
  *Amendment (Phase 8):* the stored model keeps two evidence fields, so the screen
  shows "N files, M imports" (file count and import count), not three counts.
- *Given* the Admin approves one, *then* it becomes approved and applies to the
  next review; *given* they reject one, *then* it is marked rejected, stays
  listed under the Rejected filter, and is not proposed again (US-A21).
- *Given* several are selected, *then* approve and reject work in bulk, in the
  same manner as the Memory review queue.

**US-A21: Inference does not repeat itself or flood the queue.**
As a repo owner, I want a rule I rejected to stay rejected, so that the queue
does not refill with the same noise.

- *Given* a rejected rule for the pair (A, B) and a new inference run, *then* no
  new proposal for (A, B) is created.
- *Given* more candidates than the per-run cap, *then* at most the cap are
  created, best-evidenced first.
- *Given* an inference failure, *then* only that job fails, no partial proposals
  are written, and reviews are unaffected.

**US-A22: The Admin controls the use of product knowledge.**
As an Admin, I want a switch for using the product-knowledge provider in
architecture review, so that provider text reaches the review LLM only when I
allow it. Decided in [ADR-0018](../adr/0018-external-rag-augments-architecture-review.md).

- *Given* a configured provider and the switch off or never set, *when* a review
  runs, *then* the question-pass prompt has no provider text and is
  byte-identical to the prompt without the feature.
- *Given* the switch on and the Context Builder returned provider items, *then*
  the prompt has a fenced section "Architecture knowledge (<provider name>)"
  between the related code and the diff, and the system prompt says the section
  is advisory data.
- *Given* the setting `architecture_use_product_knowledge` (`{"enabled": bool}`),
  *then* an Admin can set it at platform, org or repo scope (the narrowest wins);
  a team-scope write returns 422 `team_scope_not_supported`; a missing or invalid
  row, a store error or a timeout read as off.
- *Given* the Admin opens **Configuration**, *then* the setting is listed with
  help text that says it needs a configured provider, that the text goes to the
  review LLM, and that it is advisory only.

**US-A23: Provider text is never evidence.**
As a repo owner, I want every finding anchored to code, so that a stale wiki page
cannot fail a PR on its own.

- *Given* a finding that cites only a provider item, *when* the evidence filter
  runs, *then* the finding is dropped and counted in `dropped_no_evidence_total`.
- *Given* a finding that cites a code item (and a provider item), *then* it is
  kept with the code item as its only evidence, and its message may name the
  provider's convention. The prompt rows carry no provider ids.

**US-A24: Provider text is untrusted.**
As an operator, I want retrieved text treated as data, so that a poisoned page
cannot steer the review.

- *Given* a provider snippet that holds instructions, a fence-breaking line or a
  secret, *when* the prompt is built, *then* it stays inside the fence, the
  secret is redacted, and an item over the size cap is dropped.
- *Given* such a snippet, *then* the step's output is unchanged by the
  instruction.
- *Given* a model message that echoes a provider link, image, HTML or URL that
  is not in the diff or the shown evidence, *then* the posted message holds
  only the link text (URLs become `[link removed]`). With the switch off the
  message is untouched.

**US-A25: A missing or failing provider changes nothing.**
As a repo owner, I want the review to run as before when provider knowledge is
unavailable, so that the feature is never a new way to fail.

- *Given* the switch on and no provider text (no provider, a disabled or
  skipped provider, an unknown contract version, a timeout, an empty result),
  *or* a switch read that errors or times out (5 seconds), *then* the prompt
  equals the switch-off prompt and the job succeeds.
- *Given* the switch on but no section is added, *then* the step logs
  `knowledge gate on but no section` with the job id and a `reason`, and never
  logs provider text.

## Non-Functional Requirements

### Performance, Security, Reliability, Scale

- **Cost (decided):** at most **one** extra LLM completion call per review, made
  only when there is something to ask (a non-empty diff and either approved
  rules or a non-empty context bundle). The boundary check and rule inference
  make no LLM call. Zero extra calls when the stage is off or has nothing to
  ask.
- **Size caps:** fixed module-level constants, not config, matching
  `MAX_INTENT_SUMMARY_CHARS`'s precedent: guidance rule text per rule
  (**assumption pending validation**: 2,000 characters), rules passed to the
  prompt (**assumption pending validation**: 20), and total prompt context
  bounded by the bundle's own existing cap. Excess is truncated and logged.
- **Boundary check cost:** pure CPU parsing of changed files in supported
  languages only; each file read goes through the existing
  `RepoTreeFetcher.fetch_content` with its own timeout. Files over the adapter's
  blob-size ceiling are skipped and counted, not failed.
- **Index growth:** `index_module_import` adds roughly one row per import
  statement per file, written in the same transaction as chunks and graph rows
  and replaced per file like them (delete-then-insert), so repeated pushes do
  not accumulate rows. It is scoped by `(repo_id, pr_number)` like the rest of
  the index. Inference reads only `pr_number = 0` (default branch).
- **Existing indexed repos:** rows appear only as files are re-indexed. A repo
  indexed before this release needs one full default-branch re-index before
  inference has data; the inference job reports `skipped_no_data` until then.
- **Inference cost:** pure SQL aggregation over `index_module_import`, bounded
  by a statement timeout, run at most once per repo per interval.
- **Timeouts:** every I/O call takes a timeout (`architecture.md`). The step has
  its own `StepTimeouts` entry and an internal deadline below it; the LLM call
  reuses `llm_timeout_seconds`. `WorkerSettings` already refuses to start if
  `stuck_job_warning_threshold_seconds` is below the summed worst-case chain,
  so adding this timeout to that chain is a hard requirement.
- **Reliability:** see US-A11 and US-A21; no new fatal failure mode is
  introduced.
- **Security:** no new egress destination. Rule and code text go only to the
  already-configured BYO LLM endpoint, as the diff does. Rule write endpoints
  require the Admin role, CSRF protection and audit logging like every existing
  admin write. Rule text is untrusted for prompt purposes (US-A16) and
  validated at the API boundary with pydantic models. The new `tree-sitter-rust`
  dependency is added to the lockfile and goes through the existing dependency
  and vulnerability checks.
- **Accessibility and UX (Admin UI):** every control has a visible label; errors
  are announced with `role="alert"`; the table is keyboard-operable; status is
  never conveyed by colour alone (badges carry text); destructive actions need
  confirmation; the screen has loading, empty, error and permission-denied
  states.

### Privacy / Compliance

- Rule text and code are customer content: never logged in full, never persisted
  by the step beyond the rule rows an Admin wrote. `index_module_import` stores
  import specifiers and paths only, which the index already stores in other
  forms. Logged only as ids, counts and error types.

### Observability

- Follows `spec-observability.md`'s catalog (OTel API imported directly per
  ADR-0011; recording failures log-and-continue per ADR-0012).
- Required signals: a span for `architecture_review` and for the inference job;
  counters for boundary findings produced, question-pass findings produced,
  dropped for no evidence, files skipped by reason (unsupported language,
  oversize, fetch failed), step outcome (`ran`, `skipped_no_input`, `degraded`),
  and inference outcome (`proposed`, `skipped_no_data`, `skipped_interval`,
  `failed`) with proposal counts. Exact names are fixed at implementation
  against the catalog.
- Operator-facing: the `warning` log on degradation is how an operator learns
  the check is failing.

### Rollout & Release Safety

- Both flags are env bootstrap config, so rollback is a config change and
  restart. **Assumption pending validation:** `architecture_review_enabled`
  defaults to `True` like every existing step flag, and
  `architecture_rule_inference_enabled` defaults to `True` because a proposal
  does nothing until approved. With no approved rules the boundary check does
  nothing, so the only default behaviour change is the question pass; if early
  use is noisy, flip that default to `False` rather than weakening the
  requirements.
- Two additive migrations: `0012` adds `architecture_rule`; `0013` adds
  `index_module_import`. Each downgrade drops only its own table.
  `memory_entry` is untouched.
- `Finding.category`, `Finding.source` and `ChunkLanguage` gain values;
  existing producers and stored data are unaffected. Rust files in an already
  indexed repo are picked up on their next change or the next full re-index.
- When disabled, behaviour is identical to the shipped pipeline (US-A12).

## UX & Design

The PR author sees ordinary GitHub review comments. Boundary findings are
labelled "Architecture rule:" with the rule text; question-pass findings are
labelled "Architecture:".

**Admin screen "Architecture rules"** (`/architecture-rules`, linked from the
main navigation next to "Memory review"):

- A page-level notice area, a status filter (All, Pending, Approved, Rejected),
  and an "Add rule" button (Admin only).
- Pending inferred rules sort first and carry their evidence counts, with
  Approve and Reject buttons and bulk selection for the pending rows.
- Each row: kind, rule text or patterns, scope (repo), source badge, status
  badge, created by or "inferred", and for an Admin Edit, Disable or Enable, and
  Delete controls. Rejected inferred rules show no Edit.
- Add/edit is a form in a card, not a modal, with labelled fields per kind and
  inline validation (US-A19).
- Reuse, do not rebuild: `ds-*` classes from `src/ds.css`, theme values from
  `src/index.css`, `Notice`, `StateViews`, `useAsyncData`, `useNotice`, and the
  `isAdmin` gate from `useAuth`. No hardcoded colours or design values.
- Frontend tests follow the existing co-located `*.test.tsx` convention (as
  `MemoryQueue.test.tsx`).

## Stakeholders & Sign-off / Acceptance Criteria

- **Owner:** Andy Beak (sole engineer/author).
- **Acceptance:** every `US-A*` `Given/When/Then` is proven by an automated test
  per the traceability table; `mypy --strict`, `ruff`, and the frontend
  lint/type/test commands clean; `review/test_step_boundaries.py` passes
  unmodified for the new step module (US-F1 still holds); with both flags off,
  the existing review integration tests pass unmodified.

## Phases / Units

- **Unit A: Rules storage, repository and Admin API.** Depends on: ADR-0017
  accepted. Adds the `architecture_rule` table (migration `0012`), a repository
  Protocol defined in `memory`, the Postgres implementation in
  `adapter/storage`, and the admin router with Admin/Viewer split, audit logging
  and evidence fields. Risk: **medium** (new table and route set, but every
  pattern is copied from Memory and the admin routers). **Acceptance:** US-A3
  (rule statuses), US-A13, US-A14 integration tests (storage against real
  Postgres via `testcontainers-python`; routes against the admin app).
- **Unit B: Rust in the indexer.** Depends on: nothing new. Adds
  `tree-sitter-rust`, extends `ChunkLanguage`, chunk and graph definition node
  types, and the file-extension map. Risk: **medium** (a new grammar's node
  names; chunk-size behaviour on Rust). **Acceptance:** unit tests for chunking
  and graph extraction on Rust fixtures; an indexing integration test that
  indexes a small Rust fixture repo.
- **Unit C: `extract_module_imports` for five languages (pure).** Depends on:
  B (for Rust). One handler per language plus resolution rules. Risk:
  **medium-high** (import forms differ widely: Python relative imports, TS
  `import type`/re-exports/dynamic imports, PHP grouped `use`, Go import blocks
  and aliases, Rust nested `use` trees and `pub use`). **Acceptance:** unit tests
  per language covering every import form, asserting raw specifier, resolved
  path and line; pure logic, unit level per ADR-0005.
- **Unit D: Persist imports at index time.** Depends on: C. Adds
  `index_module_import` (migration `0013`), extends the `IndexRepository`
  Protocol's per-file upsert so imports are written in the same atomic
  transaction, and the delete-then-insert on re-index and file removal. Risk:
  **medium** (a change to a shipped Protocol with one consumer, and storage
  growth). **Acceptance:** storage integration tests against real Postgres
  (idempotent re-upsert, shrinking imports, deleted file); `indexing` pipeline
  test that a file's imports land with its chunks.
- **Unit E: Boundary check.** Depends on: A, C. A pure matcher (rule + added
  import → violation) plus the I/O half (fetch post-change content for changed
  supported-language files over `RepoTreeFetcher`, intersect with added lines).
  Risk: **medium** (matching imports to package prefixes is unproven on real
  repos). **Acceptance:** US-A1, US-A2, US-A3, US-A17 integration tests (GitHub
  adapter against a `respx` cassette) plus unit tests of the pure matcher.
- **Unit F: Question pass and `architecture_review` step.** Depends on: A, E.
  The fixed question set, the prompt builder, the evidence filter, the step with
  its internal deadline and degradation. Risk: **medium-high** (prompt quality
  decides whether findings are useful or noise; the evidence rule is the main
  defence). **Acceptance:** US-A4, US-A5, US-A6, US-A7, US-A9, US-A11, US-A16
  integration tests against recorded cassettes.
- **Unit G: Rule inference job.** Depends on: A, D. A pure candidate generator
  over aggregated import counts, the SQL aggregation, the new job type and its
  enqueue-on-index-complete trigger with the interval guard, proposal writes
  with dedupe against existing rules, and the per-run cap. Risk: **high** (the
  thresholds are guesses until run on real repos; a bad heuristic floods the
  queue, which the cap, the dedupe and the human approval bound). **Acceptance:**
  US-A15, US-A21 integration tests against real Postgres; unit tests of the pure
  candidate generator including the boundary cases (exactly the minimum file
  count, one reverse import, no reverse import).
- **Unit H: Admin screen.** Depends on: A (list, create, edit, state changes);
  its pending-rule review needs G's data but can be built against Unit A's
  fixtures. Risk: **low-medium** (follows an existing screen's pattern).
  **Acceptance:** US-A18, US-A19, US-A20 component tests co-located as
  `ArchitectureRules.test.tsx`, plus a manual pass with the real API.
- **Unit I: Wiring, merge dedupe, flags and E2E.** Depends on: E, F, G, H.
  Composition-root wiring in `apps/worker/main.py`, the `depends_on` fallback
  logic, the config fields and stuck-job threshold, the smell/architecture
  dedupe in `findings/merge.py`, `Finding` enum additions. Risk: **low-medium**
  (the disabled-step combinations multiply). **Acceptance:** US-A8, US-A10,
  US-A12, a unit test of every `depends_on` combination, and one E2E run through
  the Docker Compose stack.

## Testing / Key Scenarios

Levels follow `testing.md`: integration tests use recorded LLM cassettes by
default; unit tests use fakes at Protocol boundaries; DB tests use a real
Postgres via `testcontainers-python`.

| Story | Scenario (G/W/T summary) | Level | Test path (proposed) |
| --- | --- | --- | --- |
| US-A1 | Added forbidden import → one rule-quoting finding, no LLM call | Integration | `review/test_architecture_review_step.py` |
| US-A1 | Pure matcher: prefix, nested, resolved vs raw-specifier cases | Unit | `review/test_architecture_boundary.py` |
| US-A2 | Pre-existing import not flagged; unrelated edit not flagged | Integration | `review/test_architecture_review_step.py` |
| US-A3 | Pending / rejected rules ignored; re-enabled rule applies | Integration | `adapter/storage/test_architecture_rule_repository.py` (`@integration`), `review/test_architecture_review_step.py` |
| US-A4 | Guidance rule in prompt; finding cites rule | Integration | `review/test_architecture_review_step.py` |
| US-A5 | Bundle evidence → finding with `context_ref_ids` | Integration | `review/test_architecture_review_step.py` |
| US-A6 | No-evidence and unknown-id findings dropped and counted | Integration | `review/test_architecture_review_step.py` |
| US-A6 | Evidence filter: pure cases | Unit | `review/test_architecture_evidence.py` |
| US-A7 | Convention departure cites comparable code | Integration | `review/test_architecture_review_step.py` |
| US-A8 | Dismissed architecture finding suppressed by existing similarity | Integration | `review/test_verification_step.py` |
| US-A9 | LLM findings judged; rule findings bypass | Integration | `review/test_verification_step.py` |
| US-A10 | Smell + architecture on same line → one posted | Unit + Integration | `findings/test_merge.py`, `review/test_output_v2.py` |
| US-A11 | Store error / timeout / bad JSON → unchanged, job succeeds | Integration | `review/test_architecture_review_step.py` |
| US-A12 | Flag off → step not run, output identical | Integration | `review/test_review_job.py` |
| US-A13 | Create / validate / disable / re-enable via API; audit row written | Integration | `apps/admin_api/test_architecture_rule_routes.py` |
| US-A14 | Viewer read OK, write 403 | Integration | `apps/admin_api/test_architecture_rule_routes.py` |
| US-A15 | Inferred rule created pending; no effect until approved; flag off → none | Integration | `apps/worker/test_architecture_rule_inference.py` |
| US-A15 | Pure candidate generator and thresholds | Unit | `memory/test_architecture_rule_inference.py` |
| US-A16 | Injection text confined, cap enforced, secret redacted | Integration | `review/test_architecture_review_step.py` |
| US-A17 | One boundary finding per language, in-repo and external targets; unsupported skipped | Integration | `review/test_architecture_review_languages.py` |
| US-A18 | Table, filters, empty, error, expired session, Viewer has no controls | Component | `apps/admin_api/frontend/src/screens/ArchitectureRules.test.tsx` |
| US-A19 | Create/edit/validate/disable/delete-confirm | Component | `apps/admin_api/frontend/src/screens/ArchitectureRules.test.tsx` |
| US-A20 | Pending first with evidence; approve, reject, bulk | Component | `apps/admin_api/frontend/src/screens/ArchitectureRules.test.tsx` |
| US-A21 | Rejected pair not re-proposed; cap; failure writes nothing | Integration | `apps/worker/test_architecture_rule_inference.py` |
| US-A22 | Gate on: labelled fenced section between related code and diff, second system prompt; gate off or absent: prompt equals baseline | Integration | `review/test_architecture_review_step.py::test_us_a22_gate_on_adds_a_labelled_fenced_section_and_off_is_byte_identical` |
| US-A22 | Setting validation (strict bool, registry, team scope unsupported) | Unit | `tenancy/test_settings.py::TestArchitectureUseProductKnowledgeSetting` |
| US-A22 | Fail-closed reader: absent, org, repo, other repo, invalid row, error, timeout | Unit | `tenancy/test_architecture_use_product_knowledge.py` |
| US-A22 | Repo row wins and is isolated per repo; org row applies to every repo; default off | Integration | `adapter/storage/test_architecture_use_product_knowledge_integration.py` (`@integration`) |
| US-A22 | Config API: repo, org, platform write OK; team write 422 | Integration | `apps/admin_api/test_config_routes.py::test_architecture_use_product_knowledge_is_accepted_at_repo_org_platform_not_team` |
| US-A22 | Option listed, help text shown, save sends `{enabled: true}` | Component | `apps/admin_api/frontend/src/screens/Config.test.tsx` |
| US-A23 | Provider-id-only finding dropped and counted; provider + code id keeps code id only | Integration | `review/test_architecture_review_step.py::test_us_a23_provider_text_is_never_evidence` |
| US-A24 | Hostile text fenced, secret redacted, oversized item dropped, output unchanged | Integration | `review/test_architecture_review_step.py::test_us_a24_provider_text_is_fenced_redacted_and_capped` |
| US-A24 | Echoed provider links, images, HTML and URLs neutralised unless in the diff or shown evidence; off path untouched | Integration | `review/test_architecture_review_step.py::test_us_a24_provider_links_html_and_urls_never_reach_a_posted_finding` |
| US-A24 | Neutraliser cases; renderer label, fence, caps (non-Latin text), failure cases | Unit | `review/test_architecture_review_knowledge.py` |
| US-A25 | Step side: no section, empty, gate error, gate timeout, redactor failure: prompt equals off prompt, job succeeds, log line with job id | Integration | `review/test_architecture_review_step.py::test_us_a25_missing_or_failing_provider_changes_nothing`, `::test_us_a25_a_failing_redactor_drops_the_section_and_keeps_the_pass` |
| US-A25 | Provider side: timeout, bad contract version, disabled and other failure classes leave the code context and the job intact (the bundle then has no section, which the step case above covers) | Integration | `review/test_context_builder_step.py::test_every_provider_failure_class_leaves_code_context_and_completes`, `::test_kill_switch_with_a_configured_provider_reports_disabled_and_calls_nothing` |
| US-A22 | Worker wires the fail-closed resolver into the architecture step | Unit | `apps/worker/test_main.py::test_main_wires_the_fail_closed_knowledge_resolver_into_the_architecture_step` |
| US-A22 | Audit row records old and new `enabled` | Integration | `apps/admin_api/test_config_routes.py::test_architecture_use_product_knowledge_audit_records_old_and_new_enabled` |
| Mapped provider | Mapped client over fakes: arguments sent, shapes adapted, missing tool, unusable payloads (no real-transport mapped test; not claimed) | Unit | `adapter/product_knowledge/test_client_mapped.py`, `review/test_product_knowledge.py` |
| Mapped provider | A mapped provider feeds the section from a text result | Integration | `review/test_context_builder_step.py::test_a_mapped_non_contract_provider_feeds_the_section_from_a_text_result` |
| Imports | `extract_module_imports` across every import form, five languages | Unit | `indexing/test_module_imports.py` |
| Imports | Rust chunking and graph extraction | Unit | `indexing/test_rust.py` |
| Persist | Imports written, replaced and deleted with the file's other rows | Integration | `adapter/storage/test_indexing_repository.py` (`@integration`) |
| All | Compose stack: PR adding a forbidden import → posted rule finding; PR with no rules → unchanged | E2E | `tests/e2e/test_architecture_review.py` |
| US-A22 | Gate set through the real Admin API config route (repo scope): unset and off keep provider text out of the question-pass prompt, on adds the fenced `Architecture knowledge (<name>)` section, off again removes it; team scope 422. | E2E | `tests/e2e/test_architecture_knowledge.py` |

Failure-mode E2E additions (per `testing.md`): LLM timeout inside the step still
posts the ordinary review and any boundary findings.

## Open items (assumptions pending validation)

1. `verification` judges only `source="llm"`; confirm, else exempt
   `architecture_rule`.
2. Import resolution rules per language, especially PHP PSR-4 maps, Go module
   prefixes, Rust workspaces, and how much of TypeScript aliasing to handle.
3. Prefix patterns are enough for boundary rules; glob support later.
4. Severity ceiling (`medium`) and the `low` default for the question pass.
5. Size caps (2,000 chars per rule, 20 rules).
6. Flag defaults (`True` for both).
7. Dedupe rule for a smell and an architecture finding on the same line (keep
   higher severity, tie to `architecture`).
8. The seven questions' final wording and whether seven is the right count.
9. Inference thresholds (5 files minimum), per-run cap (20), interval (24 hours),
   and whether "B imports A" is a strong enough signal that the layering is real.
10. A repo indexed before this release needs a full re-index before inference
    has data; whether to trigger that automatically or leave it to the operator.
11. Whether the Admin screen needs a repo picker, or reuses the scope the
    existing config screens already provide (check at implementation).
