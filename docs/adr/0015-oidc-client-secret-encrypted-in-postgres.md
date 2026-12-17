# ADR: The OIDC client secret is stored encrypted in Postgres, an exception to ADR-0013's credential rule

## Status

ACCEPTED 2026-12-17. Built against
[`docs/rules/architecture.md`](../rules/architecture.md) (tag `WKPYNQ`) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`).

## RACI

| Who | Role | RACI |
| --- | --- | --- |
| Andy Beak | Author / sole engineer | R, A |

## Executive Summary

Admins configure single sign-on in the Admin UI
([`spec-admin-sso.md`](../specs/spec-admin-sso.md)). The identity provider's
client secret must be replayed to the provider on every login, so it cannot
be hashed. This ADR lets the Admin API store that one secret in Postgres,
encrypted with AES-256-GCM under one operator-supplied key. It does not
change any other credential: GitHub App keys, LLM keys and
product-knowledge tokens stay operator-provisioned, as
[ADR-0013](0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md)
decided.

## Context

ADR-0013 rejected "token stored in Postgres (app-level encryption)" for
product-knowledge credentials. Its reasons were: it would be the first
credential in any table, it contradicts design goal 7 (every credential comes
from the operator's `existingSecret` or Kubernetes Secret), it adds an
encryption key to manage, and `models.py` states credentials are never
written to a table.

For SSO the maintainers chose the other trade-off. The admin who sets up SSO
is rarely the person who can edit Kubernetes Secrets, and a pasted secret
with a "Test connection" button is the setup flow admins expect. knowhow
already ships this model (`spec-sso.md`, "Client secret handling").

## Options considered

| Option | Verdict |
| --- | --- |
| Credential reference only (as ADR-0013) | Reject for SSO — the maintainers prefer admin self-service here; recorded so the choice is visible |
| **AES-256-GCM ciphertext in Postgres, key from the operator (chosen)** | **Accept** — scoped to this one credential |
| Hosted secret manager (Vault, cloud KMS) | Reject — adds a mandatory external service to a self-hosted product |

## Decision

1. **Scope.** Only `oidc_config.client_secret_ciphertext` is stored. No other
   credential moves into Postgres. A later credential that wants the same
   treatment needs its own ADR.
2. **Cipher.** AES-256-GCM, random 96-bit nonce per encryption, stored with
   the ciphertext. GCM's tag rejects tampering. The key is
   `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY` (base64, 32 bytes), parsed once at
   the composition root and passed down. Domain and adapter code never read
   the environment.
3. **No key, no SSO.** If the key is absent the Admin API starts normally,
   local login works, and the SSO settings page says SSO is unavailable until
   the operator sets the key. The secret is never stored unencrypted as a
   fallback.
4. **Write-only.** No API response, log line, span attribute or audit record
   ever contains the secret or its ciphertext. Reads return only whether a
   secret is set.
5. **Decrypt late.** The secret is decrypted only between reading the row and
   the token-endpoint call.
6. **Key rotation is not designed here.** Changing the key makes the stored
   secret undecryptable; the admin re-enters it. A rotation runbook is future
   work (see Consequences).

## Consequences

**Easier / positive:**
- An admin can set up and change SSO without an operator in the loop.
- The SSO page can offer "Test connection" with the real secret.

**Harder / trade-offs:**
- A new operator secret to generate, back up and protect. Losing it means
  re-entering the client secret, not losing user data.
- Anyone with both database access and the key can read the secret.
  Database backups are no longer secret-free for this one value.
- ADR-0013's "no credential in any table" is no longer universally true. Its
  text stays accurate for the credentials it covers; this ADR is the single
  stated exception.

## Related

- [`0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md`](0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md)
- [`0010-oidc-admin-sign-in-and-fixed-role-split.md`](0010-oidc-admin-sign-in-and-fixed-role-split.md)
  — amended by `spec-admin-sso.md` (configuration moves to the Admin UI;
  identities bind to `sub`).
- [`docs/specs/spec-admin-sso.md`](../specs/spec-admin-sso.md)
