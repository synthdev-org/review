# Plan: Admin SSO — Admin-UI configuration, invitations and email-domain registration

**Status: Implemented-pending-review.** Sequences [`spec-admin-sso.md`](../specs/spec-admin-sso.md)
(units U1–U5) and [ADR-0015](../adr/0015-oidc-client-secret-encrypted-in-postgres.md)
into five phases, built against [`docs/rules/architecture.md`](../rules/architecture.md)
(tag `WKPYNQ`: domain packages have no infra imports, Protocols live at the
consumer, config is parsed once at the composition root, I/O is async with
timeouts) and [`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`:
every user story maps to an integration test; DB tests use real Postgres via
`testcontainers`; unit tests only for pure logic). A plan decides nothing: every
product and architecture choice below comes from the spec, the ADR, or the
owner's answers of 2026-12-17.

## Scope

**In scope** — everything in the spec's "In scope": Admin-UI IdP configuration
with an encrypted client secret and Test connection; the allowed email domain;
invitations; registration rules (invitation, then domain, else refused);
binding to the IdP `sub`; `email_verified`; the egress guard on IdP calls;
sign-in metrics and audit; retiring the env-based OIDC settings.

**Out of scope**
- **Admin password reset for SSO-created users.** The owner will do it next as
  its own story (spec Open item 4). Until then an SSO-created user has no
  fallback if SSO is disabled; the bootstrap/local admin still can sign in.
- **"Require SSO", per-organisation IdPs, group-to-role mapping, SCIM, SAML,
  emailed invitations, key-rotation tooling** — spec "Out of scope".
- **Helm chart redesign** beyond replacing the retired OIDC values (Phase 5).

## Assumptions this plan makes (flagged, not decided)

