# Changelog

All notable changes to this project are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/). The project is before 1.0, so any release can change behavior.

## [Unreleased]

### Added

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
