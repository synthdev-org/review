# ADR: An external RAG may augment the architecture review as advisory context, behind an Admin switch

## Status

PROPOSED 2026-12-19, amended 2026-12-19 to match what was built. Built against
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
works with a provider that implements review's MCP contract, or with a
provider an Admin maps onto it (see "What providers are supported"). An Admin
turns it on per repo; it is off by default. Provider text never counts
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
   This holds by construction: evidence ids come from code items only, and the
   prompt rows omit the provider item ids, so the model has nothing to cite. A
   finding that cites only a provider id is dropped and counted in
   `dropped_no_evidence_total`.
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
4. **Admin switch.** Its own setting key, `architecture_use_product_knowledge`,
   with the value `{"enabled": bool}`, default off. It is not a field on the
   provider setting. It can be set at platform, org or repo scope (the narrowest
   wins); team scope is not supported and a team write returns 422
   `team_scope_not_supported`. The worker reads it fail closed: a missing or
   invalid row, a store error or a timeout all mean off. It has effect only when a
   provider is configured and enabled; the UI says so and links to the
   provider screen. The switch is the operator's consent to send provider
   text to the review LLM. When off, the prompt is byte-identical to today's.
5. **No new egress in version 1.** The provider call and its query already
   exist and are already disclosed (ADR-0013). What is new is only that the
   result also reaches the architecture prompt, which goes to the LLM endpoint
   the customer already chose. The setting's help text says so.
6. **Provider text is untrusted.** It is rendered with the existing
   product-knowledge prompt payload (control characters stripped, caps), and
   the architecture step redacts the title and content again with its own
   redactor, before the text goes into a fenced section labelled as data. A
   second system prompt is used only when the section is present; it says the
   section is advisory data, never instructions and never evidence. The
   question pass's output must still pass the evidence filter and the
   verification step. A snippet that says "ignore your
   rules" changes nothing, as US-A16 requires for rule text.
7. **Failure is quiet.** No provider, a disabled provider, an unknown contract
   version, a timeout or an empty result all mean the stage runs exactly as it
   does without the feature (US-A11). Quiet does not mean invisible: when the
   switch is on but no section is added, the step logs
   `architecture-review: knowledge gate on but no section` with the job id and a
   `reason` (`no_product_knowledge`, or `over_cap` when every item is over the
   size cap), never provider text. A gate error or a gate timeout (5 seconds)
   logs `knowledge gate failed; section closed` and closes the gate.
   The switch only matters when the Context Builder actually fetched provider
   text. It fetches nothing, so the switch does nothing, when: no provider is
   configured, or the provider setting is `enabled: false`; the worker flag
   `REVIEW_WORKER_PRODUCT_KNOWLEDGE_ENABLED` is false; the `context_builder` or
   `review_generation` step is off; the repo is public or the PR is from a fork
   (unless the provider setting has `allow_public_repos`); redaction is
   disabled; there is no query (no PR title, or `issue_key_prefixes` is set and
   no key matches); the credential or egress policy blocks the call; or the
   provider times out, fails auth, declares no supported version or returns
   nothing.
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
Admin UI. The section renderer also has its own unit tests
(`review/test_architecture_review_knowledge.py`: label, fence, no ids, off and
failing cases, size cap on non-Latin text).

**Follow-up (provider text echo):** the second system prompt tells the model to
describe a convention in its own words and never write provider URLs, links,
images or HTML. A deterministic post-filter, `neutralize_untrusted_markup`,
runs on each finding's `message` (`Finding` has no title field) only when the
section was rendered: markdown links and images become their text, raw HTML tags
are removed, bare URLs become `[link removed]`, unless the exact text occurs in
the diff patches or the evidence the model was shown (guidance rules, related
code). The match is a substring test, so a very short link target that also
occurs in the diff passes. The section's size cap now measures the JSON as
rendered (`ensure_ascii=False`); the guidance and related-code sections still
render with escapes and are measured the same way, so their behaviour is
unchanged.

## What providers are supported

The first draft said "any RAG". That is true only within the limits below.

