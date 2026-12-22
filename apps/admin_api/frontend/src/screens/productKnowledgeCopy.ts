// The one literal egress-disclosure statement (US-PK15). The Admin UI panel
// renders it, the vitest assertion, tests/e2e/test_admin_ui.py (which reads
// this file and greps the served bundle) and the operator runbook all match
// it — keep it plain ASCII so a bundler never rewrites it, and edit it only
// together with docs/reference/operations.md.
export const PRODUCT_KNOWLEDGE_EGRESS_DISCLOSURE =
  "Sent to this endpoint on each review: the secret-redacted pull request title and linked issue keys. Never sent: code, the diff, or the pull request description.";

// Help text for the per-scope `architecture_use_product_knowledge` switch
// (ADR-0018, US-A22). Plain ASCII; states the consent, the dependency on a
// configured provider, and that provider text is advisory, never evidence.
export const ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_HELP =
  "Needs a configured and enabled product knowledge provider (see the Product knowledge panel below). When on, the provider's text is sent to the review LLM endpoint you configured, as labelled advisory context for architecture review. It is advisory only and never evidence: a finding still needs code evidence. Default off.";

// Fixed copy for the closed set of discovery reason codes: provider text never
// reaches these strings.
export const DISCOVERY_REASON_COPY: Record<string, string> = {
  name_search_word: "Name looks like a search tool",
  desc_search_word: "Description mentions searching",
  has_query_arg: "Takes a text query",
  has_top_k_arg: "Takes a result count",
  read_only_hint: "Server marks it read-only",
  write_word: "Name or description suggests it changes data",
  destructive_hint: "Server marks it destructive",
  not_read_only_hint: "Server does not mark it read-only",
};

// The server's stable 422 code when a mapped search tool looks like it changes data.
export const WRITE_RISK_CODE = "mapped_tool_looks_like_write";

export const WRITE_RISK_REFUSED_COPY =
  "Refused: this tool's name, description or server hints suggest it changes data. Pick a tool that only reads, or accept the risk in the highlighted box.";

export const WRITE_RISK_ACK_COPY =
  "Review and Test connection call this tool with a short search text. If it changes data, those calls could change it. Accepting is recorded in the audit log with your name and the tool name. Once accepted, Review keeps calling this tool even if the server later changes it to look like a write. Untick this box to turn that protection back on.";

export const WRITE_RISK_COPY =
  "This tool's name or description suggests it writes or deletes. Review calls it with a short search text, and Test connection calls it too, so only choose a tool that only reads.";

export const ACK_TOOL_MISMATCH_CODE = "acknowledgement_tool_mismatch";

export const ACK_TOOL_MISMATCH_COPY =
  "The write-risk acceptance was given for a different tool. Tick the box again for this tool.";

export const ACK_REQUIRES_PIN_CODE = "acknowledgement_requires_pin";

export const ACK_REQUIRES_PIN_COPY =
  "Accepting a write-like tool needs a pinned definition. Run Test connection, then save, so the tool is pinned.";

export const PIN_MISMATCH_COPY =
  "The tool listing and the search call returned different definitions for this tool, so nothing was pinned. Run Test connection again; if this repeats, do not trust this server.";

export const PIN_PREFILLED_COPY =
  "Test connection read this tool's definition. Saving pins it: review will refuse to call the tool if its name, description, hints or inputs later change.";

export const PIN_CHANGED_COPY =
  "This tool's definition is different from the one you pinned. If you did not expect that, do not save. Saving pins the new definition.";

export const PIN_HELP_COPY =
  "Review will not call the tool if its definition changes. Pinning detects a change between reviews, not a server that answers differently within one session. If the tool is changed on purpose, run Test connection and save again.";

export const SAVE_CHECK_COPY =
  "Saving checks the tool name only. The tool's description and hints are checked again on Test connection and on every review.";

export const PURPOSE_COPY = "Optional: gives reviewers context from tickets and docs.";

export const NO_CONTRACT_NEXT_COPY =
  "This server does not speak the review contract. Choose its search tool in the Search tool step, then save.";

export const NO_CONTRACT_NEXT_NO_LIST_COPY =
  "This server does not speak the review contract. Type its search tool in the Search tool step, then save.";

export const TESTED_UNSAVED_COPY = "Tested the values on screen. Not saved yet.";

export const NO_CREDENTIALS_COPY =
  "No credentials are set up. An operator adds them to the review deployment's secret settings (REVIEW_WORKER_PRODUCT_KNOWLEDGE_CREDENTIALS, or productKnowledge.credentials in the Helm chart). Each one is tied to the hosts it may be sent to. Leave this on None if the server needs no sign-in.";

export const PRODUCT_KNOWLEDGE_MAPPING_HELP =
  "Only needed if your server is a general tool server, not one built for review. Review calls the one tool you name and sends it the search text and, if you want, how many results to return. It reads the answer and fetches nothing else. Leave this empty if your server is built for review.";

export const NOT_TESTED_COPY =
  "Not tested: these connection settings have not been tested. You can still save, but go back to Connect and test to check that the server answers.";

export const STALE_TEST_COPY = "The connection settings changed after this test. Test again to check the new values.";

export const WRITE_RISK_BLOCK_COPY =
  "Tick the box to accept that this tool may change data, or choose a different search tool.";

export const REMOVE_OVERRIDE_COPY =
  "Reviews at this scope stop using the provider saved here. They use the inherited provider if there is one, otherwise the codebase only.";

export const REMOVE_PIN_COPY =
  "Without a pin, review no longer notices if the tool's definition changes between reviews. Run Test connection and save to pin it again.";
