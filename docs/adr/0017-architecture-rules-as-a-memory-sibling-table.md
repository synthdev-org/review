# ADR: Architecture rules are user-authored, live in their own Memory table, and are the primary source for the architecture review stage

## Status

PROPOSED 2026-12-18. Built against
[`docs/rules/architecture.md`](../rules/architecture.md) (tag `WKPYNQ`) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`). Extends
[ADR-0009](0009-memory-entry-schema-and-dismissal-similarity-signal.md),
which is itself still PROPOSED.

## RACI

| Who | Role | RACI |
| --- | --- | --- |
| Andy Beak | Author / sole engineer | R, A |

## Executive Summary

A new architecture review stage needs to know what "correct structure" means
for a repo. Users must be able to state that directly, for example "domain
packages never import `adapter`". This ADR decides that these rules live in
a new `architecture_rule` table inside the Memory bounded context. They are
not a fourth `entry_type` on `memory_entry`. A rule is either written by a
person (active at once, with the author recorded) or proposed by the
platform from the import graph (inactive until a human approves it). Only
active rules are read. Rules are repo-scoped for now.

## Context

The architecture review stage (spec to follow) reports structural problems a
PR introduces or worsens: boundary violations, coupling, hard-to-test code,
and departures from how the repo does things elsewhere. To judge "a
boundary violation" it needs the repo's boundaries. The product decision is:

1. Users write explicit rules directly.
2. Learnings (what users dismissed or accepted) steer the stage, and are the
   primary source.
3. Rules inferred from the import graph are a fallback.
4. Every inferred rule is shown to a human before it changes a review
   (design goal 9: never a silent black box).

What exists today, confirmed from the code:

- `memory_entry` (`adapter/storage/models.py`) stores *captured signals*.
  `posted_finding_comment_id` is a NOT NULL foreign key. `raw_signal_type`
  and `raw_signal_detail` are NOT NULL. A unique constraint covers
  `(posted_finding_comment_id, raw_signal_type, github_comment_id,
  signal_variant)`. `entry_type` is a nullable 32-char string that a human
  sets at approval (ADR-0009 decision 1).
- `memory.models.MemoryEntry` mirrors that shape, and the admin API's
  approve/reject flow is built around it.
- The `org_id` / `repo_id` / `team_id` nullable-FK scoping convention is
  already used by `memory_entry`, `OrgRepoTeamSetting` and
  `ModelRoutingConfig`.
- ADR-0009 only *consumes* `dismissed_finding` entries. `accepted_fix` and
  `correction` entries are stored but nothing reads them.
- Dismissed findings already influence reviews through the repo-scoped
  similarity check (ADR-0009 decision 3). A dismissed architecture finding
  therefore steers the new stage with no change to that mechanism.

## Options considered

**Where an authored rule is stored:**

| Option | Fit with the existing schema | Cost | Verdict |
| --- | --- | --- | --- |
| New `architecture_rule` table in the Memory context | Clean. Own columns, own lifecycle. `memory_entry` untouched | One migration, one admin route set | **Accept** |
| Fourth `entry_type` (`architecture_rule`) on `memory_entry` | Poor. A rule has no posted comment and no raw signal, so it needs dummy values or relaxed NOT NULL constraints on the table that holds the real signal data | Smaller migration now, weaker constraints for every existing row type | Reject |
| A file in the repo (for example `.review/architecture.yml`) | Good for review in PRs, but moves the source of truth out of the admin UI and needs per-repo file fetching | A new ingestion path | Reject for now. May be added later as an import source |

**What a rule looks like:**

| Option | Checkable without an LLM | Expressiveness | Verdict |
| --- | --- | --- | --- |
| Two kinds: `boundary` (structured, checked against the graph) and `guidance` (free text, given to the LLM) | Boundary: yes. Guidance: no | Covers both the objective and the judgment cases | **Accept** |
| Free text only | No | Maximum, but the most objective finding class (dependency direction) would depend on an LLM | Reject |
| Structured only | Yes | Cannot express "prefer composition here" or other judgment rules | Reject |

**Who activates a rule:**

| Option | Matches design goal 9 | Verdict |
| --- | --- | --- |
| User-authored: active on create, author recorded. Inferred: pending until a human approves | Yes. A person who writes a rule has already decided. A machine proposal needs a human | **Accept** |
| Everything starts pending | Yes, but makes a user approve their own rule | Reject |
| Inferred rules apply silently | No | Reject |

## Decision

1. **Rules live in a new `architecture_rule` table in the Memory context.**
   `memory_entry` is not changed. Columns (final names are spec detail):
   id, `org_id` / `repo_id` / `team_id` (nullable FKs, same convention as
   `memory_entry`), `kind` (`boundary` | `guidance`), the rule body (below),
   `source` (`authored` | `inferred`), `status` (the existing
   `pending` / `approved` / `rejected` values), `created_by_user_id`,
   approver and timestamps. Any rule is reversible: an admin can
   disable (reject) and re-enable it, including an inferred rule.
2. **Two kinds of rule.**
   - `boundary`: a source package pattern that must not depend on a target
     package pattern. The stage checks it deterministically against import
     statements extracted from the changed files, with no LLM call. This is
     what makes dependency-direction findings objective. (Amended by
     [`spec-architecture-review.md`](../specs/spec-architecture-review.md):
     the stored graph keeps only imported symbol names, not module paths, so
     it cannot answer package-level questions.)
   - `guidance`: free text, given to the LLM as steering context inside the
     same delimited, redacted, inert-reference-data block `spec_review`
     already uses for untrusted text.
3. **Authored rules are active immediately; inferred rules are not.** An
   authored rule is created with `status=approved` and the author recorded.
   An inferred rule is created `status=pending`, `source=inferred`, and only
   an approved row is ever read. This mirrors ADR-0009's rule that `pending`
   never influences a real review.
4. **Inferred rules need a high bar.** (Inference reads a new
   `index_module_import` table that indexing writes, because the stored graph
   keeps no module paths; see `spec-architecture-review.md`.) The stage proposes a boundary rule
   only when the graph shows the pattern holding in effectively every
   observed case. Findings that rest on an approved inferred rule are marked
   as inferred in the finding itself. The exact threshold is a spec decision.
5. **Rules are repo-scoped in the first version.** `repo_id` is set and
   `org_id` / `team_id` stay null. The columns exist so org- and team-wide
   rules become a pure query-scope change, the same deferral ADR-0009 makes,
   until ADR-0004's open RBAC question is decided.
6. **Dismissal learning is unchanged.** A dismissed architecture finding
   suppresses similar candidates through ADR-0009's existing similarity
   check. Rules and dismissals are two separate inputs.
7. **A new admin API router (the spec defines routes) creates, lists,
   edits, enables and disables rules, and approves or rejects inferred
   ones.** It reuses the existing admin auth, roles and audit log. Writing
   a rule needs the Admin role.

## Consequences

**Easier / positive:**
- `memory_entry` and its signal-capture invariants stay untouched.
- Dependency-direction findings are deterministic and cheap, because they
  are checked against the graph with no LLM.
- Users steer the stage directly. Learnings and inferred rules sit on the
  same human-approved footing.
- No new scoping, status or audit pattern: it reuses the nullable-FK
  scoping, the three-value status and the admin audit log.

**Harder / trade-offs:**
- A new table, migration (`0012`), repository Protocol, and admin router and
  UI screen to maintain.
- "Memory" now holds two different things: captured signals and authored
  rules. They share the bounded context and the status vocabulary but not a
  table. This is a deliberate split.
- Guidance text is repository-owner-authored but still goes to the LLM, so
  it needs the same redaction and "inert data" framing as spec text.
- The first version cannot express org-wide rules.
- A bad authored boundary rule produces false findings. The mitigation is
  that a rule is one click to disable, and findings quote the rule that
  triggered them.
- This ADR depends on ADR-0009, which is still PROPOSED. If ADR-0009
  changes, the `status` vocabulary and scoping convention here must follow.

## Related

- [ADR-0009](0009-memory-entry-schema-and-dismissal-similarity-signal.md): the
  entry schema, approval model and similarity check this builds on.
- [ADR-0004](0004-multi-org-tenancy.md): leaves org-level RBAC open, which is
  why rules are repo-scoped first.
- [ADR-0007](0007-llm-free-indexing-deferred-rag-enrichment.md): precedent
  for preferring deterministic checks over LLM calls.
- [`docs/specs/spec-smell-and-spec-review.md`](../specs/spec-smell-and-spec-review.md):
  the `spec_review` step whose untrusted-text handling and optional-check
  behaviour the architecture stage reuses.