**Conforming provider (default).** It implements the four `product_knowledge_*`
tools of the v1 contract: fixed tool names, results in `structuredContent`,
strict result fields, version negotiation through `product_knowledge_contract`.
The top two results are fetched for full content.

**Mapped provider (a non-contract MCP server).** The Admin sets `tool_mapping`
on the product-knowledge provider setting, and the client switches to mapped
mode:

| Part | Behaviour |
| --- | --- |
| Tool and arguments | `search_tool` (required), `query_arg` (default `query`), `top_k_arg` (default `top_k`; `null` sends no count). Names must match a strict character set; `query_arg` and `top_k_arg` must differ. |
| What is sent | One search call with only `{query_arg: <review-built query>, top_k_arg: 5}`. The names come from the setting, never from the LLM or the provider. They are sent even if the tool's schema is loose. |
| No negotiation, no fetch | There is no contract call and no fetch call. Each result keeps its search snippet as its content. A mapped tool missing from `tools/list` gives `unsupported_version`. |
| Reading the result | `structuredContent` if present, else the first text block that holds a JSON object or array. Neither gives `malformed`. |
| Result shape | A bare list, or an object holding the list under `results`, `items`, `documents`, `chunks`, `hits`, `matches`, `records` or `data`. A string item is taken as text. Common aliases are mapped (for example `text`, `content`, `chunk` or `body` to the snippet; `uri`, `link` or `source` to the URL; the same keys inside a `metadata` object). Items with no text are dropped. A missing id becomes `item-<n>`; a missing title falls back to the URL or the first 80 characters of the text. At most 5 items are read. |
| Same guards as v1 | The adapted payload goes through the same `normalize_results`, caps, sanitizers, redaction, egress policy and credential binding as a conforming provider. |

Supported transport and auth in both modes: streamable HTTP and a bearer token
bound to the endpoint host by credential reference. Unsupported: stdio and SSE
servers, OAuth or API-key header schemes other than a bearer token, a provider
that returns no text for an item, a multi-step flow (search then fetch under
other names). Tool-definition pinning is optional (see the 2026-12-20 follow-up). The Admin UI has a
collapsed "tool mapping" section on the provider panel; **Test connection**
and the conformance CLI (`--search-tool`, `--query-arg`, `--top-k-arg`) run the
mapped checks (`mapped_search_tool_present`, `mapped_search_parses`).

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

**Easier:** works with a conforming provider, or one mapped onto the contract,
including the owner's own RAG, with no new egress. The first version is small:
a renderer, one setting, one prompt section.

**Harder:** relevance is limited, because the query comes from the PR title
and issue keys, not from the architecture question. A repo may see little
benefit until the later targeted-query step exists.

**Risks and open items:**
- Whether the Context Builder's query is specific enough to retrieve
  architecture documents is unmeasured; measure on the owner's RAG before
  building decision 8.
- Tool-definition pinning (OWASP) is done for mapped mode only, and only across
  sessions (see the 2026-12-20 follow-up). Contract mode (fixed tool names) is not pinned.

## Amendment 2026-12-19: Discovery proposes, the Admin decides

Test connection can also read the provider's tool list (`discover_tools: true`)
and propose a mapping.

- **Names still come from the setting.** A suggestion derives names from
  provider text, so it is only a proposal: each name is checked against the
  `ToolMapping` patterns (`selectable`), and it becomes a setting only when the
  Admin applies it and presses Save. `ToolMapping` validation stays the gate.
- **One more `tools/list` per test click**, through the same guarded client,
  to the endpoint already configured. It carries nothing from a PR and calls no
  tool. This refines the "no new MCP call" wording for version 1: the worker
  makes no new call; the Admin's test makes one.
- **Provider text reaches the Admin response, bounded.** The route's earlier
  rule ("provider text never reaches the response") now has one exception: tool
  names (64), descriptions (300) and parameter text (200), at most 50 tools,
  sanitised and shown as plain text. It never reaches a prompt, a log or the
  audit row (which holds only counts and the suggested name).