1. **Phases are merged in order 1 → 5**, even though the spec allows U2 and U4
   in parallel. One engineer, one working tree; order is chosen to put the risky
   work early (see Phase 2's real-IdP check and Phase 3).
2. **The SSO nav entry stays hidden until Phase 3 lands**, so an admin cannot
   save a configuration that sign-in does not yet read. Phases 2 and 3 are
   released together.
3. **New domain module `iam/sso.py`** holds the pure logic (email and domain
   normalisation, public-mail denylist, the registration decision) and the
   consumer-defined Protocols (`SsoConfigRepository`, `OidcIdentityRepository`,
   `InvitationRepository`, `SecretCipher`, `SsoRegistrationStore`). `iam/oidc.py`
   keeps the `OIDCProvider` Protocol. This matches how `iam/auth.py` and
   `iam/oidc.py` are split today.
4. **`OIDCIdentity` changes shape** (adds `email` and `email_verified`; the
   username claim is dropped). All users of it are in this repo.
5. **The cipher lives in `adapter/auth/secret_cipher.py`** and uses the
   `cryptography` package already installed through `pyjwt[crypto]`; no new
   dependency.
6. **Registration is one store method** (`SsoRegistrationStore.register_*`) that
   writes user, identity and invitation status in one transaction, the same
   "transaction-boundary concern no shared Protocol covers" precedent
   `apps/admin_api/bootstrap.py` documents.
7. **Multi-origin egress (recommended option, taken because the owner said
   "fix the issues" without choosing; override if wrong).** `GuardedTransport`
   is bound to one origin, but OIDC reaches the issuer, `token_endpoint` and
   `jwks_uri`, which can be different hosts. This plan extends
   `adapter/egress` with a multi-origin mode, decided in a new **ADR-0016**
   written and accepted at the start of Phase 2 before any code. The
   alternative (one guarded client per origin inside the OIDC adapter) would
   duplicate the validation logic.
8. **A new `docs/plans/` directory** is created for this plan; the repo has no
   plan convention yet.

## Phase 1 — Storage, crypto and pure logic (U1)

**Why first:** every later phase reads or writes these tables, and the nullable
password changes a type the login code already uses.

- **Migration `0011`** (`adapter/storage/migrations/versions/0011_admin_sso.py`,
  patterned on `0010_admin_user_must_change_password.py`): user email (nullable,
  case-insensitive unique), user password nullable, and storage for the SSO
  configuration (single row), linked identities (unique on issuer + `sub`, one
  identity per user) and invitations. Downgrade refuses while a password-less
  user exists, with a clear message.
- **Models:** extend `AdminUserRow` in `adapter/storage/models.py`; add the
  three new row classes next to it.
- **Domain:** `iam/models.py` `User` gains `email: str | None` and
  `password_hash: str | None`; new `iam/sso.py` per assumption 3. Reuse
  `iam.auth.UsernameAlreadyExistsError` for the email-in-use case.
- **Login code that must now tolerate no password:** `apps/admin_api/auth_routes.py`
  `_login` treats `password_hash is None` like an unknown user, paying
  `Argon2PasswordHasher.verify_dummy`, so timing stays equal (spec US-S10).
- **Adapters:** `adapter/storage/iam.py` gains three repositories using the
  existing `run_in_session` pattern, and `PostgresUserRepository` gains
  `set_email`. `adapter/auth/secret_cipher.py` implements `SecretCipher`
  (AES-256-GCM, random 96-bit nonce stored with the ciphertext).
- **Settings:** `AdminAPISettings` gains `oidc_encryption_key: SecretStr | None`,
  `public_base_url`, `oidc_allow_private_network`; the key is decoded and
  length-checked once in `apps/admin_api/main.py`. Old `oidc_*` fields stay until
  Phase 3.

**Tests:** *Unit* (pure, ADR-0005): normalisation, denylist, registration
decision table, cipher round trip and tamper rejection. *Integration*
(`testcontainers` Postgres): each repository, the unique-index races, the
migration up and down on a database with existing users
(`adapter/storage/test_migrations.py`), and the full existing login and
bootstrap suites run unmodified (spec scenario 19).

**Observability & rollback:** no runtime behaviour change; rollback is the
migration downgrade. A cipher failure logs at ERROR without the key or the
ciphertext.

**Acceptance:** spec U1 "Done when": migration up/down passes on a populated
database, repository and cipher tests pass, and every existing login and
bootstrap test passes unmodified.

## Phase 2 — SSO configuration API and page (U2)

**Why second:** the sign-in rewrite reads this configuration, and this phase
carries the egress-guard risk, so it is exercised against a real IdP before the
login path is touched.

- **ADR-0016 first** (multi-origin egress, assumption 7): the guard accepts a
  set of permitted origins. The issuer origin is permitted up front; the
  `token_endpoint` and `jwks_uri` origins are added only after the discovery
  document is validated, and each is checked against the same address classes.
  Redirects stay refused. Written and accepted before code.
- **Egress:** extend `adapter/egress/transport.py` per ADR-0016 and build the
  OIDC client on it with an `EgressPolicy` that sets
  `allow_private_networks=oidc_allow_private_network` explicitly (the class
  default is `True`, so it must not be left implicit). The transport accepts
  `http` and `https`, so the OIDC adapter adds its own check that the issuer and
  every discovered endpoint are `https` (also when private networks are
  allowed). Response caps: 256 KiB for discovery and token responses, 1 MiB for
  JWKS (a stated assumption; the default cap is 256 KiB). The guard is an
  `httpx2` transport while `GenericOIDCProvider` uses `httpx`, so the provider's
  client is switched to `httpx2` (the library the product-knowledge client
  already uses) as part of this refactor, and `adapter/auth/test_oidc.py` moves
  with it. `GenericOIDCProvider` gets a public `discover()` instead of creating
  a bare client.
- **Provider resolver:** `apps/admin_api/oidc_provider_resolver.py` builds a
  provider from the saved configuration, reuses it while the saved row's `updated_at` is unchanged and is
  cleared on save.
- **Routes:** `apps/admin_api/sso_config_routes.py` (`create_sso_config_router`,
  factory shape of `create_config_router`): get, save, test. Admin-only via
  `require_admin_role`; rate limiting with the existing
  `apps/admin_api/probe_rate_limit.py` `SlidingWindow` (5/min/admin; the
  limiter is per Admin API pod and in memory, as that module documents; the
  existing `ProbeRateLimiter`'s 6 and 30 per minute limits do not match the
  spec's numbers, so the plain window is used on purpose); audit via
  `PostgresAuditLogRepository` (`sso_config_updated`, `sso_test_connection`, no
  secret material); the secret is write-only and a blank value keeps the stored
  one.
- **Frontend:** `src/screens/SsoSettings.tsx`, endpoints and types in `src/api/`,
  route `/sso`, using `ds-*` classes only, modelled on `ProductKnowledgePanel`
  for field-error mapping, disabled reasons and the test-result region. The nav
  link is added in Phase 3 (assumption 2).
- **Real-IdP check (risk front-loading):** with the owner's real IdP, run Test
  connection and Save from this page's backend before Phase 3 starts, recording
  the result in the PR. It proves guard, discovery and JWKS outside the mock's
  assumptions.
- **ADR-0015 and ADR-0016** move to Accepted when this phase merges (ADR-0016
  is accepted before the egress code, as above).

**Tests:** *Integration:* spec scenarios 1, 2, 3, 5, 14 and 18 against a local
mock IdP (discovery, JWKS), plus a mock IdP whose token and JWKS endpoints are
on different hosts and ports than the issuer (allowed), one whose discovery
document names a blocked or `http` endpoint (refused), and adapter tests for
the multi-origin guard, including every refusal path, rate limit, Viewer 403,
missing-key refusal, and the no-secret-anywhere check over responses, logs,
spans and audit. *Unit (component):* the page's loading, saving, success, field
error, unreachable-server, permission-denied and missing-key states, plus axe.

**Observability & rollback:** `review.auth.oidc_test_connection_total{result}`;
audit rows as above; WARNING on refusals. Rollback: the page and routes are
additive and unlinked until Phase 3; reverting leaves local login and the env
settings untouched.

**Acceptance:** spec U2 "Done when": scenarios 1–5, 17 (SSO page) and 18 pass,
the real-IdP Test connection is recorded, ADR-0015 and ADR-0016 are Accepted.

## Phase 3 — Sign-in rewrite (U3)

**Why third:** it needs the tables (Phase 1) and the saved configuration
(Phase 2), and it is the highest-risk unit, so it comes before the lower-risk
invitation UI.

- **Domain:** `iam/oidc.py` `OIDCIdentity` per assumption 4; `iam/sso.py` gets
  the use case `resolve_sso_login(...)` that returns one outcome from the closed
  metric set (spec US-S9), using the pure decision (identity by `sub`, else
  invitation, else allowed domain, else refused) and `email_verified`.
- **Adapters:** `GenericOIDCProvider.complete_login` returns email and
  `email_verified`; `PostgresSsoRegistrationStore` implements the atomic register
  and link operations. `AuthentikProvider` is deleted (spec Open item 2).
- **Routes:** `apps/admin_api/oidc_routes.py` resolves the provider per request
  from the resolver, maps outcomes to `/login?error=sso_failed` or
  `/login?error=not_invited`, issues the session through the existing
  `issue_session`, records audit and increments
  `review.auth.oidc_login_total{outcome}`. The callback gets a 10/min/IP
  `SlidingWindow`.
- **Retire env settings:** remove `oidc_*` from `AdminAPISettings`,
  `_build_oidc_provider` and the settings validator in `apps/admin_api/main.py`;
  detect the old variables once at start-up and log one WARNING.
  `GET /api/v1/auth/oidc/config` now reports the database state.
- **Frontend:** `Login.tsx` shows the two messages; the Layout gets the admin-only
  **Single sign-on** nav link (assumption 2).
- **Existing tests updated, not deleted:** `adapter/auth/test_oidc.py` and
  `apps/admin_api/test_oidc_routes.py` are rewritten to the new identity shape
  and keep every protocol-hygiene assertion (state, nonce, signature, issuer,
  audience, expiry, algorithms).

**Tests:** *Unit:* decision table for every outcome. *Integration:* spec scenarios
4, 6, 8, 9, 10, 12, 13, 16 (E2E in Compose against a stub IdP) and 20, and
scenario 19's env-ignored warning; concurrent callbacks on one invitation
produce one user. *Manual pre-ship gate:* scenario 15, a full sign-in against a
real IdP, recorded in the PR.

**Observability & rollback:** the outcome counter, one audit row per callback,
WARNING logs with outcome only. Rollback: revert the release and run the `0011`
downgrade only if no password-less user exists; local login is unaffected
throughout, so an operator is never locked out.

**Acceptance:** spec U3 "Done when" (scenarios 4, 6, 8–10, 12, 13, 16, 20 pass,
scenario 15 recorded, env-ignore warning verified).

## Phase 4 — Invitations and user email (U4)

**Why fourth:** needs only the tables and the Phase 3 sign-in to be useful end to
end; its UI is low risk.

- **Routes:** `apps/admin_api/invitation_routes.py` (create, list, revoke),
  admin-only, audited (`invitation_created`, `invitation_revoked`); re-invite
  revokes the earlier pending one in the same transaction; 409 for an email
  already on an active account; the 500-pending cap and the 7-day expiry; an
  invitation is void when its sender is no longer an active admin.
  `apps/admin_api/user_routes.py` gains `PATCH /api/v1/users/{id}/email`.
- **Frontend:** `src/screens/UserInvite.tsx` (route `/users/invite`), an
  **Invitations** section and an email field on `src/screens/Users.tsx`, built
  from the same `ds-*` classes and the `UserCreate.tsx` form shape. The success
  notice says no email was sent.

**Tests:** *Integration:* scenarios 7 and 11 (`test_invitation_routes.py`,
`test_user_routes.py`). *Unit (component):* invite page, invitations list
(pending/expired/revoked/empty), email editing, server-unreachable state, axe.

**Observability & rollback:** audit rows for each action; rollback by revert,
leaving existing invitations inert.

**Acceptance:** spec U4 "Done when": scenarios 7 and 11 pass and the component
tests pass.

## Phase 5 — Documentation and operations (U5)

**Why last:** it documents behaviour that must already exist and removes the
retired settings from deployment files.

- Admin guide for SSO setup and linking caveats (new `docs/reference/sso.md`,
  next to the existing reference docs, indexed in `docs/documentation_index.md`); README sign-in section; CHANGELOG
  entry under Unreleased.
- `.env.example`, `docker-compose.yml` (the `REVIEW_ADMIN_API_OIDC_*` block at
  line 196), `charts/review/values.yaml` (the `oidc:` block at line 248),
  `charts/review/templates/configmap.yaml`, `secret.yaml` and
  `deployment-admin-api.yaml` (wherever they consume those values): remove the `oidc` values, add the encryption key, public
  base URL and private-network flag as Secret-backed values;
  `charts/review/test-render.sh` updated.
- Amendment notes at the top of ADR-0010 and in `spec-admin-gui.md` US-A24
  pointing to the new spec; ADR index status.

**Tests:** `helm template` renders with the new values (`test-render.sh`), docs
link check, and one dry run of the guide by following it on a clean Compose
stack, recorded in the PR.

**Observability & rollback:** none new; docs and deployment files only; revert
restores the previous values.

**Acceptance:** spec U5 "Done when".

## Security review

- **New inputs and who can trigger them.** The callback route (anyone, rate
  limited, `state` and PKCE verified, signed login cookie); SSO config, test and
  invitation routes (Admin session plus CSRF, existing `require_admin_role`);
  Test connection makes server-side requests to an admin-supplied URL.
- **SSRF.** All IdP requests, including the test, go through the extended
  `GuardedTransport` (ADR-0016): https only (the OIDC adapter's own check),
  every discovered endpoint validated before use, private, loopback, link-local and metadata
  addresses refused at connection time, redirects not followed to blocked hosts.
  The private-network opt-in is operator-only and instance-wide, never an
  admin-UI setting.
- **Secrets.** The client secret is write-only; AES-256-GCM; decrypted only for
  the token call; absent from DTOs, logs, spans and audit (scenario 14). Missing
  key disables SSO save instead of storing plaintext. The encryption key is a
  required-when-used operator secret.
- **Account takeover.** Binding is to `(issuer, sub)`; registration and linking
  require `email_verified` exactly true; a second `sub` for a linked user is
  refused; SSO never reactivates a deactivated user; auto-registration yields
  Viewer only; an invitation is void when its sender loses admin.
- **Enumeration and timing.** One generic failure message for everything except
  "not invited", which is shown only to a person who proved control of that
  email at the IdP; password-less users pay a dummy hash verification.
- **Resource exhaustion.** Rate limits on callback and test; 500-pending cap;
  discovery, token and JWKS responses size-capped by the guard (caps in
  Phase 2); every call has a timeout. The callback and Test connection
  limiters are per pod, so the effective limit scales with pod count.
- **Injection and PII.** Emails are normalised and stored with parameterised
  queries only; emails appear in audit rows and nowhere in metric attributes.

## Compatibility & rollout

- **Breaking, deliberately:** the `REVIEW_ADMIN_API_OIDC_*` variables stop
  working. Mitigation: one WARNING at start-up, release notes, and local login
  as the way in until an admin configures SSO in the UI. Existing users need an
  email set (Phase 4) or an invitation to sign in by SSO.
- **Schema:** `0011` is additive except the nullable password, which only loosens
  a constraint; code that assumes a password is fixed in Phase 1 before any
  password-less user can exist (none until Phase 3).
- **Order of deployment:** migrate first (Compose and Helm already run it as a
  prerequisite job), then the Admin API. Phases 2 and 3 ship in one release.
- **Dependency failure:** an IdP outage or a bad saved configuration affects SSO
  sign-in only; the provider resolver fails closed (SSO button hidden, 404 on the
  login route) and never blocks local login.
- **Downgrade:** supported while no password-less user exists; otherwise refused
  with instructions.
