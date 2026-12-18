# Admin SSO — invitations, email-domain registration and Admin-UI configuration PRD

Status: Implemented-pending-review · Owner: Andy Beak (sole engineer/author, per every ADR's RACI) · Last updated: 2026-12-17

This spec amends [`spec-admin-gui.md`](spec-admin-gui.md) US-A24 and
[ADR-0010](../adr/0010-oidc-admin-sign-in-and-fixed-role-split.md). It ports
the design of knowhow's SSO (`knowhow/docs/specs/spec-sso.md`) to review's
single-organisation Admin UI. Storage of the client secret is decided in
[ADR-0015](../adr/0015-oidc-client-secret-encrypted-in-postgres.md).

Verification tags stated before drafting: architecture `WKPYNQ`, testing
`RQPTVE`.

## Problem & Goal

Today SSO works only for a person an admin has already created by hand, and
only if an operator has set seven `REVIEW_ADMIN_API_OIDC_*` environment
variables and restarted the Admin API.

The end user of this PRD is the **platform admin** and, behind them, the
**colleague who needs access** to the Admin UI. What they cannot do today:

- **Set up SSO without the operator.** The admin who owns the IdP relationship
  cannot connect, test or change it; every change is an environment edit and a
  restart.
- **Bring a colleague in without choosing a password for them.** An admin must
  invent an initial password and pass it on out of band (`Add user`), even
  though the colleague already has a company identity.
- **Let a whole company domain in, and nobody else.** There is no way to say
  "anyone at `example.com` may register; others only if I invite them".
- **Trust who signed in.** Users are matched on the `preferred_username` claim
  each time. Anyone who can set that claim at the IdP can become that user
  (ADR-0010, decision 3). Email is not required to be verified.

**Goal:** an admin connects the company IdP in the Admin UI, optionally
restricts self-registration to one email domain, and invites specific people
by email with a role. A person signs in by SSO and lands in the Admin UI with
the right role, with no password handed around. Success is measured by:

- a first-time colleague goes from the login screen to the dashboard in one
  redirect round trip, with no admin action beyond the invitation or the domain
  setting;
- an un-invited person outside the allowed domain never receives an account
  (asserted by integration test, scenario 6);
- no secret value appears in any API response, log, span or audit record
  (asserted by test, scenario 14).

## Scope

### In scope

- **Admin-UI configuration of one IdP:** issuer URL, client ID, client secret
  (write-only, encrypted), scopes, enabled switch, and a **Test connection**
  action. Replaces the env-based OIDC settings.
- **Allowed email domain** setting: one domain that may self-register.
- **Invitations:** an admin invites an email address with a role (Admin or
  Viewer); the invitation is a pending record (no email is sent) with an
  expiry, listable and revocable; consumed at that person's first SSO sign-in.
- **Registration rules** on first SSO sign-in: invitation → invited role;
  else allowed domain → Viewer; else refused.
- **Identity binding to the immutable `sub` claim** in a new `oidc_identity`
  table; linking an existing local user by verified email.
- **`email_verified` required** for every registration or link.
- **Egress guard** on every outbound IdP call, reusing `adapter/egress`.
- **Sign-in metrics by cause** and audit records for every outcome.
- Migration of existing env-configured OIDC deployments (retire the env
  settings; see Rollout).

### Out of scope

- **Per-organisation IdPs and cross-organisation domain claiming.** review is
  one customer's internal deployment (ADR-0004); one IdP is enough.
- **"Require SSO" (refusing passwords).** Local login stays always available so
  an IdP outage cannot lock operators out (ADR-0010 decision 1). Revisit with a
  separate spec.
- **Emailing invitations or password-reset links.** review has no mail sender.
  The invitee is told out of band; no password invite links exist.
- **IdP group-to-role mapping, SCIM, SAML** (ADR-0010 decision 7).
- **Admin-initiated password reset** for SSO-created users. See Open items.
- **Encryption-key rotation tooling** (ADR-0015).

### Priority

| Priority | Item |
| --- | --- |
| Must | US-S1, US-S2, US-S3, US-S4, US-S5, US-S6, US-S7 |
| Should | US-S8 (link existing users by email), US-S9 (observability) |
| Could | US-S10 (SSO-only users blocked from password login messaging polish) |

If time forces a cut, cut US-S8 first: an admin can invite the existing
person's email instead (the person then gets a second account). Never cut
US-S6's refusal behaviour or US-S7's `sub` binding.

## Requirements

Format per [`docs/rules/testing.md`](../rules/testing.md): each story has
Given/When/Then criteria and maps to at least one integration test in the
traceability table under "Testing / Key Scenarios".

**US-S1 — An admin connects the company identity provider**
As a platform admin, I want to enter my IdP's issuer, client ID and client
secret in the Admin UI and test them, so that I can set up SSO myself without
editing environment variables or restarting the service.

- Given an Admin session and the encryption key is configured, When the admin
  saves issuer, client ID and client secret, Then the issuer's discovery
  document is fetched and validated first, the secret is stored encrypted, the
  response says `secret_set: true` and never contains the secret, and the
  audit log records `sso_config_updated` without secret material.
- Given a saved configuration, When the admin opens the page, Then the secret
  field is empty with the text "Secret saved" and a Replace action, and a blank
  secret on save keeps the stored one.
- Given an issuer that is unreachable, returns a malformed discovery document,
  has an `issuer` value different from the URL entered, or resolves to a
  private or loopback address while the operator has not allowed that, When the
  admin saves or tests, Then nothing is written (save) or a specific failure
  reason is shown (test) and no request is made to the blocked address.
- Given **Test connection**, When it runs, Then it fetches discovery and the
  JWKS under the same guard and timeout as a real login and reports success or
  the failing step; it does not require a user to log in.
- Given a Viewer session, When any SSO settings route is called, Then it
  returns 403 and the page shows the existing permission-denied treatment.
- Given `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY` is unset, When an admin opens
  the page, Then it explains SSO is unavailable until the operator sets the
  key, and the save route refuses with a typed error. Local login is
  unaffected.

**US-S2 — An admin limits self-registration to one email domain**
As a platform admin, I want to say that only people with an address at my
company's domain may register themselves, so that a colleague can sign in
without an invitation while strangers at the same IdP cannot.

- Given an allowed domain `example.com` is saved, When a person with a
  verified `alice@example.com` signs in for the first time with no invitation,
  Then an active Viewer account is created for them and a session is issued.
- Given the same setting, When a person with verified `bob@sub.example.com` or
  `carol@other.com` signs in with no invitation, Then no account is created.
- Given the domain field is empty, When any un-invited person signs in for the
  first time, Then no account is created: an empty domain means
  **invitation-only**, never "everyone".
- Given a domain of a public mail provider (for example `gmail.com`), When the
  admin saves it, Then the save is refused with an explanation.
- Domain comparison is case-insensitive and exact; the domain is stored
  lowercased without a leading `@`.
- Given a domain change, When it is saved, Then existing accounts are
  unchanged and only future self-registration is affected.

**US-S3 — An admin invites a person by email**
As a platform admin, I want to invite an email address with a role, so that a
specific person can sign in with the access I chose, including someone outside
the allowed domain such as a contractor.

- Given an Admin session, When the admin invites `dana@contractor.com` as
  Viewer, Then a pending invitation exists with an expiry 7 days ahead, and the
  invitations list shows email, role, who invited, expiry and status.
- Given a pending invitation for the same email (case-insensitive), When the
  admin invites it again, Then the earlier invitation is revoked in the same
  transaction and only the new one is pending, so a re-invite replaces the role.
- Given an email that already belongs to an active account, When the admin
  invites it, Then the request is refused with 409 and no invitation is
  created.
- Given a pending invitation, When the admin revokes it, Then it can no longer
  be used and the list shows it as revoked.
- Given an invitation past its expiry, When the person signs in, Then it is
  ignored as if it did not exist, and the list shows it as expired.
- Given a Viewer session, When any invitation route is called, Then it returns
  403.
- Given the inviting admin is later deactivated or demoted, When the invitee
  signs in, Then the invitation is refused (an invitation lasts only as long as
  its sender is an active admin).

**US-S4 — An invited person signs in with SSO and gets the invited role**
As an invited colleague, I want to sign in with my company identity and arrive
in the Admin UI with the role I was invited to, so that I need no password and
no further step.

- Given a pending, unexpired invitation for `dana@contractor.com` as Viewer
  and a verified IdP email `dana@contractor.com`, When Dana completes SSO,
  Then an active user with role Viewer is created (username equal to the
  email, no password), an identity is linked to the `sub`, the invitation is
  marked accepted by that user, and a session is issued, all in one
  transaction.
- Given the invitation is outside the allowed domain, When Dana signs in, Then
  it still succeeds: an invitation overrides the domain rule.
- Given two sign-ins race on one invitation, When both complete, Then exactly
  one user is created and the other sees the existing identity or a failure,
  never two users.
- Given the IdP asserts the email with `email_verified` false or missing, When
  the person signs in, Then the invitation is not used and no account is
  created.

**US-S5 — A colleague registers themselves from the allowed domain**
As a colleague at the company, I want to sign in with SSO and get at least
read-only access without asking anyone, so that I can see what review is
doing.

- Given an allowed domain and no invitation, When a verified
  `erin@example.com` signs in for the first time, Then she becomes an active
  **Viewer** (never Admin; promotion is an admin action on the Users page).
- Given both an invitation (Admin) and a matching allowed domain, When she
  signs in, Then the invitation's role wins.

**US-S6 — Someone who may not register is refused clearly and safely**
As a platform admin, I want unknown people to be refused without creating
anything, so that the IdP can contain people outside my intent.

- Given a verified identity with no invitation and an address outside the
  allowed domain (or no domain set), When the callback completes, Then no user,
  identity or invitation change is made, no session is issued, and the browser
  lands on `/login` with "You are not invited yet. Ask an admin to invite your
  email address."
- Given any other failure (bad `state`, bad signature, wrong issuer, audience,
  nonce or expiry, token exchange refused, IdP unreachable, `email_verified`
  not true), When the callback completes, Then the browser lands on `/login`
  with one generic "Sign-in didn't complete" message; the specific cause is
  recorded only in the audit log, logs and metrics.
- Given a deactivated user whose `sub` is linked, When they sign in, Then they
  are refused with the generic message; SSO never reactivates an account.

**US-S7 — A returning user is recognised by their IdP account, not their email**
As a platform admin, I want people recognised by the IdP's immutable account
identifier, so that a changed or re-assigned email or username cannot give one
person another's account.

- Given a linked identity `(issuer, sub)`, When the same `sub` signs in with a
  different email or username claim, Then the same user is authenticated and
  no new account is created.
- Given a user already linked to one `sub`, When a different `sub` for the
  same verified email signs in, Then it is refused (`identity_conflict`), and
  nothing is linked.
- Given the issuer URL is changed in the settings, When existing users sign in,
  Then their identities (keyed by issuer and `sub`) no longer match, so the
  settings page warns before saving that linked users will need re-linking.

**US-S8 — An existing local user links to SSO by verified email**
As an admin who already has a local account, I want my SSO sign-in to attach to
my existing account, so that I keep my role and history.

- Given an active local user whose email field matches the verified IdP email
  and no identity linked, When they sign in by SSO, Then the identity is linked
  to that user, their role is unchanged, and the audit log records
  `oidc_identity_linked`.
- Given the Users page, When an admin edits a user, Then they can set or clear
  that user's email (unique, case-insensitive), so existing users can be made
  linkable before anyone signs in.
- Given a local user with no email, When a person with any email signs in, Then
  the local user is untouched (no link by username).

**US-S9 — An operator can see how SSO sign-in is going**
As a platform operator, I want sign-ins counted by outcome, so that I can see
IdP failures or probing without reading logs.

- Given any SSO callback, When it ends, Then
  `review.auth.oidc_login_total{outcome}` increments once, where `outcome` is
  one of a closed set: `success`, `registered_invited`, `registered_domain`,
  `linked`, `state_invalid`, `idp_unavailable`, `token_exchange_failed`,
  `invalid_signature`, `nonce_mismatch`, `email_not_verified`, `not_invited`,
  `user_inactive`, `identity_conflict`.
- Given every outcome, Then the audit log has one row with the outcome, the
  `sub` and the email; failures never include tokens or the client secret.

**US-S10 — SSO-created users cannot use the password form, and the login page
reflects configuration**
As a person who signs in by SSO, I want the login page to offer SSO when it is
available, so that I am not guessing.

- Given SSO is enabled and valid, When the login page loads, Then the **Sign in
  with SSO** button shows; otherwise it does not, and
  `/api/v1/auth/oidc/login` returns 404.
- Given a user with no password, When they submit the password form, Then the
  response is the same generic 401 as a wrong password, at the same cost (a
  dummy hash verification is performed).

## Non-Functional Requirements

### Performance, Security, Reliability, Scale

- **Protocol hygiene is unchanged** from ADR-0010 decision 4 (PKCE S256,
  `state`, `nonce`, RS256/ES256 only, `iss`/`aud`/`exp` checked, discovery
  `issuer` must equal the configured one, every call has a timeout). It is now
  read from the database on every request (the built provider is reused only while the
  row's `updated_at` is unchanged, so a save or disable applies on every pod at once),
  not from process settings.
- **Egress guard.** Discovery, JWKS and token calls go through
  `adapter/egress` (the guard ADR-0013 introduced): `https` only, and
  loopback, link-local, private and metadata addresses refused at connection
  time. Operators on a private network (a self-hosted Authentik is the common
  case) set `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK=true`; this is
  documented as instance-wide. Plain `http` is refused even then.
- **Secret handling** per ADR-0015: AES-256-GCM, write-only, decrypted only for
  the token call, never in a DTO, log, span or audit row.
- **Email handling.** Emails are lowercased and trimmed on write and compare.
  An identity is registered or linked only when `email_verified` is exactly
  `true`. A mailbox given to a new person gives them the old person's linked
  account until an admin deactivates it; the guide says so.
- **Atomicity.** Registration (user, identity, invitation status) is one
  transaction. A unique index on `(issuer, sub)` and one on the user's identity
  decide races.
- **Reliability.** An IdP outage affects SSO only; local login is untouched.
  Callback failures never leave partial rows.
- **Latency.** Callback processing excluding the IdP's own response time
  completes in under 300 ms at p95 (assumption pending validation, see Open
  items). The IdP round trips are bounded by the 10-second timeout.
- **Rate limiting.** The callback allows 120 token exchanges per minute per pod, and only a request with a
  valid login cookie and matching state spends one (behind a proxy every user shares one
  client IP, so anonymous requests must not count);
  Test connection allows 5 per minute per admin; both return 429 beyond that
  (numbers are assumptions pending validation).
- **Scale.** One IdP, tens to low thousands of users. No pagination is needed
  on invitations (capped at 500 pending, then refused).

### Privacy / Compliance

- New personal data: each user's email address, and the IdP `sub`. Both are
  needed to operate and stay inside the customer's own database; nothing leaves
  the deployment.
- Audit rows record emails of people who sign in or are refused. They follow
  the existing audit retention.
- Deactivation keeps identities (so history still resolves); there is no hard
  delete.

### Observability

- Counter `review.auth.oidc_login_total{outcome}` (closed set, see US-S9). No
  username or email attributes (cardinality).
- Counter `review.auth.oidc_test_connection_total{result}`.
- Counter `review.auth.oidc_login_started_total{result=redirected|idp_error}`.
- Histogram `review.auth.oidc_idp_request_duration_seconds{step=discovery|jwks|token,
  result=ok|timeout|blocked|unreachable|malformed|http_error}`; `blocked` is the egress guard.
- Counter `review.auth.sso_provider_unavailable_total{reason=error|issuer_not_https|
  key_missing|decrypt_failed}`, counted on every resolve while a saved, enabled
  configuration is unusable (alert on any increase).
- Counter `review.auth.rate_limited_total{endpoint=oidc_callback|sso_test}`.
- Counter `review.admin.request_rejected_total{reason=body_too_large}` (the 413 middleware).
- Audit actions: `sso_config_updated`, `sso_test_connection`,
  `invitation_created`, `invitation_revoked`, `invitation_accepted`,
  `user_registered`, `oidc_identity_linked`, `login_succeeded` (method
  `oidc`), `login_failed` (method `oidc`, reason).
- WARNING log on every refused callback with `{outcome}` only.

### Rollout & Release Safety

- **Migration `0011`** (reversible) adds a unique, case-insensitive email to
  users, allows a user to have no password, and adds storage for the SSO
  configuration, linked identities and invitations. Existing rows are unchanged; existing local login behaves identically (the existing
  login and bootstrap tests pass unmodified).
- **Existing env-configured OIDC.** The `REVIEW_ADMIN_API_OIDC_*` variables are
  retired. If any is set at start-up, the Admin API logs one WARNING per
  process ("OIDC environment settings are ignored; configure SSO in the Admin
  UI") and ignores them. Until an admin configures SSO in the UI, SSO is off
  and local login is the way in. Existing users must have an email set (US-S8)
  or be re-invited to sign in by SSO. Release notes say this.
- **New operator settings:** `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY`,
  `REVIEW_ADMIN_API_PUBLIC_BASE_URL` (builds the redirect URI shown in the UI),
  `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK` (default false). Added to
  `.env.example`, `docker-compose.yml` and the Helm chart (`adminApi.oidc.*`
  replaced).
- **Rollback:** downgrading to `0010` drops the new tables and columns. SSO
  users created in the meantime (null password) would be unable to sign in; the
  downgrade fails if any null-password user exists, with a message.
- **No feature flag.** SSO is off until an admin saves a valid configuration
  and switches it on.

## UX & Design

The primary flows use the existing Admin UI shell and the `knowhow-2` design
system (`ds-card`, `ds-input`, `ds-select`, `ds-button`, `ds-badge`). No new
component or colour is introduced; no theme token is edited.

### Flows & edge cases

1. **Set up SSO (Admin).** Sidebar item **Single sign-on** (Admins only; hidden
   for Viewers). Page sections: *Connection* (Issuer URL, Client ID, Client
   secret, Scopes), *Registration* (Allowed email domain with the help text "People at this domain can register
   themselves as Viewers. Leave empty to allow invited people only."), and
   *Status* (Enabled switch, the **Redirect URI to register at your IdP** as
   read-only text with a Copy button). Actions: **Save**, **Test connection**.
2. **Invite (Admin).** On **Users**, an **Invite by email** button beside
   **Add user**, opening `/users/invite` (email, role, **Send invitation**,
   Cancel). Below the user table, an **Invitations** section lists pending,
   expired and revoked invitations with a **Revoke** action on pending ones. The
   success message says no email was sent and that the person should be told to
   sign in with SSO.
3. **First sign-in (colleague).** Login page → **Sign in with SSO** → IdP →
   back to the dashboard. Failure lands on `/login` with an inline message.
4. **First-run empty states.** SSO page unconfigured: "SSO is not set up. Local
   sign-in still works." Invitations empty: "No invitations. Invite someone to
   let them sign in with SSO."

### States

- **Loading / saving:** buttons show "Saving…"/"Testing…" and are disabled;
  fields are read-only while saving.
- **Test connection results:** success, or one of `unreachable`, `blocked`
  (egress guard), `malformed`, `issuer_mismatch`, `timeout`, announced in a
  `role="status"` region (failures are `role="alert"`).
- **Errors:** field-level server errors attach to the field with
  `aria-describedby` and move focus to the first invalid field.
- **Request cannot reach the server** (offline, timeout): Save, Test connection
  and Send invitation show "Couldn't reach the server. Check your connection
  and try again." with the entered values kept, distinct from a server-side
  rejection.
- **Permission-denied:** the Viewer treatment already used on Users.
- **Key missing:** a notice above a read-only form explaining the operator
  step.

### Accessibility

Every control has a visible label; the secret field is `type="password"` with
`autocomplete="new-password"`; focus moves to the first invalid field or to the
result region; the Enabled switch is a labelled checkbox; touch targets are at
least 44px (existing `ds-button` minimum); axe tests run on each new screen.

### Responsive

Forms are single-column at any width, capped at a readable maximum, as the
Users create page already is. At 375px nothing scrolls horizontally; the
invitations table collapses to labelled rows like the Users table.

### Performance-as-UX

Test connection shows progress within 100ms and reports within the 10-second
probe timeout. The redirect round trip adds no client-side code beyond the
existing link.

### Consistency with the design system

Reuses `ds-card`, `ds-input`, `ds-select`, `ds-button` (primary for Save and
Send invitation, secondary for Test connection and Cancel) and `ds-badge`
(status: success/neutral). Considered and not used: no indexed component
covers a settings form; the pattern copies the Product knowledge panel.

## Stakeholders & Sign-off / Acceptance Criteria

Sign-offs marked "acting" are the owner until a named person exists.

| Who | Sign-off on |
| --- | --- |
| Andy Beak (owner, engineering) | Whole PRD |
| Product (acting: owner) | US-S1–S10, scope and cuts |
| Security reviewer (to be named) | ADR-0015, egress guard, secret handling, registration rules |
| Design (acting: owner) | UX & Design |

The PRD is accepted when every row of the traceability table passes in CI, the
manual real-IdP check (scenario 15) is recorded in the PR, and ADR-0015 is
Accepted.

## Phases / Units

| Unit | Delivers | Depends on | Risk | Decision vs assumption | Done when |
| --- | --- | --- | --- | --- | --- |
| **U1 — Storage and crypto** | Migration `0011`; repositories for SSO config, linked identities and invitations; AES-GCM cipher; new settings parsed at the composition root | — | Low; a user with no password touches the login code | Decided (user: encrypted in Postgres) | Migration up and down pass on a database with existing users; repository and cipher tests pass (scenarios 14, 19); every existing login and bootstrap test passes unmodified |
| **U2 — SSO configuration** (US-S1, S2) | Config API, Test connection, egress guard wiring, SSO page, ADR-0015 Accepted | U1 | **Medium**: the egress guard against self-hosted IdPs; `adapter/egress` has not been used for OIDC before | Decided: Admin UI, encrypted. Assumption: reuse `adapter/egress` as is | Scenarios 1–5, 17 (SSO page), 18 pass; ADR-0015 status is Accepted |
| **U3 — Sign-in rewrite** (US-S4–S7, S9, S10) | DB-driven provider, `sub` binding, `email_verified`, registration rules, metrics, audit; env settings retired | U1, U2 | **High**: replaces the working login path; the only validation so far is a mock IdP | Decided: invite overrides domain. Assumption: empty domain means invitation-only | Scenarios 4, 6, 8–10, 12, 13, 16, 20 pass; scenario 15 recorded against a real IdP; env-ignore warning verified (scenario 19) |
| **U4 — Invitations and user email** (US-S3, S8) | Invitation API, Users-page invitations section and invite page, email field on the Users page, link-by-email at sign-in | U1; the link-by-email test needs U3's callback | Low | Decided: pending records, no email sent | Scenarios 7 and 11 pass; invite and edit-email component tests (scenario 17) pass |
| **U5 — Docs and operations** | Admin guide for IdP setup and linking caveats, README, CHANGELOG, Helm values, `.env.example`, amendment notes on ADR-0010 and US-A24 | U2–U4 | Low | — | Docs link-check passes; `helm template` renders with the new values; a fresh reader can set up SSO from the guide alone (checked by one dry run recorded in the PR) |

Order: U1 → U2 and U4 in parallel → U3 → U5 (U4's sign-in-time link test
lands with U3). Every unit also needs `mypy --strict`, `ruff` and the frontend
typecheck and tests clean.

## Testing / Key Scenarios

IdP traffic in tests uses a local mock OIDC provider (discovery, JWKS, token
endpoint) served by the test process, like the existing
`adapter/auth/test_oidc.py`; database tests use a real Postgres via
`testcontainers`, per `docs/rules/testing.md`.

| # | Scenario | Story | Level |
| --- | --- | --- | --- |
| 1 | Admin saves a valid config: discovery fetched, secret stored encrypted, response omits it, audit row has no secret | US-S1 | Integration |
| 2 | Save refused for unreachable, malformed, issuer-mismatch and private-address issuers; no row written | US-S1 | Integration |
| 3 | Test connection reports each failure step; Viewer gets 403; missing key refuses with typed error | US-S1 | Integration |
| 4 | Domain `example.com`: `alice@example.com` registers as Viewer; `bob@sub.example.com`, `carol@other.com` and an empty domain register nobody | US-S2, S5, S6 | Integration |
| 5 | Public-mail domain refused on save; domain normalised | US-S2 | Integration |
| 6 | Un-invited outside-domain person: no user, identity or session; "not invited" message | US-S6 | Integration |
| 7 | Invite created, listed, re-invite replaces, revoke works, expiry ignored, 409 for existing account, deactivated sender voids it | US-S3 | Integration |
| 8 | Invited person outside the domain signs in: user with invited role, identity linked, invitation accepted, atomically; concurrent callbacks create one user | US-S4 | Integration |
| 9 | `email_verified` false or missing: nothing created, invitation untouched | US-S4, S6 | Integration |
| 10 | Same `sub`, changed email/username: same user; second `sub` for a linked user refused | US-S7 | Integration |
| 11 | Existing user with matching email links without role change; no email means no link | US-S8 | Integration |
| 12 | Every callback failure maps to the right metric outcome and one audit row; generic message for bad state/signature/nonce/expiry | US-S6, S9 | Integration |
| 13 | Password-less user submitting the password form gets the generic 401; login page shows the SSO button only when enabled | US-S10 | Integration |
| 14 | No secret or ciphertext in any response, log record, span attribute or audit metadata, with all failure paths exercised | US-S1, ADR-0015 | Integration |
| 15 | One real IdP (Authentik or a free-tier Okta/Auth0 tenant) sign-in works end to end outside the mock's assumptions | U3 risk | Manual pre-ship gate |
| 16 | Full flow in Docker Compose: configure SSO, invite, sign in against a stub IdP container, land on the dashboard | US-S1, S3, S4 | E2E (deferred: no stub-IdP container exists yet; the same flow is covered by the route integration tests against a mock IdP behind the real egress guard, and scenario 15 is the real-IdP gate) |
| 17 | Frontend: SSO page states, invite page, invitations list, login messages (loading/error/success/permission/server-unreachable), the issuer-change warning before save (US-S7), and axe on each | UX, US-S7 | Unit (component) |
| 18 | `ALLOW_PRIVATE_NETWORK=true` lets save, test and login reach a private-address mock IdP; the same address is refused when it is false; plain `http` is refused in both cases | US-S1 | Integration |
| 19 | Migration `0011` up and down on a database with existing users; downgrade refuses while a password-less user exists; a set `REVIEW_ADMIN_API_OIDC_*` variable is ignored with one WARNING and SSO stays off | Rollout | Integration |
| 20 | A linked user who is deactivated is refused with the generic message and the `user_inactive` outcome; no session, no reactivation | US-S6 | Integration |
| 21 | Operational metrics and WARNING logs (Observability section): login-started result, IdP request duration per step and result (discovery/JWKS/token; `timeout`, `unreachable`, `blocked`, `malformed`, `http_error` each recorded, token failures still `token_exchange_failed`), `sso_provider_unavailable_total` on every resolve of an unusable saved config, `rate_limited_total` plus log per endpoint, `request_rejected_total` plus log on a 413 | NFR (Observability) | Integration (unit for the resolver reasons) |

### Traceability

| Story | Acceptance coverage | Integration test (planned path) |
| --- | --- | --- |
| US-S1 | scenarios 1, 2, 3, 14, 18 | `apps/admin_api/test_sso_config_routes.py` |
| US-S2 | 4, 5 | `apps/admin_api/test_sso_config_routes.py`, `apps/admin_api/test_oidc_registration.py` |
| US-S3 | 7 | `apps/admin_api/test_invitation_routes.py` |
| US-S4 | 8, 9 | `apps/admin_api/test_oidc_registration.py` |
| US-S5 | 4 | `apps/admin_api/test_oidc_registration.py` |
| US-S6 | 4, 6, 9, 12, 20 | `apps/admin_api/test_oidc_registration.py`, `apps/admin_api/test_oidc_routes.py` |
| US-S7 | 10, 17 | `apps/admin_api/test_oidc_registration.py` (warning copy: `SsoSettings.test.tsx`) |
| US-S8 | 11 | `apps/admin_api/test_oidc_registration.py`, `apps/admin_api/test_user_routes.py` |
| US-S9 | 12 | `apps/admin_api/test_oidc_routes.py` |
| US-S10 | 13 | `apps/admin_api/test_auth_routes.py` |
| ADR-0015 | 14 | `adapter/storage/test_sso_repositories.py`, `apps/admin_api/test_sso_config_routes.py` |
| Rollout | 19 | `adapter/storage/test_migrations.py::test_0011_up_and_down_on_a_populated_database`, `apps/admin_api/test_oidc_registration.py` |
| NFR Observability | 21 | `adapter/auth/test_oidc.py`, `apps/admin_api/test_oidc_routes.py`, `apps/admin_api/test_sso_config_routes.py`, `apps/admin_api/test_http_hardening.py`, `apps/admin_api/test_oidc_provider_resolver.py` |

New unit tests (pure logic, per ADR-0005): email and domain normalisation,
public-provider denylist, registration decision table (invitation / domain /
refused), cipher round trip and tamper rejection. Adapter integration tests:
repositories against Postgres, egress guard against the mock IdP.

## Decision log

| # | Question | Decision |
| --- | --- | --- |
| 1 | Where does the IdP connection live? | Admin UI, in Postgres (user, 2026-12-17). Env OIDC settings retired |
| 2 | How is the client secret stored? | AES-256-GCM in Postgres, key from the operator; supersedes ADR-0013's rejection for this one credential (user, 2026-12-17; ADR-0015) |
| 3 | What is an invitation? | A pending record, no email sent, matched at first SSO sign-in by verified email (user) |
| 4 | Can an invitation admit someone outside the allowed domain? | Yes; the domain limits self-registration only (user) |
| 5 | Does SSO replace passwords? | No; local login stays always available (carried from ADR-0010) |
| 6 | Match users by username or `sub`? | `sub`, with email-based linking for existing users (ported from knowhow) |
| 7 | Auto-registered role? | Viewer only; never Admin |
| 8 | Domain empty means? | Invitation-only (assumption pending validation) |

## Open items requiring validation

1. **Empty domain = invitation-only** is my assumption; the alternative
   ("everyone at the IdP may register") is unsafe with a public IdP and is not
   offered. Confirm.
2. **`AuthentikProvider` (ADR-0010).** The new design takes any issuer URL.
   Assumption: retire `AuthentikProvider` (an Authentik admin enters
   `https://<host>/application/o/<slug>/` as the issuer) and keep the
   `OIDCProvider` Protocol with the generic adapter plus the test fake.
   Confirm.
3. **Existing users and linking.** Existing users have no email. Assumption:
   admins set emails on the Users page before the first SSO sign-in, or invite
   the address. Alternative: a one-time link by username claim, rejected as it
   keeps the weakness ADR-0010 names.
4. **Password reset for SSO-created users.** review has no admin password-reset
   flow. If SSO is later disabled or the IdP is gone, SSO-created users cannot
   sign in until one exists. The bootstrap/local admin can still sign in.
   Needs its own story.
5. **Invitation expiry** (7 days) and **pending cap** (500) are defaults I
   chose; confirm or make configurable.
6. **Test connection cannot prove the client secret** without an authorization
   code; it proves reachability, discovery and JWKS only. The UI says so.
7. **Numbers I chose** (callback p95 300 ms, callback 10 requests per minute per IP, Test connection 5 per minute per admin) are assumptions; confirm or replace.
8. **Real-IdP validation** (scenario 15) needs an IdP the owner can reach.