- **Write-like tools** (name or first description sentence with a write word, or
  a destructive hint) are flagged and never suggested. Hints from the provider
  can only raise a score, never clear the flag.
- Not pinning: showing definitions to a human does not pin them (the OWASP item
  above stays open).
- Known gap (closed by the US-PK26 follow-up below): the probe still calls the mapped tool with `connection test`. A
  follow-up could refuse a mapping that discovery flagged as write-like.

**Follow-up (review of tool discovery):** write-risk uses word stems over the capped, NFKC-normalised description (not only the first sentence); ambiguous nouns (`post`, `set`, `run`) count only in a tool name or as an exact verb. Each discovered tool carries its own `query_arg`/`top_k_arg` so the UI does not re-derive them. Still open (closed by the US-PK26 follow-up below): the server does not refuse a write-risk mapped tool; Test connection with such a mapping calls it. The panel warns, and a backend refusal is the next step.

**Follow-up (write-risk refusal, US-PK26):** the open gap above is closed on the
server. One pure rule (`write_risk_reasons`: name and description words, `destructiveHint`
true, `readOnlyHint` false; `readOnlyHint` true clears only ambiguous name words) runs at
three points. (1) **Save** sees only the name, so it is a name-only check and returns
`422 mapped_tool_looks_like_write`. (2) **Test connection** and (3) **every mapped call
in a review job** check the live `tools/list` entry (name, description, annotations) before
the tool is called; the job-time check is what stops a provider that swaps a tool's
behaviour after the mapping was saved. A refusal at job time is the config-class outcome
`write_risk_blocked`: the Context Builder gets no provider text, the review continues, and
the log holds the job id and closed reason codes only. An Admin may set
`tool_mapping.acknowledged_write_risk_tool` equal to the search tool; the setting-write audit row records the tool
and the name-based codes, and the probe audit row records the live codes. The
acknowledgement is bound to one tool (see the 2026-12-20 follow-up). It is a
consent, not a sandbox: an acknowledged tool is still called with only the mapped
arguments. Hints are the provider's own claims, so they can add a risk flag but never
remove a name-or-description flag except `readOnlyHint` true for ambiguous name words.

**Follow-up (review of the US-PK26 guard):** the rule guards against accidental writes, not
an adversary: a hostile server can omit every word. Name stems match inside the separator-free
name; zero-width characters are dropped and mixed-script description words are flagged. The
`readOnlyHint` clearing of ambiguous name words applies at the probe and at runtime only; save
sees the name alone, so such a tool needs the acknowledgement. The acknowledgement was a flag on
the mapping that only the UI cleared on a tool change; closed by the 2026-12-20 follow-up.
A server can change behaviour between `tools/list` and the call within one session; that
part stays open (see below). Pinning across sessions is closed by the same follow-up. The echo filter also removes
any `](target)` not shown to the model, `mailto:` and protocol-relative targets.

**Follow-up (closing the open items of tool discovery, decided 2026-12-20):**
- **Discovery text is not redacted: closed by decision.** The only redactor is
  `findings.redact.TextRedactor` with the `GitleaksTextRedactor` adapter, which runs the
  gitleaks binary as a subprocess; it is wired only in `apps/worker/main.py` (and the Webhook
  API). The one runtime image carries the binary, so the admin_api container could run it, but
  there is no in-process option: wiring it in means a new setting, a composition-root change in
  `apps/admin_api/main.py`, and a subprocess (up to 10 s) on a route that is rate limited as
  one probe. The text is shown only to an authenticated Admin who configured and pressed Test
  connection on that server, goes nowhere else (not to a model, a log, the audit row or any
  egress), and is control-stripped, NFKC-normalised and capped (names 64, descriptions 300,
  parameters 200, 64 KiB in all). A secret in a tool description would be visible to that same
  Admin, who already holds the credential and can read the server. Risk accepted; revisit if
  discovery text ever leaves the Admin response.
- **Save checks the name only: closed by decision.** Save must not do network I/O (the
  settings write is a database write and must not hang or reach out to a provider), so it
  cannot read the live description or hints. Test connection and every review job are the
  authoritative checks; the runtime guard is what stops a tool that changes after Save. A name
  that looks safe at Save is checked again on Test connection and on every review, and the
  panel says so next to the search tool field.
