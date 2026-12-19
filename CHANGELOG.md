# Changelog

All notable changes to this project are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/). The project is before 1.0, so any release can change behavior.

## [Unreleased]

### Added

- Architecture review: a new review step checks added imports against per-repo boundary rules (an Admin writes them, or approves rules the platform infers) and asks the model a few architecture questions about the diff. Python, TypeScript/TSX, PHP, Go and Rust are supported. Rules are managed on the new **Architecture rules** page. A smell finding and an architecture finding on one line now post as one comment. New settings: `REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED`, `_ARCHITECTURE_REVIEW_QUESTION_PASS_ENABLED`, `_ARCHITECTURE_RULE_INFERENCE_ENABLED` and `_INDEX_MODULE_IMPORTS_ENABLED`. The default `REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS` rises from 660 to 720; the architecture step's timeout counts toward its minimum only while the stage is enabled, and enabling the stage needs a threshold of at least 695. A deployment pinned at 660 (any value from 635 to 694) still starts: it logs a warning and uses 695; set 720 to silence it. Run migrations `0012` to `0014` before upgrading (Helm users: manually). See `docs/reference/operations.md`. A large `REVIEW_WORKER_LLM_TIMEOUT_SECONDS` no longer stops the worker from starting because of the architecture step: its question-pass budget is cut at startup to fit the step timeout (logged when it is). Rules that inference proposed and an Admin rejected can no longer be deleted (the rejection is what stops them being proposed again).
- **Upgrade notes (architecture review):** run migrations `0012` to `0014` first. A deployment with `REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS=660` starts with a warning and an effective 695; set 720 to silence it. `REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS` must be at least 2 seconds below `REVIEW_WORKER_ARCHITECTURE_REVIEW_STEP_TIMEOUT_SECONDS` (defaults 20 and 60).
- The first admin, created from the bootstrap username and password in `.env`, must choose a new password at first sign-in. Until then the API rejects every other route. Set `REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_FORCE_PASSWORD_CHANGE=false` to turn this off.
- The sign-in screen tells a first-time user where the bootstrap credentials are.
- SSO is set up in the Admin UI (**SSO** page): issuer, client ID, client secret (encrypted in Postgres), scopes, allowed email domain and an on/off switch, with a **Test connection** check. See `docs/reference/sso.md`.
- Admins can invite people by email with a role. A person with a verified email in the allowed domain can register as a Viewer. Admins can set a user's email so an existing local user links to SSO.
- New operator settings: `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY`, `REVIEW_ADMIN_API_PUBLIC_BASE_URL` and `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK`. The Helm chart has the matching `adminApi.oidc.encryptionKey`, `publicBaseUrl` and `allowPrivateNetwork` values.

### Changed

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
