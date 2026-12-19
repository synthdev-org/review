# ADR: An external RAG may augment the architecture review as advisory context, behind an Admin switch

## Status

PROPOSED 2026-12-19. Built against
[`docs/rules/architecture.md`](../rules/architecture.md) (tag `WKPYNQ`) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`). Builds on
[ADR-0003](0003-knowhow-product-knowledge-augmentation.md) (the MCP contract),
[ADR-0013](0013-product-knowledge-mcp-client-sdk-credentials-and-egress.md)
(client, credentials, egress) and
[ADR-0017](0017-architecture-rules-as-a-memory-sibling-table.md) (rules).

## RACI

| Who | Role | RACI |
| --- | --- | --- |
| Andy Beak | Author / sole engineer | R, A |

## Executive Summary

The architecture review stage may show the configured product-knowledge
provider's results to its question pass, as labelled advisory context. It
works with any provider that implements review's existing MCP contract. An
Admin turns it on per repo; it is off by default. Provider text never counts
as evidence, and it never creates or enables a rule. Version 1 adds **no new
MCP call and no new egress**: it reuses the call the Context Builder already
makes. Architecture-targeted queries are a separate, later step.

## Context

The architecture review stage already receives the Context Builder's
`ContextBundle`. When a provider is configured, the bundle carries a
`product_knowledge` section. The stage ignores it: it renders only code items,
and the ids it accepts as evidence come from code items only. The Context
Builder's query is the PR title plus issue keys, built deterministically,
redacted and capped at 512 characters.

Owners of a repo with a design wiki, ADRs or a code-aware RAG would like the
stage to know what the team already wrote down. Research (below) shows the
risks: retrieved text is an injection surface, models cite retrieved evidence
without applying it faithfully, and unaccepted or stale decisions read like
binding ones.

## Decisions

1. **Advisory, never evidence.** Provider results go into the question pass as
   a separate, labelled, fenced section ("Architecture knowledge (<provider
   display name>)"). A finding still needs an in-repo evidence id (US-A6).
   This already holds by construction: evidence ids come from code items only.
   *Why:* every finding must be anchored to concrete code and deterministic
   signals; a stale wiki page must not fail a PR on its own.
2. **Only Admin-approved rules bind.** Provider text can explain a convention
   but cannot create, enable or change a rule. Rule inference from provider
   text is out of scope. *Why:* the provider cannot say whether a document is
   accepted or only proposed, so it is non-binding context.
3. **No contract change.** The three `product_knowledge_*` tools and the
   version negotiation stay as ADR-0003 defines them. Provider items are not
   filtered by `source_type`; they are labelled by the provider's display name
   and, being advisory, cannot change a finding's evidence. This is a new
   *use* of the already-fetched section, not new scope for the contract, so
   ADR-0003 needs no amendment beyond a pointer to this ADR.
4. **Admin switch.** A per-repo setting, default off, in the same admin
   settings mechanism as the provider setting. It has effect only when a
   provider is configured and enabled; the UI says so and links to the
   provider screen. The switch is the operator's consent to send provider
   text to the review LLM. When off, the prompt is byte-identical to today's.
5. **No new egress in version 1.** The provider call and its query already
   exist and are already disclosed (ADR-0013). What is new is only that the
   result also reaches the architecture prompt, which goes to the LLM endpoint
   the customer already chose. The setting's help text says so.
6. **Provider text is untrusted.** It is rendered with the existing
   product-knowledge prompt payload (caps, redaction) inside a fenced section,
   labelled as data, and the question pass's output must still pass the
   evidence filter and the verification step. A snippet that says "ignore your
   rules" changes nothing, as US-A16 requires for rule text.
7. **Failure is quiet.** No provider, a disabled provider, an unknown contract
   version, a timeout or an empty result all mean the stage runs exactly as it
   does without the feature (US-A11).
8. **Targeted queries are a later step.** A second call with architecture-
   specific queries (package names, rule names, ADR ids; never code or diff
   text) would add real egress. It needs its own setting, its own disclosure,
   and a new ADR or an amendment to this one. It is not part of version 1.

## User stories (to add to the architecture review spec)

- **US-A22: The Admin controls the use.** As an Admin, I want a per-repo switch
  for using the product-knowledge provider in architecture review, so that
  provider text reaches the review LLM only when I allow it. *Given* a
  configured provider and the switch off, *when* a review runs, *then* the
  architecture prompt has no provider text. *Given* the switch on, *then* it
  has a labelled, fenced section.
- **US-A23: Provider text is never evidence.** *Given* a finding that cites
  only a provider item id, *when* the evidence filter runs, *then* the finding
  is dropped and counted. *Given* a finding that cites a code item, *then* it
  is kept and may name the provider's convention in its message.
- **US-A24: Provider text is untrusted.** *Given* a snippet containing
  instructions or a secret, *when* the prompt is built, *then* it is fenced,
  capped and redacted, and the output of the pass is unchanged by the
  instruction.
- **US-A25: A missing or failing provider changes nothing.** *Given* no
  provider, a disabled one, an unknown contract version, a timeout or an empty
  result, *when* the stage runs, *then* its output and prompt equal the
  switch-off case and the job succeeds.

Each maps to an integration test in `review/test_architecture_review_step.py`
(per `docs/rules/testing.md`), plus a component test for the switch in the
Admin UI and a unit test of the section renderer.

## Research basis (checked 2026-12-19)

These are preprints and practitioner sources; treat figures as preliminary.

- [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet):
  validate tool outputs before they enter model context; pin and re-review
  tool definitions; require consent for tool use. Supports decisions 4 and 6.
- [OWASP LLM Prompt Injection Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html):
  RAG does not remove prompt injection; treat retrieved content as untrusted,
  constrain output format, restrict sources. Supports decisions 1 and 6.
- [Systematization of Knowledge: Security and Safety in the MCP Ecosystem](https://arxiv.org/pdf/2512.08290):
  separate instructions from data; defence in depth; least privilege.
- [Evaluating LLMs for Detecting Architectural Decision Violations](https://arxiv.org/html/2602.07609v1):
  LLMs detect violations well when the decision is visible in the code, and
  poorly otherwise. Supports keeping code evidence mandatory (decision 1).
- [ADR-Control, INLG 2026](https://aclanthology.org/2026.inlg-long.15.pdf):
  models retrieve correct decision evidence yet fail to apply it faithfully;
  checks inside the loop help. Supports decisions 1 and 6.
- [HalluJudge](https://arxiv.org/pdf/2601.19072): review comments ungrounded
  in the code can be detected; supports the existing verification step.
- Practitioner guidance (for example
  [decision records for AI-driven development](https://dev.to/rosgluk/decision-records-for-ai-driven-software-development-25ba)):
  treat accepted decisions as binding and proposed ones as non-binding;
  persistent context may be stale. Supports decision 2.

Search found no source on query leakage to third-party retrieval services, so
decision 8 rests on the existing ADR-0013 egress model, not on research.

## Consequences

**Easier:** works with any conforming provider, including the owner's own RAG,
with no new client code, no new egress and no contract change. The first
version is small: a renderer, one setting, one prompt section.

**Harder:** relevance is limited, because the query comes from the PR title
and issue keys, not from the architecture question. A repo may see little
benefit until the later targeted-query step exists.

**Risks and open items:**
- Whether the Context Builder's query is specific enough to retrieve
  architecture documents is unmeasured; measure on the owner's RAG before
  building decision 8.
- The setting's storage key and scope descriptor must follow the existing
  settings registry; not designed here.
- Tool-definition pinning (OWASP) is not checked against the existing
  conformance code.