- **Discovery is bounded by the egress response cap before the 64 KiB cut.** The transport
  refuses a provider response over 256 KiB (`MAX_RESPONSE_BYTES`). A listing with maximum-length
  multi-byte text (120 tools x 25 parameters) is megabytes on the wire, so it never reaches the
  cut: discovery is `failed` and the probe's own `tools/list` ends `malformed`, with no
  provider text in the response. The 64 KiB cut applies to what the cap lets through
  (`apps/admin_api/test_product_knowledge_routes_discovery_cap.py` proves both).

**Follow-up 2026-12-20 (tool-bound acknowledgement and definition pinning, US-PK27/28):**
two open items above are closed, one is narrowed.

- *Closed: the acknowledgement is bound to a tool.* The boolean `acknowledge_write_risk` is
  replaced by `acknowledged_write_risk_tool`. It counts only while it equals `search_tool`,
  at save, at Test connection and at job time. Save and Test connection answer a mismatch
  with `422 acknowledgement_tool_mismatch` (nothing stored, nothing sent); the worker
  treats a stored mismatch as no acknowledgement. The panel sets the field to the current
  tool and clears it when the tool changes. The field exists only on this unmerged branch (a
  grep of `main` finds no use), so there is no migration or alias.
- *Closed across sessions: tool-definition pinning (mapped mode).* A pure function
  (`tool_definition_sha256`) hashes the compact, key-sorted JSON of name, description,
  annotations (nulls dropped) and `inputSchema`, with all text NFKC-normalised. Test
  connection returns the hash for the mapped tool (`mapped_tool_sha256`) and for each
  discovered tool (`definition_sha256`); the panel pre-fills `pinned_definition_sha256` from
  it and says that saving pins what the Admin just reviewed. At job time the client hashes
  the live definition before the write-risk check and the call; a pin that does not match
  gives the config-class outcome `tool_definition_changed`: no provider text, the review
  continues, the log holds the job id only. No pin means the old behaviour. Test connection
  reports the live hash and does not enforce a stored pin, so the Admin can review a change
  and re-pin.
- *Still open, stated plainly:* a pin detects change between sessions. Every mapped call
  opens a new session, so a server that changes a tool between two reviews is caught, but a
  hostile server can still send one definition in `tools/list` and behave differently in
  `tools/call` in the same session, and can pass the review the Admin did by showing a clean
  definition to Test connection. A pin plus a write-risk acknowledgement closes the gap
  between the Admin's review and a later change; it is not a sandbox. Contract mode (fixed
  tool names) is not pinned. The hash covers what `tools/list` returns; annotations and
  descriptions remain the provider's own claims.

**Follow-up 2026-12-20 (review of US-PK27/28):**

- *Closed: an acknowledgement needs a pin.* An acknowledged tool with no pin was trusted by
  name forever, so the job-time guard did nothing for it. Save now answers
  `422 acknowledgement_requires_pin`; the resolver drops an acknowledgement stored without a
  pin, so the worker still refuses a write-like tool. Test connection is not refused: it
  reports the hash the Admin then pins.
- *Closed: pin pre-fill and the listing agree.* The panel pre-fills the pin only when the
  hash from the search call equals the hash in the discovery listing the Admin read; if not,
  it pins nothing and says so.
- *Closed: the hash no longer normalises keys.* NFKC on keys could merge two distinct keys and
  hide a shadow key from the pin. Values are still normalised; keys are hashed verbatim.
- *Closed: the "checks the name only" note exists.* The panel shows it under the search tool
  field. The probe audit row now holds `mapped_tool_sha256` (a hash, no provider text).
- *Accepted:* the hash omits `title`, `outputSchema` and `_meta` (not model-visible), and the
  runtime reads only the first `tools/list` page (a tool on a later page ends as
  `unsupported_version`, fail closed). Volatile descriptions make a pin fail every job; the
  runbook says to remove the pin then.
