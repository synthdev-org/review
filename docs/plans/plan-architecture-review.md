# Plan: Architecture review stage

**Status: Proposed.** Sequences [`spec-architecture-review.md`](../specs/spec-architecture-review.md)
(units A–I) and [ADR-0017](../adr/0017-architecture-rules-as-a-memory-sibling-table.md)
into nine phases, built against [`docs/rules/architecture.md`](../rules/architecture.md)
(tag `WKPYNQ`: domain packages have no infra imports, Protocols live at the
consumer, config is parsed once at the composition root, I/O is async with
timeouts, no abstraction without a second implementation in view) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`: every user story
maps to an integration test, DB tests use real Postgres via `testcontainers`,
unit tests only for pure logic, LLM tests use recorded cassettes). A plan
decides nothing: every product and architecture choice below comes from the
spec, the ADR, or the owner's answers during drafting (2026-12-18: five
languages in the first release, inference in the first release, Admin screen in
the first release).

The format follows [`plan-admin-sso.md`](plan-admin-sso.md), the repo's only
existing plan; there is no `docs/plans/README.md`. This is revision 4: it incorporates three passes of a seven-dimension `plan-review`.

## Scope

**In scope** — everything in the spec's "In scope": the `architecture_review`
macro step (deterministic boundary check plus one LLM question pass);
`architecture_rule` storage, Admin API and Admin screen; `extract_module_imports`
for Python, TypeScript/TSX, PHP, Go and Rust; Rust support in the indexer;
persisted `index_module_import` data; the rule-inference job and its approval
flow; the smell/architecture dedupe; flags, timeouts and observability.

**Out of scope** (spec "Out of scope", none of it tracked as a follow-up plan
yet)
- **Org-wide and team-wide rules.** Columns exist; first release is repo-scoped.
- **Glob or regex patterns**; segment-aware prefix matching only.
- **`tsconfig` `paths` and other build-tool aliases**; such imports match by raw
  specifier only.
- **Languages beyond the five.**
- **Per-rule "last matched" or match-count storage.** Per-run counters show
  whether rules match at all; per-rule history is a later extension.
- **Rules as a file in the repo**, a **whole-repo audit**, a **customer-editable
  question set**, **new graph or similarity queries for the question pass**,
  **inference of anything but boundary rules**, **auto-fix.**
- **Surfacing a degraded or skipped check to the PR author.** The author sees no
  note when the step degrades or skips a file (same stance as `spec_review`);
  operators see counters and logs.
- **Refactoring shipped code for reuse.** Where the new code resembles Memory's
  routes, repository or `spec_review`, it copies the few identical lines or
  imports the existing symbol in place; it does not extract shared helpers from
  shipped modules in this change.

## Assumptions this plan makes (flagged, not decided)

1. **Phases merge in order 1 → 9.** One engineer, one working tree. Phases 1 and 2
   do not depend on each other and could be built in parallel.
2. **Enqueue point for inference:** the Worker's dispatch loop enqueues the
   inference job after an `INDEX` job with `pr_number == 0` succeeds, not the
   indexing domain package. `_dispatch_claimed_job` does not hold the queue today,
   so Phase 7 passes it in as an optional keyword defaulting to `None` (`apps/worker/test_dispatch_quality_snapshot.py` calls `_dispatch_claimed_job` directly without a queue and must not break); `pr_number` is read from the job payload at that dispatch boundary. An enqueue error is logged and counted and **never**
   fails or retries the `INDEX` job.
3. **Interval guard is race-safe and checked at enqueue time.** A new
   `JobQueueRepository.enqueue_if_none_within(job_type, org_id, repo_id, interval)`
   in `adapter/storage/queue.py` takes a transaction-level advisory lock keyed on
   the repo and job type (`pg_advisory_xact_lock`), then does the conditional
   insert, so two concurrent index completions cannot both enqueue (a bare
   `INSERT ... WHERE NOT EXISTS` is not safe under READ COMMITTED). It takes an optional `session` and uses `run_in_session` like `enqueue`, with the lock and the insert in the same transaction (the lock is transaction-scoped), and records enqueue telemetry only when a row was inserted. "None within" counts `PENDING`, `CLAIMED` and successfully finished rows but **not** `FAILED` ones, so a failed inference run is retried by the next default-branch index instead of being blocked for 24 hours (assumption pending validation).
   `job_queue` already has real `job_type`, `org_id` and `repo_id` columns, so no
   payload index or new column is needed; Phase 7 confirms an index on
   `(job_type, repo_id, created_at)` exists or adds it. The interval is a code
   constant (24 hours), not config.
4. **The Admin screen's scope picker** reuses the org and repo tree that
   `getConfig()` already returns; confirmed or replaced as the first task of
   Phase 8.
5. **Pure rule model in `memory/architecture_rule.py`**, mirroring how
   `memory/store.py` and `memory/models.py` are split. The review step defines its
   own one-method `ArchitectureRuleReader` Protocol at its consumer.
6. **`extract_module_imports` is imported directly by the review step; there is no
   extraction Protocol** (`review/` already imports `indexing` helpers, and
   `review/test_step_boundaries.py` forbids step-to-step imports only).
7. **The inference job and its pure candidate generator live in `memory/`**
   because the rules table is Memory and `memory/reaction_poll.py` is the
   precedent. `memory/` must not import `indexing`; it reads the aggregation
   through a consumer-defined Protocol. `review → memory` already exists.
8. **Python imports are parsed with tree-sitter, not stdlib `ast`**: one code path
   for five languages, and tree-sitter tolerates broken files, which a PR can
   contain.
9. **`module_imports.py` shares the grammar and node-type tables of
   `indexing/chunk.py` and `indexing/graph.py`**, so Rust is declared once.
10. **New job type `ARCHITECTURE_RULE_INFERENCE`** (27 characters; fits the
    32-character `job_type` column that `0007` widened; the column has no CHECK
    constraint, so no DDL change). A test proves it persists.
11. **Smell/architecture dedupe is category-aware**, added to `findings/merge.py`.
    The existing `_dedupe` needs the same file and line *and* similar message text,
    so different wording on one line would survive. The new rule keys on
    `(file, line)` plus the two categories, keeping the higher severity and, on a
    tie, `architecture`; a boundary-rule finding always wins. It folds only when the
    two messages are similar (the same `_messages_similar` helper `_dedupe` uses);
    unrelated problems on one line both stay. (Owner decision, 2026-12-18: an
    earlier draft folded regardless of wording.)
12. **Four flags.** `architecture_review_enabled` (whole step),
    `architecture_review_question_pass_enabled` (switch off only the LLM pass, a
    rollback lever for the one part a cassette cannot prove),
    `architecture_rule_inference_enabled`, and `index_module_imports_enabled`
    (the Phase 4 kill switch, because it touches the existing indexing path). The
    spec names two; the question-pass flag and the index flag are the owner's to
    keep or drop.
13. **Review-time import resolution** uses the base commit, not the PR head:
    - The path set is one `fetch_tree` at `JobIdentity.base_sha` plus the paths the
      diff adds; manifests (`composer.json`, `go.mod`, `Cargo.toml`, at most three)
      are read from the base tree with `RepoTreeFetcher.fetch_content`, each with
      its own timeout and size cap. Changed files' post-change content is read with
      `DiffFetcher.fetch_content`, the path `review/context_symbols.py` already uses.
    - **No head-tree fallback.** If `base_sha` is `None`, or the tree is truncated
      (`RepoTreeTruncatedError`), or a manifest fails, imports stay raw and are
      counted; the step does not fail. A raw specifier still matches a rule's target
      as a raw prefix.
    - **Matching is "either matches":** a rule fires if the import's
      `resolved_path` **or** its `raw_specifier` matches the target. Resolution can
      therefore only add matches, never be steered into hiding one.
    - **Cost:** this is a second recursive tree call in the same review job
      (`context_builder` already fetches one). Phase 5 reuses the earlier fetch if
      it is reachable from the step's input and otherwise documents the duplicate,
      bounded by its timeout.
    - **Residual risk, stated plainly:** `base_sha` comes from the webhook payload.
      A same-repo author with write access can retarget a PR to a branch they
      control and so choose "base" manifests; a fork author cannot. This is accepted:
      a boundary rule can only add findings, never hide another step's.
    - **File-count cap:** at most 200 changed supported-language files are fetched
      per PR (constant, assumption pending validation); the rest are skipped and
      counted.
14. **Imports are persisted for the default branch only (`pr_number = 0`).**
    Nothing reads PR-scoped import rows, so writing them would only grow the table.
15. **Degradation is not shown to the PR author** (see Out of scope); it is an
    operator signal with a `reason` label.
16. **Stuck-job threshold:** the new step timeout is 60 seconds (internal 45,
    matching `spec_review`). The worst-case sum rises from 635 to 695, so the default
    `stuck_job_warning_threshold_seconds` rises from 660 to 720.
17. **Text safety relies on `escape_markdown`.** `findings/markdown.py::escape_markdown`
    already runs on `message`, `rule_id`, `scenario` and `file` in
    `adapter/github/posting.py` at post time and neutralises `@` mentions, image and
    link syntax and angle brackets. No separate neutraliser is written and values are
    not wrapped in code spans (the poster would escape the backticks). Bare-URL
    autolinks are not defeated by it; this stage behaves like every other step there, and the plan does not promise "no links". Architecture findings do not set `Finding.citation_markdown` (the poster appends it unescaped, trusting `render_citation`); rule quotes, inferred-rule evidence and diff-line quotes go in `message`, which is escaped, and a test pins that.
18. **Admin is instance-wide.** An Admin can write any repo's rule, as for Memory
    entries today (ADR-0004 RBAC is open); recorded as accepted risk.

## Spec amendments this plan requires

The plan follows the spec except in these places. Each is small, and each should be
applied to `spec-architecture-review.md` when the plan is accepted.

- Boundary matching is **segment-aware**, and a rule fires if the resolved path **or**
  the raw specifier matches.
- Imports are persisted for **`pr_number = 0` only**.
- The flag list gains **`architecture_review_question_pass_enabled`** and
  **`index_module_imports_enabled`**.
- Open item 1 is **resolved**: `verification` bypasses every `source != "llm"` finding.
- The candidate-generator test path moves to `memory/test_architecture_rule_inference.py`.
- Review-time resolution reads the **base** commit and has **no head fallback**.
- Backend **bulk** approve/reject routes are dropped; the screen's bulk action loops the
  per-row calls.

## Phase 1 — Rules storage, repository and Admin API (spec Unit A)

**Why first:** every later phase reads rules, and the Admin screen (Phase 8) and the
inference job (Phase 7) both write them.

- **Migration `0012`** (`adapter/storage/migrations/versions/0012_architecture_rule.py`,
  patterned on `0011_admin_sso.py`): `architecture_rule` with `org_id`, `repo_id`,
  `team_id` (nullable FKs, same convention as `memory_entry` and `OrgRepoTeamSetting`),
  `kind`, `source`, `status`, the body columns, two nullable integer evidence columns
  for inferred rules, `created_by_user_id` (nullable FK to `admin_user.id`, no cascade,
  mirroring `memory_entry.approved_by_user_id`), approver, timestamps. A unique index on
  `(repo_id, kind, source_pattern, target_pattern)` backs the Phase 7 dedupe; guidance
  rows have null patterns, which Postgres treats as distinct, so duplicate guidance rows
  are possible and harmless.
- **Domain model and Protocol** in `memory/architecture_rule.py`, reusing
  `memory.models.MemoryStatus`.
- **`PostgresArchitectureRuleRepository`** in `adapter/storage/`, patterned on
  `memory_repository.py` (copying, not extracting, the shared lines).
- **`apps/admin_api/architecture_rule_routes.py`**:
  `create_architecture_rule_router(...)` in `memory_routes.py`'s factory shape. Reads
  need a session; writes need `require_admin_role`, CSRF and an audit row through the
  existing `PostgresAuditLogRepository`. Routes: create (authored rules created
  `approved`), list with status, kind and source filters, get, edit, disable, enable,
  delete, and per-row approve and reject for `pending` rows. **No backend bulk
  routes**: the screen's bulk action calls the per-row routes. Registered through a new
  `_include_architecture_rule_routes` beside `_include_memory_routes` in
  `apps/admin_api/main.py`.
- **Request models** (pydantic, extra fields forbidden) accept only kind, patterns or
  text, and the scope `repo_id`. They never accept `status`, `source`,
  `created_by_user_id`, approver, `org_id` or `team_id`. Edit cannot change status. A
  non-existent `repo_id` and a unique-index collision map to 400 and 409, mirroring how
  Memory maps `MemoryStoreError` to 400, never a 500. Patterns are trimmed and
  normalised; guidance text is capped at 2,000 characters.
- **Audit rows** carry rule id, acting user and, for guidance edits, before and after
  text. Logs never carry rule bodies.

**Tests:** *Integration*: storage against real Postgres (`@pytest.mark.integration`) for
create, status transitions, uniqueness, FK behaviour; routes against the admin app for
US-A13 (create, validate, disable, re-enable, audit row written), US-A14 (Viewer read OK,
write 403, CSRF), the rule-status half of US-A3, and these negative and scoping cases: the
API rejects `org_id`, `team_id` and `status` in the body (mass assignment); a duplicate
rule returns 409; a non-existent `repo_id` returns 400; an invalid `kind` or non-UUID list
filter returns 400; approving or editing a rule in the wrong status is refused; a repo A
rule never appears in a list filtered to repo B; an edit never changes another rule's
scope. A migration test runs the `0012` upgrade and downgrade on a real Postgres. *Unit:* pure validation helpers only.

**Observability & rollback:** audit rows on every write; the existing request telemetry.
Rollback: downgrade drops `architecture_rule` only; nothing reads it until Phase 5, so a revert is safe at any point before then. After Phase 5, turn the flags off and deploy before downgrading `0012`, as for `0013`.

**Acceptance:** an Admin can create, list, edit, disable, enable and delete a rule over
HTTP; a Viewer can only read; every write leaves an audit row; `0012` upgrade and
downgrade both run on a real Postgres.

## Phase 2 — Rust in the indexer (spec Unit B)

**Why second, and why a phase of its own:** `extract_module_imports` (Phase 3) and the
question pass's repo-wide context both need Rust to be an indexed language. Full Rust
chunking and graph definitions go beyond import extraction, but they are the spec's
Unit B: without them a Rust repo would get import checks and no repo context for the LLM
pass. Independent of Phase 1.

- **Dependency:** `tree-sitter-rust` added to `pyproject.toml` and `uv.lock` beside the
  four existing grammars.
- **`indexing/chunk.py`:** `"rust"` in `ChunkLanguage`, `_LANGUAGES`, the `.rs` entry in
  `_EXTENSION_LANGUAGE`, and Rust entries in `_LEAF_TYPES`, `_CONTAINER_TYPES` and
  `_IMPORT_TYPES`.
- **`indexing/graph.py`:** Rust entries in `_DEFINITION_TYPES`, `_CALL_TYPES` and
  `_IMPORT_TYPES` and a `_rust_import_targets` arm in `_import_targets`.
- **Everything that enumerates `ChunkLanguage`** is checked by a repo-wide grep and
  `mypy --strict`. Known: `adapter/storage/context_query.py` casts the stored string, and
  `review/context_symbols.py` takes `ChunkLanguage` with no Rust symbol handling, so Rust
  files give the context builder no symbol extraction there (accepted and recorded). The
  language columns are `String(32)`, so no schema change.
- **Existing tests that change:** `indexing/test_graph.py` (around lines 477 and 487) uses
  `"rust"` as its "unsupported language" example; those cases switch to another
  unsupported value.

**Tests:** *Unit* (pure logic, ADR-0005): `indexing/test_rust.py` for chunking and graph
extraction on fixtures under `indexing/testdata/` (nested modules, `impl` blocks,
`pub use`, an unparseable file). *Integration:* an indexing run over a small Rust fixture
repo into real Postgres proves chunks, graph nodes and embeddings land.

**Observability & rollback:** the indexing job's existing counters and logs now include
Rust files. Rollback: revert the commit; Rust files already indexed stop refreshing and
other languages are untouched.

**Acceptance:** a Rust fixture repo indexes end to end; `mypy --strict` and `ruff` are
clean; every existing indexing test passes unmodified except the two `test_graph.py` cases
named above.

## Phase 3 — `extract_module_imports` for five languages (spec Unit C)

**Why third:** both the review-time boundary check (Phase 5) and the persisted import
data (Phase 4) depend on this one pure function. It is the riskiest logic in the plan, so
it lands before anything uses it.

- **`indexing/module_imports.py`:** `extract_module_imports(content, language, file_path,
  repo_paths, manifests) -> tuple[ModuleImport, ...]`; `ModuleImport` is frozen
  (`raw_specifier`, `resolved_path | None`, `line`). One small handler per language on the
  grammar and node-type tables of `indexing/chunk.py` and `indexing/graph.py`, with no
  second parser setup.
- **Hostile-input limits** (it runs on PR-author files at review time and index time): a
  content size ceiling, an iterative walk (no Python recursion on nested syntax), a parse deadline. tree-sitter 0.27 has no `timeout_micros`; the deadline is enforced by parsing through a read callback with `progress_callback` that returns `False` once a monotonic deadline passes (a plain `parse(bytes)` cannot be interrupted), because `asyncio.to_thread` alone cannot cancel a runaway parse and the thread would keep burning CPU. Callers also run extraction off the event loop (`asyncio.to_thread`) so a slow parse cannot stall the Worker. No separate per-file import cap is added: the size ceiling already bounds the import count. A file that breaches a
  limit or fails to parse yields a typed error the caller logs, counts and skips; it never
  raises into an index or review job.
- **Resolution is pure path arithmetic** against the `repo_paths` set: no filesystem
  access, and a `..` above the repo root yields unresolved (raw).
- **Resolution rules** per language: Python (dotted to path, relative imports from the
  importing file); TypeScript/TSX (relative by path arithmetic, bare specifiers raw,
  `import type`, re-exports, dynamic `import()`); PHP (namespace to path through a PSR-4
  map); Go (import path with the `go.mod` module prefix stripped, grouped blocks,
  aliases); Rust (`crate::`, `self::`, `super::`, nested `use` trees, `pub use`; workspace
  crates raw).
- **Manifest parsing** (`composer.json`, `go.mod`, `Cargo.toml`) is a separate small pure
  helper: `json.loads` and `tomllib` only, with a size and nesting cap; a missing or
  malformed manifest means "no map", so imports stay raw. A degenerate PSR-4 map such as an
  empty-string prefix is ignored.
- **`UnsupportedLanguageError`** for languages outside the five; callers skip and count.
- **Per-language validation** on one real open-source repo per language, recorded in the
  PR description as the resolved versus raw rate (evidence for spec open item 2); no
  tooling is built for it.

**Tests:** *Unit* only (pure logic): `indexing/test_module_imports.py`, table-driven per
language for every import form above, asserting raw specifier, resolved path and line;
plus malformed and empty files; a missing or malformed manifest; a manifest over its size
or nesting cap; a degenerate empty-prefix PSR-4 map; empty `repo_paths` (everything raw);
a file over the size ceiling; deeply nested input; a parse-timeout breach; a Rust workspace-crate import across a crate boundary stays raw; and `..` above the root. Reaching a real finding is proven in Phase 5.

**Observability & rollback:** the function emits no telemetry itself; its callers count
imports and skips (Phases 4 and 5). Rollback: revert the commit.

**Acceptance:** every import form passes for all five languages; limit, timeout and
failure cases return typed errors, never exceptions out of a job; the real-repo resolution
rates are recorded; the module has zero infra imports.

## Phase 4 — Persist imports at index time (spec Unit D)

**Why fourth:** inference (Phase 7) needs a repo-wide import view, and the stored graph has
none. Starting early lets data accumulate.

- **Migration `0013`** (`0013_index_module_import.py`): `index_module_import` keyed
  `(repo_id, pr_number, file_path)` with `raw_specifier`, `resolved_path` (nullable),
  `line`; an index on `(repo_id, pr_number, file_path)` so the delete-then-insert does not
  scan, and an index for the two Phase 7 aggregations; `ondelete=CASCADE` from `repo`.
- **`IndexRepository.upsert_file` gains `module_imports: Sequence[ModuleImport] = ()`**, an
  **optional** parameter so no caller breaks. It is written in the same transaction as
  chunks and graph rows with the same delete-then-insert, and `delete_file` removes the
  file's rows. Imports are written only when `pr_number == 0`. Implemented in
  `adapter/storage/indexing_repository.py`; called from `indexing/pipeline.py`. Every
  implementer and caller found by grep is updated here, at least: `indexing/test_pipeline.py`,
  `indexing/test_pipeline_telemetry.py`, `adapter/storage/test_indexing_repository.py`,
  `adapter/storage/test_context_query.py`, `review/test_review_job.py`,
  `review/test_context_builder_step.py`, `apps/worker/test_dispatch.py`,
  `apps/worker/test_model_routing_integration.py`.
- **Failure isolation and kill switch:** an extraction error, timeout or limit breach for
  one file logs, counts and continues; it never fails `upsert_file` or the index job.
  `index_module_imports_enabled` (default `True`) turns extraction and writes off entirely.
- **Observability catalog (this phase's rows):** `docs/specs/spec-observability.md` gains
  `indexing.module_imports_total{language, resolved}` and
  `indexing.module_imports_skipped_total{reason}` (reasons: `unsupported_language`, `size`,
  `parse_failure`, `parse_timeout`). Added in this phase, not later, since the counters ship now. The names are first checked against `spec-indexing.md`'s metric naming, since `spec-observability.md` defers indexing metrics to it.
- **Cleanup:** import rows are default-branch only, so PR-scoped cleanup does not apply; a
  test confirms the repo-cascade and `delete_file` paths remove them.

**Tests:** *Integration* against real Postgres (`adapter/storage/test_indexing_repository.py`):
idempotent re-upsert, an import removed on re-index, a deleted file's rows removed,
atomicity with chunk and graph writes, no rows for a PR-scoped job, repo-cascade delete.
*Unit:* the pipeline test that a file's imports are passed with its chunks and that a removed
file calls `delete_file` (fake `IndexRepository`); an unsupported-language file gives no rows
and no error; an extraction failure leaves the file's chunks and graph written; the flag off
writes nothing. A migration test runs the `0013` upgrade and downgrade on a real Postgres (the downgrade-while-writing hazard is covered by the operations runbook, not a test). Existing indexing integration tests pass unmodified apart from fakes.

**Observability & rollback:** the counters above plus one log line per job with imports
written. Rollback order matters: set `index_module_imports_enabled=false` and deploy first,
**then** run the `0013` downgrade; downgrading while the new Worker still writes fails every
index job. Rows are derived data a full re-index recreates.

**Acceptance:** after indexing a fixture repo in each of the five languages
`index_module_import` holds the expected default-branch rows; re-indexing replaces them and
deleting removes them; extraction failure never fails the index job; `0013` upgrade and
downgrade both run.

## Phase 5 — Boundary check, finding shape and step wiring (spec Unit E)

**Why fifth:** the deterministic half of the stage is useful before the LLM pass exists, and
it is the first phase where a user-written rule changes a real review.

- **`findings/models.py`:** `Finding.category` gains `"architecture"`; `Finding.source` gains
  `"architecture_rule"`. `review/_telemetry.py`'s `category_label` docstring ("closed set
  smell/spec/none") is updated. Consumers of `source` were checked; none enumerate it.
  `verification` forwards every `source != "llm"` finding unchanged, so boundary findings
  need no exemption.
- **`ingestion/diff.py`:** `commentable_lines` includes context lines (confirmed), so add a
  public `added_lines(diff)` helper beside it that imports the module's own `_HUNK_RE`. No
  third copy of the pattern (`review/commit_slices.py` already holds one).
- **`review/architecture_boundary.py` (pure):** match an added import against an approved
  `boundary` rule. `source` is a file-path prefix; `target` matches by prefix of the import's
  `resolved_path` **or** `raw_specifier`. Both compare **by path segment** after
  normalisation (`./`, doubled separators, trailing slash), so `adapter/` does not match
  `adapter_utils/` and `httpx` does not match `httpx_foo`.
- **`review/architecture_review.py`:** `ArchitectureReviewStep` following `review/spec_review.py`
  (mirrored input model, internal `asyncio.timeout` below the registry timeout,
  log-and-degrade, redaction). This phase runs only the boundary half: read approved rules for
  the job's repo through `ArchitectureRuleReader`; resolve per assumption 13; call
  `extract_module_imports` directly (off the event loop); keep imports on lines `added_lines`
  reports; emit findings. Binary, non-UTF-8, oversize and deleted files, and files beyond the
  200-file cap, are skipped and counted.
- **Text safety** per assumption 17: no new neutraliser; a test pins that an architecture
  finding is rendered through `adapter/github/posting.py`'s `_finding_body`, which applies
  `escape_markdown`. An inferred rule's finding says it is inferred.
- **Composition root:** `ArchitectureRuleReader` is implemented by the Phase 1 repository and
  wired in `apps/worker/main.py`.
- **Config and pipeline wiring, mirroring `spec_review`:** `architecture_review_enabled` on
  `StepEnablement` and its `as_mapping()` key; `architecture_review_step_timeout_seconds` (60)
  on `StepTimeouts` and its mapping; `architecture_review_internal_timeout_seconds` (45) on
  `WorkerSettings` with the same validators `spec_review`'s internal timeout has;
  `architecture_review_can_produce_value`; the step inserted between `spec_review` and
  `verification` in `resolve_review_pipeline_depends_on`; `spec_review`'s forwarded `spec` field
  passed through untouched.
- **Stuck-job threshold:** `WorkerSettings`' validator sums eight timeout fields; the new field is
  added to that sum (635 becomes 695) and the default rises from 660 to 720. Edits, by name:
  `apps/worker/test_settings.py` (the hard-coded 660, and the 630/635 pair becomes 690/695),
  `.env.example` (line ~133), `docker-compose.yml` (line ~277), `docs/reference/operations.md`
  (line ~454, including its stale "575 seconds" sum text), and the comment in `settings.py`
  around lines 231–242. Helm has no schema for this setting; new settings get configmap
  entries or defaults in `charts/review`. All of this lands in this phase, since the step
  cannot start without it.
- **Observability catalog (this phase's rows):** `docs/specs/spec-observability.md` gains,
  with literal names and closed label sets:
  `review.architecture_review.outcome_total{outcome}` (`ran`, `ran_with_zero_rules`,
  `ran_with_rules_no_matches`, `skipped_no_input`, `degraded`);
  `review.architecture_review.degraded_total{reason}` (`rule_store`, `fetch`, `manifest_fetch`,
  `tree_truncated`, `timeout`, `llm_error`, `parse_error`);
  `review.architecture_review.boundary_findings_total`;
  `review.architecture_review.rules_evaluated_total`;
  `review.architecture_review.files_skipped_total{reason}` (`unsupported_language`, `oversize`, `binary_or_non_utf8`, `content_missing`, `deleted`, `over_file_cap`);
  `review.architecture_review.imports_total{language, resolved}` (`resolved` is `true` or `false`; `language` is one of the five); a `review.architecture_review`
  span; `architecture` added to the `category` set on **all five** metrics that close it
  (`review.findings.produced_total`, `review.verification.{judged,rejected,unmatched}_total`,
  `review.findings.count_total`, `review.findings.dropped_by_ceiling_total`);
  and a `review.findings.deduped_total` `kind` value for the smell/architecture merge. The
  rules-evaluated and outcome values are **counter** labels, not span-only attributes, so a
  typo'd prefix is visible at counter level. A truncated base tree is not silent: it counts
  under `degraded_total{reason="tree_truncated"}` and is an alert pair in Phase 9. The US13
  drift guard checks the dashboard JSON, not the catalog document, so Phase 5 and each later
  phase add a checklist item to diff the catalog against the registered metrics by hand.

**Tests:** *Integration* (`respx` GitHub fixtures, no LLM): US-A1, US-A2 (a pre-existing import,
an unrelated edit, and a context line in a hunk are not flagged), US-A3 (approved applies; pending, rejected and disabled do not; a re-enabled rule applies again), US-A17 (a finding per language for an in-repo and for an external
target; an unsupported-language file skipped), US-A11 (rule-store error, fetch failure and
truncated tree degrade and the job succeeds), **US-A12 in `review/test_review_job.py`** (flag
off, output identical), US-A15's "finding says inferred", and the negative cases: a repo A
rule never applies to a repo B review; an oversize blob, a binary or non-UTF-8 file, and a file
deleted in the PR are skipped and counted; a manifest absent from the base tree, over its size
cap, or timing out leaves imports raw; more than three manifests are ignored; `base_sha`
`None` leaves imports raw with no head fallback; a file added in the PR resolves through the
diff's added paths; either `resolved_path` or `raw_specifier` matching fires the rule; a PR
with more than 200 supported files fetches 200 and counts the rest; a hostile specifier or path in a boundary finding is rendered through `_finding_body` and `escape_markdown`, and no architecture finding sets `citation_markdown`. In
`review/test_architecture_review_step.py` and `review/test_architecture_review_languages.py`.
*Unit:* the pure matcher including `review/` versus `review_extra/`, `httpx` versus
`httpx_foo`, source equal to target, and `./` and doubled-separator variants
(`review/test_architecture_boundary.py`); the `depends_on` combinations including the new step;
settings tests that a threshold below the new chain fails validation and that the internal
timeout validators hold. `review/test_step_boundaries.py` passes unmodified.

**Observability & rollback:** the catalog rows above; a `warning` on degradation with the error
type only. Rollback: `architecture_review_enabled=false` and restart (no migration); behaviour
is then byte-identical to the shipped pipeline.

**Acceptance:** with one approved rule and a PR that adds a violating import, the review posts
exactly one rule-quoting finding in each of the five languages; with the flag off, or with only
pending or rejected rules, nothing changes; the Worker boots with default settings and the new
step; the catalog rows are merged.

## Phase 6 — Question pass (spec Unit F)

**Why sixth:** it needs the step (Phase 5) and rules (Phase 1), and its prompt-quality risk is
best taken after the deterministic half works.

- **Fixed question set and prompt builder** in `review/architecture_review.py`: the seven
  symptom questions as a module constant, an "introduced or worsened only" instruction, and
  delimited, size-capped sections for approved `guidance` rules and the `context_bundle`.
  `render_spec_section` is built for a resolved spec and hard-codes its label, so it does not fit guidance rules or the context bundle: the step has its own small labelled-fence helper that reuses `INERT_REFERENCE_DATA_FRAMING` and `MAX_SPEC_CHARS` from `review/spec_resolution.py`, and `TextRedactor` and `redact_findings` from `findings/redact.py`. `spec_review.py` and `spec_resolution.py` are not edited.
- **One LLM Gateway completion**, structurally separate from `review_generation`'s, wired as
  `spec_review` is, reusing `llm_timeout_seconds`.
- **Evidence filter (pure):** every finding must cite a context item id that is in the bundle, an
  approved rule id, or a quoted diff line; otherwise it is dropped and counted. Severity is capped
  at `medium`, default `low`; `source="llm"`, `category="architecture"`, `context_ref_ids` set
  from the citations. Posted text relies on `escape_markdown` (assumption 17).
- **Independent degradation:** a failed or timed-out LLM pass keeps the boundary findings already
  produced.
- **`architecture_review_question_pass_enabled`** (default `True`) on `StepEnablement`; off means
  no LLM call and boundary findings only.
- **Catalog rows (this phase):** `review.architecture_review.question_pass_total{outcome}`
  (`findings`, `none_returned`, `all_dropped`, `error`) and `.dropped_no_evidence_total`, added to
  `spec-observability.md`.

**Tests:** *Integration* with recorded cassettes: US-A4, US-A5, US-A6 (unsupported and unknown-id
findings dropped and counted), US-A7, US-A9 (LLM findings judged, rule findings bypass, in
`review/test_verification_step.py`), **US-A8** (a dismissed architecture finding is suppressed by
the existing similarity path, in `review/test_verification_step.py`), US-A11 (timeout and bad JSON
keep boundary findings), US-A16 (injection text confined, cap enforced, secret redacted), and: the question-pass flag off makes no LLM call; guidance rules from repo A never appear in repo B's prompt; at most 20 rules enter the prompt; an LLM finding is rendered through `_finding_body`; zero
findings from the model is a normal outcome. In `review/test_architecture_review_step.py`. *Unit:*
the evidence filter (`review/test_architecture_evidence.py`). Prompt quality is not provable from a
cassette; Phase 9's release gate covers it.

**Observability & rollback:** the catalog rows above; the LLM call goes through `llm_telemetry`.
Rollback: turn off the question-pass flag; revert the commit as the last resort.

**Acceptance:** the listed stories pass against cassettes; a response with no evidence produces no
posted finding; with the question-pass flag off the step makes no LLM call.

## Phase 7 — Rule inference job (spec Unit G)

**Why seventh:** it needs rules (Phase 1) and persisted imports (Phase 4), and it is the riskiest
product behaviour (a bad heuristic floods the approval queue), so it comes after the rest of the
stage is proven.

- **First task, before anything else:** confirm an index on `job_queue (job_type, repo_id,
  created_at)` exists or add it; confirm the advisory-lock approach of assumption 3.
- **`JobType.ARCHITECTURE_RULE_INFERENCE`** in `adapter/storage/models.py`.
- **`adapter/storage/queue.py` (changed):** the new `enqueue_if_none_within(...)` method
  (assumption 3), with telemetry only on insert.
- **Pure candidate generator** in `memory/architecture_rule_inference.py`: from aggregated
  per-package import counts, produce "A must not import B" (A has at least the minimum files, no
  file in A imports B, B imports A somewhere) and "A must not import external root X" (no file in A
  imports X while at least the minimum number of files elsewhere, and at least half of the other
  qualifying packages, do), ranked by evidence, capped per run.
  Constants fixed in code (5 files, 20 proposals).
- **Aggregation Protocol** defined at the consumer in `memory/`, implemented in `adapter/storage/`,
  reading only the target repo's `pr_number = 0` rows, with a statement timeout.
- **Job runner** `run_architecture_rule_inference_job` in `memory/`, wired through a small
  dependency bundle like `MemoryReactionPollJobDependencies`; it follows `memory/reaction_poll.py`'s
  `_fatal_on_error` pattern by importing it from there (both stay inside `memory/`); `dispatch.py`
  gains a fourth branch and a typed `ArchitectureRuleInferenceJobFailedError` caught like the other
  three, and receives the queue handle for the enqueue (assumption 2).
- **Writes:** proposals are `pending`, `source=inferred`, evidence stored; a pair that has a rule in
  any status is skipped (backed by the Phase 1 unique index); all or nothing per run.
- **Flag:** `architecture_rule_inference_enabled` on `WorkerSettings`, default `True`. If
  `index_module_imports_enabled` is false the job reports `skipped_imports_disabled` and writes
  nothing, so stale import rows never feed a proposal.
- **Catalog rows (this phase):** `review.architecture_rule_inference.runs_total{outcome}`
  (`proposed`, `no_candidates`, `all_existing`, `skipped_no_data`, `skipped_low_coverage`, `skipped_imports_disabled`,
  `failed`), `…proposals_total`, and `review.architecture_rule_inference.enqueue_total{outcome}`
  (`enqueued`, `skipped_interval`, `error`), the last emitted by `dispatch.py`; plus a log line with
  the number of pending inferred rules left after a run.

**Tests:** *Integration* against real Postgres (`apps/worker/test_architecture_rule_inference.py`):
US-A15 (a pending inferred rule is created with evidence and has no effect on a review until
approved; flag off creates nothing), US-A21 (a pair with a rejected, approved or disabled rule is
not re-proposed; the cap is respected; a failure writes nothing), inference reads only the target
repo and only `pr_number = 0`, `skipped_no_data`, `skipped_imports_disabled`; **two concurrent
enqueues on real concurrent sessions create one job** (`skipped_interval`); the new job type persists; a `FAILED` run does not block the next enqueue; the aggregation statement timeout is honoured and the job fails cleanly. *Dispatch-level* (`apps/worker/test_dispatch.py`): an enqueue follows a successful
default-branch `INDEX` job, none follows a failed or PR-scoped one, an enqueue error does not fail
the `INDEX` job, and `ArchitectureRuleInferenceJobFailedError` is caught like the other three.
*Unit:* the generator including exactly the minimum file count, one reverse import, no reverse
import, external root (`memory/test_architecture_rule_inference.py`).

**Observability & rollback:** the catalog rows above. Rollback: `architecture_rule_inference_enabled=false`;
proposals already created stay `pending` and harmless and can be removed in the Admin screen or by
`DELETE FROM architecture_rule WHERE source='inferred' AND status='pending'`, documented as an
operations runbook step with a verification query.

**Acceptance:** on an indexed fixture repo with a real layering, the job creates the expected pending
proposals once, never recreates a rule in any status, never exceeds the cap, never double-enqueues,
and no review reads a pending rule.

## Phase 8 — Admin screen (spec Unit H)

**Why eighth:** the API (Phase 1) and the inference data (Phase 7) it displays must exist; the screen
is a copy of an established pattern.

- **First task:** confirm assumption 4 (the scope picker from `getConfig()`); if the config tree does
  not list repos usably, add the smallest read endpoint needed.
- **`screens/ArchitectureRules.tsx`**, modelled on `screens/MemoryQueue.tsx`: status filter, table
  with kind, patterns or text, scope, status and source badges, pending inferred rules first with
  per-row evidence counts, selection-based bulk approve and reject that loop the per-row calls (no
  "approve all" without a selection), an "Add rule" form in a card with per-kind fields, a character
  count against the cap, inline errors with focus on the first invalid field, delete with
  confirmation. Every write control is hidden for a Viewer via `useAuth().isAdmin`. Rule text and
  patterns are rendered as text only, never through `dangerouslySetInnerHTML` or an `href`.
- **API client:** typed functions in `api/endpoints.ts` and types in `api/types.ts` beside the memory
  ones.
- **Routing and navigation:** `/architecture-rules` wrapped in `ProtectedRoute` in `App.tsx`; a
  `NavLink` in `components/Layout.tsx` next to "Memory review".
- **Styling:** `ds-button`, `ds-input`, `ds-select`, `ds-card`, `ds-badge` and theme values from
  `src/index.css` only, per `AGENTS.md`; status is never conveyed by colour alone; loading, empty,
  error and permission-denied states reuse `StateViews`.

**Tests:** *Component* (`ArchitectureRules.test.tsx`, vitest and RTL with the API mocked, as
`MemoryQueue.test.tsx` does): US-A18 (including the expired-session redirect), US-A19, US-A20, **plus a `vitest-axe` assertion** on the list,
the form and the confirmation, as `MemoryQueue.test.tsx` has. The API behaviour behind each story is
proven by the Phase 1 and Phase 7 integration tests. *Manual:* one pass against the real API in a
browser (keyboard-only and a Viewer session), recorded in the PR. `Layout.test.tsx` updated for the
new link.

**Observability & rollback:** writes are audit-logged by Phase 1's routes. Rollback: revert the
commit; the API keeps working and rules keep applying.

**Acceptance:** an Admin can create, edit, disable, enable and delete rules and review inferred
proposals entirely in the UI; a Viewer sees the table and no write controls; lint, type-check, the
frontend tests and the axe checks pass.

## Phase 9 — Dedupe, E2E, documentation and rollout (spec Unit I remainder)

**Why last:** it proves the whole stage together and makes it releasable.

- **`findings/merge.py`:** the category-aware smell/architecture dedupe (assumption 11), counted under
  the `review.findings.deduped_total` kind added in Phase 5, with a unit test beside the existing
  merge tests.
- **E2E** in `tests/e2e/test_architecture_review.py` through the Docker Compose stack: a PR adding a
  forbidden import posts the rule finding; a PR with no rules is unchanged; an LLM timeout inside the
  step still posts the ordinary review and any boundary findings.
- **Documentation:** `docs/reference/operations.md` documents the four flags, the new job type, the
  stuck-job minimum, the one-time full re-index that populates `index_module_import` (with a
  verification query), the inferred-rule cleanup runbook step, **Helm users running migrations `0012`
  and `0013` before upgrading, since the chart has no migrate hook**, and the counter pairs to alert on
  (`degraded_total` by reason, `tree_truncated`, inference `failed`, resolved-import rate, rules
  evaluated versus matches); `CHANGELOG.md` entry; `docs/documentation_index.md` (already listed).
- **Owner decisions, proposed not performed:** moving ADR-0017 to Accepted (it depends on ADR-0009,
  itself still Proposed) and applying the spec amendments above. `docs/roadmap.md` is not edited.
- **Release gate (a human task, not a code deliverable):** run the stage on three real PRs from
  different languages, record false positives, and use them to confirm or change the severity default,
  the question wording and the default-on flags before release.

**Tests:** *E2E* (few) as above; *Unit* for the dedupe; *Integration* for US-A10 in
`review/test_output_v2.py` (a smell and an architecture finding on one line post one comment); the full
existing integration suite with all flags off and unmodified.

**Observability & rollback:** the counters and spans from Phases 4–7 and their catalog rows are the
signals; alerts and dashboards are not in this repo, so the operations reference names the pairs to
alert on. Rollback: all four flags off, restart; migrations stay applied and inert.

**Acceptance:** every `US-A*` story, including US-A8 and US-A10, has a passing test per the spec's
traceability table (with the amendments above); `mypy --strict`, `ruff` and the frontend checks are
clean; with all flags off the existing integration tests pass unmodified; the release-gate pass is
recorded.

## Security review

- **New inputs and who can trigger them.** Rule create, edit, enable, disable, approve, reject and
  delete routes (Admin session, CSRF, `require_admin_role`); rule read routes (any signed-in session).
  The review step is triggered by the existing webhook path; the inference job by the Worker after an
  index job. No new unauthenticated endpoint.
- **Hostile files.** The import extractor runs on PR-author files at index and review time with a
  content ceiling, an iterative walk, a progress-callback parse deadline, off-loop execution, typed
  errors instead of exceptions, and never fails the surrounding job (Phases 3 and 4). Manifests are
  parsed with `json.loads` and `tomllib` under size and nesting caps.
- **Evasion and steering.** Resolution is path arithmetic against an in-memory set, with no filesystem
  access, and `..` above the root is unresolved. Matching is segment-aware, normalised, and fires on
  **either** the resolved path or the raw specifier, so an author-added file cannot flip an import away
  from a rule. Manifests and the path set come from the base commit plus the diff's added paths. **Residual
  risk (assumption 13):** `base_sha` comes from the webhook payload, so a same-repo author with write
  access can retarget a PR to a branch they control and choose its manifests; fork authors cannot. Boundary
  rules only add findings, so this cannot hide any other step's finding.
- **Prompt injection and posted text.** Guidance text and code in the context bundle are delimited, labelled
  as inert data, size-capped, with no tools and no write path. Posted text relies on the existing
  `escape_markdown` at post time (mentions, images, links, angle brackets); bare-URL autolinks are not
  defeated by it and behave as in every other step. Messages pass through `TextRedactor`.
- **Rule text as stored content.** Rendered as text only in the Admin UI (no `dangerouslySetInnerHTML`, no
  `href`), validated and length-capped at the API, never logged; audit rows carry ids and, for guidance
  edits, before and after text.
- **Mass assignment.** Request models forbid extra fields and exclude `status`, `source`,
  `created_by_user_id`, approver, `org_id` and `team_id`.
- **Authorisation and tenancy.** Rules are repo-scoped and every read and write filters by the job's or
  caller's repo (tested in Phases 1, 5 and 7). **Accepted risks:** any signed-in Viewer can list every
  repo's rules, including guidance text, across orgs; an Admin is instance-wide for writes, as for Memory
  entries today (assumption 18). ADR-0004's RBAC question is open. A guidance rule an Admin writes can
  steer the architecture pass to ignore a class of issue; it affects only that pass and every edit is
  audited.
- **Resource exhaustion.** Changed files only, with a 200-file cap, size ceilings and per-call timeouts;
  one base-tree fetch and at most three manifests per PR; a parse deadline; a
  per-run proposal cap; a statement timeout on the aggregation; a lock-protected once-per-interval enqueue
  per repo so one hot repo cannot starve others; at most 20 rules in the prompt; one extra LLM call at
  most.
- **Supply chain.** One new dependency, `tree-sitter-rust`, from the same ecosystem as the four grammars
  already used; it enters `uv.lock` and the existing dependency and vulnerability checks.
- **Inference approval.** A pending rule has no effect until an Admin approves it; bulk approve is
  selection-based, with per-row evidence shown; inference reads only the target repo's default-branch rows
  and is skipped when import persistence is off.
- **Secrets, PII and SQL.** No new credentials. Import specifiers and paths are stored, not code. All
  queries are parameterised; the aggregation takes no user text. Matching is prefix-based with no regex or
  glob, so there is no ReDoS surface.

## Compatibility & rollout

- **Additive schema.** `0012` adds `architecture_rule`; `0013` adds `index_module_import`. `memory_entry`
  and every existing table are untouched. Each downgrade drops only its own table. **Deploy order:**
  migrate first, then Admin API, then Worker. Compose already makes the Worker wait on `migrate`; the Helm
  chart has no migrate job or hook, so Helm users run the migrations as a documented runbook step before
  upgrading. A new Worker against an old schema would fail every index job.
- **One shipped Protocol changes, additively.** `IndexRepository.upsert_file` gains an optional
  `module_imports=()`; the eight test files in Phase 4 are updated; no external contract changes.
- **Enum and literal additions** (`ChunkLanguage`, `Finding.category`, `Finding.source`, `JobType`) are
  additive; no DB column or JSON schema enumerates the finding literals; language columns are `String(32)`;
  the new `JobType` value fits its column. Two existing `indexing/test_graph.py` cases that use `"rust"` as
  "unsupported" change in Phase 2.
- **Worker boot.** The new step timeout raises the summed worst-case chain from 635 to 695, so the default
  stuck-job threshold rises from 660 to 720 in Phase 5, with the named test, `.env.example`, Compose,
  operations and comment edits. An operator who overrode the threshold below 695 fails fast at start-up with
  the existing validator message, which is intended.
- **Existing indexed repos.** `index_module_import` fills only as files are re-indexed and Rust files appear
  on their next change. Until then inference reports `skipped_no_data` and the stage still works from approved
  rules. The operations reference documents the one-time full re-index with a verification query.
- **Default behaviour change.** With no approved rules the boundary check does nothing; the question pass is
  the only default-on behaviour. If the release-gate pass shows noise, that flag's default flips to `False`
  before release rather than weakening requirements.
- **Dependency failure.** A rule-store error, a fetch error, a truncated base tree, a missing manifest or an
  LLM timeout degrades only this step (US-A11), with a `reason`-labelled counter; an extraction failure skips
  only that file; an inference failure fails only its own job; a failed enqueue never fails the `INDEX` job; a
  slow aggregation is bounded by the statement timeout.
- **Rollback.** Flags first. For the indexing pair, set `index_module_imports_enabled=false`, deploy, then
  downgrade `0013` if needed. Likewise turn `architecture_review_enabled` and `architecture_rule_inference_enabled` off and deploy before downgrading `0012`. Then `architecture_review_question_pass_enabled`, `architecture_review_enabled`
  and `architecture_rule_inference_enabled`, restart, no data change; migrations stay applied and inert; a code
  revert is the last resort, in reverse phase order.

**Assumption (inference coverage).** `index_module_import` fills only for files indexed after the
feature ships. The inference job skips (`skipped_low_coverage`, with a log line) unless at least
90% of a repo's indexed supported-language default-branch files (by `index_chunk`) have import rows.
Import-free files lower the share, so it errs towards skipping; the 90% is unvalidated.
