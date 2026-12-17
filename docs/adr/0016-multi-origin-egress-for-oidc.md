# ADR: The egress guard gains a multi-origin mode so OIDC can reach its issuer, token and JWKS hosts

## Status

ACCEPTED 2026-12-17. Built against
[`docs/rules/architecture.md`](../rules/architecture.md) (tag `WKPYNQ`) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`).

## RACI

| Who | Role | RACI |
| --- | --- | --- |
| Andy Beak | Author / sole engineer | R, A |

## Executive Summary

`adapter/egress` `GuardedTransport` (ADR-0013 decision 3) is bound to one
endpoint origin. An OIDC login talks to the issuer, the `token_endpoint` and
the `jwks_uri`, and many identity providers serve these from different hosts.
This ADR adds a multi-origin mode: the issuer origin is permitted up front;
the token and JWKS origins are added only after the discovery document is
validated. Every origin gets the same address-class checks, and redirects are
still refused.

## Context

[`spec-admin-sso.md`](../specs/spec-admin-sso.md) sends all IdP traffic
(discovery, JWKS, token, Test connection) through the guard. The issuer URL is
typed by an admin, so it is untrusted input and the guard is the SSRF defence.
Discovery then names two more endpoints that the issuer controls. A transport
bound to the issuer origin alone would refuse a valid IdP whose JWKS lives on
a CDN host.

## Options considered

| Option | Verdict |
| --- | --- |
| One guarded client per origin inside the OIDC adapter | Reject: duplicates the validation and cap logic in a second place |
| Disable the origin check for OIDC | Reject: an issuer-supplied URL could then point anywhere |
| **Permit a set of origins in `GuardedTransport`, grown after discovery is validated (chosen)** | **Accept** |

## Decision

1. **Multi-origin mode.** `GuardedTransport` keeps its single-origin
   behaviour by default. A transport built with `multi_origin=True` keeps a set
   of permitted `(scheme, host, port)` origins, seeded with the endpoint URL
   given at construction (the issuer). Single-origin consumers (product
   knowledge, classifier) are unchanged.
2. **Growing the set.** `permit_origin(url)` adds one origin. The OIDC adapter
   calls it for `token_endpoint` and `jwks_uri` only after it has validated the
   discovery document (issuer equals the configured one, every endpoint is
   `https`). Nothing else can add an origin.
3. **Same checks per origin.** Each request is judged on the origin it targets:
   the resolved addresses are classified exactly as today (loopback,
   link-local, metadata and reserved ranges always denied; private ranges only
   when `allow_private_networks` is true), and the connection goes to the
   validated address. The permitted-origin set takes the place of the
   operator allow-list in this mode, because the origins were chosen by the
   issuer and validated, not by the operator.
4. **Redirects stay refused**, caps and `Accept-Encoding: identity` are
   unchanged, and no credential is attached in this mode.
5. **Scheme policy stays in the consumer.** The transport accepts `http` and
   `https`; the OIDC adapter additionally requires `https` for the issuer and
   every discovered endpoint, also when private networks are allowed.

## Consequences

**Easier / positive:**
- One guard, one set of address rules, for every outbound call in the product.
- A split-host IdP works; a discovery document cannot reach an address class
  the guard denies.

**Harder / trade-offs:**
- A trusted-after-validation origin set is a second mode to keep tested. The
  adapter tests cover each refusal path (unlisted origin, blocked address,
  redirect).
- A malicious but correctly formed discovery document can still direct token
  and JWKS calls to any public `https` host. That is inherent to OIDC; the
  private-address classes are what the guard removes.

## Related

- [`0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md`](0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md)
- [`0015-oidc-client-secret-encrypted-in-postgres.md`](0015-oidc-client-secret-encrypted-in-postgres.md)
- [`docs/specs/spec-admin-sso.md`](../specs/spec-admin-sso.md)
