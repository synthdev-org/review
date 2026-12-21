"""adapter.product_knowledge.tool_discovery: pure, deterministic ranking of a provider's tools.

Used by the Admin test-connection to PROPOSE a tool mapping. No I/O, never calls a tool. Every
string it returns is UNTRUSTED provider text, sanitised and capped here; it is shown to an Admin
as plain text and never reaches a prompt or a log. The Admin decides; ``ToolMapping`` validation
stays the real gate.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Any, Final, get_args

from review.product_knowledge import (
    ARG_NAME_PATTERN,
    TOOL_CONTRACT,
    TOOL_NAME_PATTERN,
    DiscoveredTool,
    DiscoveryReason,
    RawTool,
    ToolDiscovery,
    ToolParam,
    ToolSuggestion,
    sanitize_line,
)

__all__ = [
    "MAX_DISCOVERY_BYTES",
    "WRITE_RISK_REASONS",
    "rank_tools",
    "tool_definition_sha256",
    "write_risk_reasons",
]

MAX_TOOLS: Final = 50
MAX_PARAMS: Final = 20
NAME_MAX: Final = 64
TOOL_DESC_MAX: Final = 300
PARAM_DESC_MAX: Final = 200
# Hard cap on the serialised response (UTF-8 JSON): 50 tools x 20 params x max text is ~300 KiB.
MAX_DISCOVERY_BYTES: Final = 64 * 1024
_MIN_KEPT_TOOLS: Final = 10
_TRIMMED_PARAMS: Final = 5
_SUGGEST_MIN_SCORE: Final = 50
_SUGGEST_LEAD: Final = 15

_SEARCH_WORDS: Final = frozenset(
    {"search", "retrieve", "find", "query", "lookup", "semantic", "rag", "ask", "recall"}
)
# Stems match any word starting with them ("deleting", "deletedocument"), in name and description.
_WRITE_STEMS: Final = (
    "creat", "updat", "delet", "remov", "writ", "send", "drop", "execut", "insert", "upsert",
    "patch", "modif", "publish", "commit", "kill", "purg", "destroy", "eras", "wipe", "submit",
    "ingest", "upload", "deploy", "cancel", "revok", "renam", "truncat", "overwrit", "invoke",
    "trigger", "archiv", "merge", "sync", "save", "store", "replac", "append", "import", "flush",
    "clean", "reindex", "grant", "apply", "assign", "mark", "rotat",
)  # fmt: skip
# Ambiguous in prose ("a set of", "blog posts"): in a description only the exact verb form counts.
_WRITE_DESC_WORDS: Final = frozenset(
    {"post", "run", "push", "reset", "clear", "edit", "exec", "eval"}
)
_WRITE_NAME_WORDS: Final = frozenset(
    {"post", "run", "set", "put", "add", "push", "reset", "clear", "edit", "move", "exec", "eval"}
)
_QUERY_ARGS: Final = (
    "query", "q", "text", "question", "search", "keyword", "keywords", "prompt", "input",
)  # fmt: skip
_TOP_K_ARGS: Final = (
    "topk", "limit", "k", "n", "count", "maxresults", "numresults", "pagesize", "size",
)  # fmt: skip  # compared with "_" and case removed, so camelCase and snake_case both match
_TYPES: Final = frozenset(get_args(ToolParam.model_fields["type"].annotation))
_NAME_RE: Final = re.compile(TOOL_NAME_PATTERN)
_ARG_RE: Final = re.compile(ARG_NAME_PATTERN)
_CAMEL: Final = re.compile(r"([a-z0-9])([A-Z])")
_SENTENCE_END: Final = re.compile(r"(?<=[.!?])\s")


_MIXED_SCRIPT: Final = re.compile(r"[A-Za-z][^\W\d_a-zA-Z]|[^\W\d_a-zA-Z][A-Za-z]")


def _nfkc(value: Any) -> Any:
    """NFKC-normalise every string VALUE in a JSON-like value.

    Keys are kept verbatim: normalising them could merge two distinct keys into one and hide a
    shadow key from the pin.
    """
    if isinstance(value, str):
        return unicodedata.normalize("NFKC", value)
    if isinstance(value, dict):
        return {str(k): _nfkc(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_nfkc(v) for v in value]
    return value


def tool_definition_sha256(
    name: str,
    description: str | None,
    annotations: Mapping[str, Any] | None,
    input_schema: Mapping[str, Any],
) -> str:
    """Canonical sha256 (hex) of a tool definition, for pinning (OWASP MCP: pin reviewed tools).

    Covers name, description, annotations and inputSchema; text is NFKC-normalised, keys are
    sorted and the JSON is compact, so key order and compatibility spellings do not change it.
    Null annotation values are dropped (an absent and a null hint mean the same).
    """
    canonical = _nfkc(
        {
            "name": name,
            "description": description,
            "annotations": {k: v for k, v in (annotations or {}).items() if v is not None},
            "inputSchema": dict(input_schema),
        }
    )
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text)
    text = "".join(c for c in text if unicodedata.category(c) != "Cf")  # zero-width splitters
    return re.findall(r"[a-z0-9]+", _CAMEL.sub(r"\1 \2", text).lower())


def _tokens(text: str) -> set[str]:
    words = _words(text)
    # shortcut: only plural/third-person "s"/"es" is folded ("deletes"), not "-ed"/"-ing"
    return {*words, *(w.removesuffix("es") for w in words), *(w.removesuffix("s") for w in words)}


def _first_sentence(text: str | None) -> str:
    return _SENTENCE_END.split((text or "")[:500], maxsplit=1)[0]


def _kind(spec: dict[str, Any]) -> object:
    """The JSON-Schema type, dropping "null" from a type list or an anyOf/oneOf union."""
    kind = spec.get("type")
    if kind is None:
        alts = spec.get("anyOf") or spec.get("oneOf")
        kind = (
            [a.get("type") for a in alts if isinstance(a, dict)] if isinstance(alts, list) else None
        )
    if isinstance(kind, list):
        kinds = [k for k in kind if k != "null"]
        return kinds[0] if len(kinds) == 1 else None
    return kind


WRITE_RISK_REASONS: Final = (
    "write_word_in_name",
    "write_word_in_description",
    "destructive_hint",
    "not_read_only_hint",
)


def write_risk_reasons(
    name: str,
    description: str | None = None,
    *,
    read_only_hint: bool | None = None,
    destructive_hint: bool | None = None,
) -> tuple[str, ...]:
    """Closed reason codes (empty = no risk) for a tool that looks like it changes data.

    Pure and deterministic; the same rule serves discovery, the save-time check (name only),
    the probe and the runtime guard. ``destructive_hint`` true and ``read_only_hint`` false
    always count. ``read_only_hint`` true clears only the ambiguous words in the NAME (``post``,
    ``set``, ``run`` ...), never a write stem, a description word or ``destructive_hint``.
    """
    name_words = _words(name)
    desc_text = (description or "")[:500]
    desc_words = _words(desc_text)
    # shortcut: guards accidental writes, not an adversary (a hostile server can omit the words)
    squashed = "".join(name_words)
    read_only = read_only_hint is True
    reasons: list[str] = []
    if any(stem in squashed for stem in _WRITE_STEMS) or (
        not read_only and any(w in _WRITE_NAME_WORDS for w in name_words)
    ):
        reasons.append("write_word_in_name")
    if _MIXED_SCRIPT.search(desc_text) or any(
        w.startswith(_WRITE_STEMS) or w in _WRITE_DESC_WORDS for w in desc_words
    ):
        reasons.append("write_word_in_description")
    if destructive_hint is True:
        reasons.append("destructive_hint")
    if read_only_hint is False:
        reasons.append("not_read_only_hint")
    return tuple(reasons)


def _params(schema: dict[str, Any]) -> tuple[list[ToolParam], bool]:
    props = schema.get("properties")
    req_raw = schema.get("required")
    required = {r for r in req_raw if isinstance(r, str)} if isinstance(req_raw, list) else set()
    out: list[ToolParam] = []
    seen: set[str] = set()
    if isinstance(props, dict):
        for raw_name, spec in list(props.items())[:200]:
            if not isinstance(raw_name, str):
                continue
            if sanitize_line(raw_name, NAME_MAX) in seen:
                continue  # names that collide once sanitised: keep the first
            spec = spec if isinstance(spec, dict) else {}
            kind = _kind(spec)
            desc = spec.get("description")
            name = sanitize_line(raw_name, NAME_MAX)
            seen.add(name)
            out.append(
                ToolParam(
                    name=name,
                    type=kind if isinstance(kind, str) and kind in _TYPES else "other",
                    required=raw_name in required,
                    description=sanitize_line(desc, PARAM_DESC_MAX)
                    if isinstance(desc, str)
                    else None,
                    selectable=name == raw_name and _ARG_RE.fullmatch(raw_name) is not None,
                )
            )
    out.sort(key=lambda p: not p.required)  # stable: required first, declared order within
    return out[:MAX_PARAMS], len(out) > MAX_PARAMS


def _pick_query(params: Sequence[ToolParam]) -> str | None:
    strings = [p for p in params if p.type == "string" and p.selectable]
    required = [p for p in strings if p.required]
    pool = required or ([] if any(p.required for p in params) else strings)
    by_name = {p.name.lower(): p.name for p in pool}
    for preferred in _QUERY_ARGS:
        if preferred in by_name:
            return by_name[preferred]
    return pool[0].name if len(pool) == 1 else None


def _pick_top_k(params: Sequence[ToolParam]) -> str | None:
    by_name = {
        p.name.lower().replace("_", ""): p.name
        for p in params
        if p.type in ("integer", "number") and p.selectable
    }
    return next((by_name[n] for n in _TOP_K_ARGS if n in by_name), None)


def _analyse(raw: RawTool) -> tuple[DiscoveredTool, str | None, str | None]:
    name = sanitize_line(raw.name, NAME_MAX)
    params, params_truncated = _params(raw.input_schema)
    sentence = _first_sentence(raw.description)
    name_tokens, desc_tokens = _tokens(raw.name), _tokens(sentence)
    query_arg, top_k_arg = _pick_query(params), _pick_top_k(params)

    reasons: list[DiscoveryReason] = []
    score = 0
    if name_tokens & _SEARCH_WORDS:
        score += 40
        reasons.append("name_search_word")
    if desc_tokens & _SEARCH_WORDS:
        score += 15
        reasons.append("desc_search_word")
    if raw.read_only_hint is True:
        score += 10
        reasons.append("read_only_hint")
    if query_arg is not None:
        score += 20
        reasons.append("has_query_arg")
    if top_k_arg is not None:
        score += 5
        reasons.append("has_top_k_arg")
    # review sends only the query and count args; another required arg would fail at call time
    if any(p.required and p.name not in (query_arg, top_k_arg) for p in params):
        score -= 30

    risk = write_risk_reasons(
        raw.name,
        raw.description,
        read_only_hint=raw.read_only_hint,
        destructive_hint=raw.destructive_hint,
    )
    write_risk = bool(risk)
    if "write_word_in_name" in risk or "write_word_in_description" in risk:
        reasons.append("write_word")
    if "destructive_hint" in risk:
        reasons.append("destructive_hint")
    if "not_read_only_hint" in risk:
        reasons.append("not_read_only_hint")
    if write_risk:
        score = min(score, 15)

    tool = DiscoveredTool(
        name=name,
        description=sanitize_line(raw.description, TOOL_DESC_MAX) if raw.description else None,
        params=params,
        params_truncated=params_truncated,
        write_risk=write_risk,
        score=max(0, min(100, score)),
        reasons=reasons,
        selectable=name == raw.name and _NAME_RE.fullmatch(raw.name) is not None,
        query_arg=query_arg,
        top_k_arg=top_k_arg,
        definition_sha256=tool_definition_sha256(
            raw.name, raw.description, raw.annotations, raw.input_schema
        ),
    )
    return tool, query_arg, top_k_arg


def _size(discovery: ToolDiscovery) -> int:
    return len(discovery.model_dump_json().encode("utf-8"))


def _trimmed(tool: DiscoveredTool) -> DiscoveredTool:
    """Drop every description and all but the first few params (required ones come first)."""
    return tool.model_copy(
        update={
            "description": None,
            "params": [
                p.model_copy(update={"description": None}) for p in tool.params[:_TRIMMED_PARAMS]
            ],
            "params_truncated": tool.params_truncated or len(tool.params) > _TRIMMED_PARAMS,
        }
    )


def _cap_size(discovery: ToolDiscovery) -> ToolDiscovery:
    """Shrink deterministically to ``MAX_DISCOVERY_BYTES``: drop the lowest-scored tools first
    (down to a floor), then trim descriptions and params from the tail. ``total_tools`` keeps
    the real count and ``truncated`` is set whenever anything was cut."""
    if _size(discovery) <= MAX_DISCOVERY_BYTES:
        return discovery
    tools = list(discovery.tools)
    while len(tools) > _MIN_KEPT_TOOLS and _size(discovery.model_copy(update={"tools": tools})) > (
        MAX_DISCOVERY_BYTES
    ):
        tools.pop()
    for i in range(len(tools) - 1, -1, -1):
        if _size(discovery.model_copy(update={"tools": tools})) <= MAX_DISCOVERY_BYTES:
            break
        tools[i] = _trimmed(tools[i])
    return discovery.model_copy(update={"tools": tools, "truncated": True})


def rank_tools(raw: Sequence[RawTool], *, truncated_by_provider: bool = False) -> ToolDiscovery:
    """Rank ``raw`` (score desc, name asc), cap it, and propose at most one mapping."""
    if not raw:
        return ToolDiscovery(status="empty", truncated=truncated_by_provider)
    # Names that collide once sanitised are one tool to the Admin: keep the riskiest.
    by_name: dict[str, tuple[DiscoveredTool, str | None, str | None]] = {}
    for item in map(_analyse, raw):
        old = by_name.get(item[0].name)
        if old is None or (item[0].write_risk and not old[0].write_risk):
            by_name[item[0].name] = item
    analysed = sorted(by_name.values(), key=lambda a: (-a[0].score, a[0].name))
    contract_server = any(r.name == TOOL_CONTRACT for r in raw)
    eligible = [
        a
        for a in analysed
        if not a[0].write_risk
        and a[0].selectable
        and a[1] is not None
        and a[0].score >= _SUGGEST_MIN_SCORE
    ]
    suggestion: ToolSuggestion | None = None
    if eligible and not contract_server:
        top, query_arg, top_k_arg = eligible[0]
        if len(eligible) == 1 or top.score - eligible[1][0].score >= _SUGGEST_LEAD:
            assert query_arg is not None  # eligible requires it
            suggestion = ToolSuggestion(
                search_tool=top.name,
                query_arg=query_arg,
                top_k_arg=top_k_arg,
                confidence="high" if top.score >= 70 else "medium",
            )
    return _cap_size(
        ToolDiscovery(
            status="ok",
            tools=[a[0] for a in analysed[:MAX_TOOLS]],
            total_tools=len(raw),
            truncated=truncated_by_provider or len(raw) > MAX_TOOLS,
            suggestion=suggestion,
        )
    )
