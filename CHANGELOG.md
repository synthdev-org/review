# Changelog

All notable changes to this project are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/). The project is before 1.0, so any release can change behavior.

## [Unreleased]

### Added

- LLM calls ride out a queueing, best-effort provider such as Feihoa. A `429`, `503` or `409` answer is now retried after the provider's `Retry-After` (or a 5s, 10s, 20s... backoff capped at 60s), one `Idempotency-Key` is sent on every attempt, and a dropped connection is retried. `REVIEW_WORKER_LLM_TIMEOUT_SECONDS` is now the deadline for one call including its waits, so raise it for such a provider. New optional settings: `REVIEW_WORKER_LLM_MAX_CONCURRENCY` (use `1` for Feihoa; the worker then needs step timeouts that fit one call after another and says so at start-up) and `REVIEW_WORKER_LLM_ATTEMPT_TIMEOUT_SECONDS`. Both are also in the Helm values (`worker.llm.maxConcurrency`, `worker.llm.attemptTimeoutSeconds`) and in the local runner. A `429` used to be reported as a malformed response; it is now `LLMRateLimitedError`, and `502`/`504`/`408` count as unreachable. New metric `review.llm.retries_total{reason}`. A model reply whose JSON is wrapped in a code fence, a `<think>` block or a sentence is now accepted by every step (it used to fail the review with a parse error). See `docs/specs/spec-llm-resilience.md`.
- Saving a product-knowledge tool mapping with a write-risk acknowledgement now needs a pinned definition (`422 acknowledgement_requires_pin`). The tool-definition hash no longer normalises JSON keys, and the probe audit row records `mapped_tool_sha256`.
- Architecture review: a new review step checks added imports against per-repo boundary rules (an Admin writes them, or approves rules the platform infers) and asks the model a few architecture questions about the diff. Python, TypeScript/TSX, PHP, Go and Rust are supported. Rules are managed on the new **Architecture rules** page. A smell finding and an architecture finding on one line now post as one comment. New settings: `REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED`, `_ARCHITECTURE_REVIEW_QUESTION_PASS_ENABLED`, `_ARCHITECTURE_RULE_INFERENCE_ENABLED` and `_INDEX_MODULE_IMPORTS_ENABLED`. The default `REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS` rises from 660 to 720; the architecture step's timeout counts toward its minimum only while the stage is enabled, and enabling the stage needs a threshold of at least 695. A deployment pinned at 660 (any value from 635 to 694) still starts: it logs a warning and uses 695; set 720 to silence it. Run migrations `0012` to `0014` before upgrading (Helm users: manually). See `docs/reference/operations.md`. A large `REVIEW_WORKER_LLM_TIMEOUT_SECONDS` no longer stops the worker from starting because of the architecture step: its question-pass budget is cut at startup to fit the step timeout (logged when it is). Rules that inference proposed and an Admin rejected can no longer be deleted (the rejection is what stops them being proposed again).
- Architecture review can use your product-knowledge provider. A new setting, `architecture_use_product_knowledge` (`{"enabled": true}`, default off; platform, org or repo scope), adds the provider's results to the question pass as a labelled, fenced, advisory section. Provider text is redacted, capped and never counts as evidence. It makes no new provider call and sends no data anywhere new. It does nothing when the Context Builder fetched no provider text (no provider, public repo, fork PR, redaction off and so on); the step logs `knowledge gate on but no section` with a reason. A config write of this key (or any other team-scope-unsupported key) at team scope now returns 422 `team_scope_not_supported`. See ADR-0018 and `docs/reference/operations.md`.
- A product-knowledge provider that is not a v1 contract server can be used without a shim. Add `tool_mapping` (`search_tool`, `query_arg`, `top_k_arg`) to the provider setting, or fill the new "tool mapping" section of the provider panel. Review makes one search call with only those arguments and reads a JSON list from `structuredContent` or a text block. There is no fetch call in this mode. **Test connection** and the conformance CLI (`--search-tool`) check it. Streamable HTTP and a bearer token only.
- **Test connection** on the product-knowledge panel can list the provider's tools (one read-only `tools/list`; no tool is called) and propose a `tool_mapping`. The response gains `discovery`; send `discover_tools: true` to ask for it. Tools that look like writes are flagged and never proposed, and nothing is applied or saved until the Admin does it. See ADR-0018.
- A mapped product-knowledge search tool that looks like it changes data is now refused by the server, not only warned about in the UI. Save and **Test connection** return `422 mapped_tool_looks_like_write` (Save checks the tool name; Test connection also checks the tool's description and MCP `readOnlyHint`/`destructiveHint`). The tool is not called. Review jobs check the tool's current `tools/list` entry before every call, so a server that later changes a tool is refused too: the new outcome `write_risk_blocked` is a warning and the review runs without provider text. An Admin can accept the risk with `tool_mapping.acknowledge_write_risk: true` (a checkbox that appears after a refusal); the acknowledgement is audited. Existing saved mappings with a write-like name stay stored but are refused at review time until acknowledged. The outcome label set grows from 19 to 20 values.
- A product-knowledge write-risk acknowledgement now belongs to one tool: `tool_mapping.acknowledged_write_risk_tool` replaces `acknowledge_write_risk` (new in this release, so nothing to migrate). Save and **Test connection** refuse an acknowledgement for another tool with `422 acknowledgement_tool_mismatch`; the Worker ignores one.
- A mapped tool's definition can be pinned. **Test connection** returns `mapped_tool_sha256` (and `definition_sha256` for each discovered tool); the panel pre-fills `tool_mapping.pinned_definition_sha256` and saving pins it. When the live definition no longer matches, review does not call the tool, runs without provider text, and records the new outcome `tool_definition_changed` (warning). It detects change between reviews, not within one session. See ADR-0018 and `docs/reference/operations.md`.
- **Upgrade notes (architecture review):** run migrations `0012` to `0014` first. A deployment with `REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS=660` starts with a warning and an effective 695; set 720 to silence it. `REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS` must be at least 2 seconds below `REVIEW_WORKER_ARCHITECTURE_REVIEW_STEP_TIMEOUT_SECONDS` (defaults 20 and 60).
- The first admin, created from the bootstrap username and password in `.env`, must choose a new password at first sign-in. Until then the API rejects every other route. Set `REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_FORCE_PASSWORD_CHANGE=false` to turn this off.
- The sign-in screen tells a first-time user where the bootstrap credentials are.
- SSO is set up in the Admin UI (**SSO** page): issuer, client ID, client secret (encrypted in Postgres), scopes, allowed email domain and an on/off switch, with a **Test connection** check. See `docs/reference/sso.md`.
- Admins can invite people by email with a role. A person with a verified email in the allowed domain can register as a Viewer. Admins can set a user's email so an existing local user links to SSO.
- New operator settings: `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY`, `REVIEW_ADMIN_API_PUBLIC_BASE_URL` and `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK`. The Helm chart has the matching `adminApi.oidc.encryptionKey`, `publicBaseUrl` and `allowPrivateNetwork` values.

- `DELETE /api/v1/config/{scope}/{key}` removes a setting's override at exactly that scope so the value is inherited again (204; 404 `setting_not_set_at_scope` if it was not set there; 400 and 422 as for `PUT`). It is Admin-only and audited as `config_setting_deleted`. The Admin UI offers it as **Reset to inherited**.
- Admins can change a user's role (`PATCH /api/v1/users/{id}/role`, audited as `user_role_changed`) and reactivate a deactivated user (`POST /api/v1/users/{id}/reactivate`, audited as `user_reactivated`; their old sessions stay revoked). The Users page has both. An Admin cannot demote or deactivate their own account (409 `cannot_change_own_role`, `cannot_deactivate_self`), and no change may remove the last active Admin (409 `last_active_admin`).
- A login refused by the rate limit now returns a `Retry-After` header, and the sign-in screen counts the wait down.
- Admin UI: a "Page not found" screen replaces the silent redirect to the Dashboard for unknown paths. Password fields have a show/hide button.

### Changed

- The Admin UI organization page is split into smaller pages. `/config/organizations/:orgId` now redirects to `/settings`, and the org has tabs for Settings, Product knowledge, Classifier, Repositories and Teams. Each repository and team has its own page (`.../repositories/:repoId`, `.../teams/:teamId`).
- Admin UI redesign. The left navigation is grouped under Review, Configuration and Administration headings. Choices of two to five options are visible radio groups instead of dropdowns (role, severity, memory status filter, architecture rule status and kind, routing stage, classifier mode). Per-scope settings are a list of small forms with a Save button each. Forms validate on blur, tie errors to their fields and move focus to the first error. Error messages say whether the server could not be reached or rejected the request. Reloading a screen keeps the data on screen instead of blanking it.
- SSO sign-in is bound to the provider's account id and needs a verified email. It no longer matches the `preferred_username` claim to a local user name, and it no longer needs the user to exist first.

### Removed

- **Breaking:** the `REVIEW_ADMIN_API_OIDC_PROVIDER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI`, `_ISSUER`, `_AUTHENTIK_BASE_URL`, `_AUTHENTIK_APP_SLUG`, `_SCOPES` and `_USERNAME_CLAIM` variables, and the Helm values `adminApi.oidc.provider`, `clientId`, `redirectUri`, `issuer`, `authentik.*`, `scopes`, `usernameClaim` and `clientSecret`. They are ignored (the Admin API logs a warning). SSO stops working after an upgrade until an admin enters the provider on the SSO page.

## [0.1.0] - 2026-12-16

First release.

### Added

- Review pipeline that reads a pull request and posts review comments.
- Indexing of the repository with AST-aware chunks, embeddings, and a call and import graph.
- Static analysis that runs before any LLM call and gives the review a deterministic base.
- Separate verification step that checks each finding. A model never rates its own output.
- Memory that learns from dismissed findings and developer feedback. A person approves or removes each learning.
- Admin UI with local sign-in and OpenID Connect (OIDC) sign-in.
- Optional product knowledge from a connected knowhow server. Review works fully without it.
- Docker Compose setup for local use.
- Helm chart for Kubernetes. The chart is pre-1.0 and can change.

[Unreleased]: https://github.com/synthdev-org/review/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/synthdev-org/review/releases/tag/v0.1.0
