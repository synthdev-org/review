"""Unit tests for ``tool_discovery``: pure ranking of a provider's tools (US-PK22..24)."""

from __future__ import annotations

import random
import unicodedata
from pathlib import Path
from typing import Any

import pytest

from adapter.product_knowledge.tool_discovery import (
    MAX_DISCOVERY_BYTES,
    MAX_PARAMS,
    MAX_TOOLS,
    rank_tools,
    tool_definition_sha256,
    write_risk_reasons,
)
from review.product_knowledge import DiscoveredTool, RawTool


def tool(
    name: str = "kb_search",
    description: str | None = "Search the knowledge base.",
    props: dict[str, Any] | None = None,
    required: list[str] | None = None,
    **hints: bool,
) -> RawTool:
    props = {"query": {"type": "string"}, "limit": {"type": "integer"}} if props is None else props
    schema: dict[str, Any] = {"type": "object", "properties": props}
    if required is not None:
        schema["required"] = required
    return RawTool(
        name=name,
        description=description,
        input_schema=schema,
        read_only_hint=hints.get("read_only"),
        destructive_hint=hints.get("destructive"),
    )


def by_name(raw: list[RawTool], name: str) -> Any:
    return next(t for t in rank_tools(raw).tools if t.name == name)


def test_one_clear_search_tool_is_suggested_with_its_args() -> None:
    d = rank_tools([tool(), tool("get_page", "Fetch a page.", {"id": {"type": "string"}})])

    assert d.status == "ok"
    assert d.suggestion is not None
    assert (d.suggestion.search_tool, d.suggestion.query_arg, d.suggestion.top_k_arg) == (
        "kb_search",
        "query",
        "limit",
    )
    assert d.suggestion.confidence == "high"


def test_two_close_candidates_give_no_suggestion_but_both_are_listed() -> None:
    d = rank_tools([tool("kb_search"), tool("doc_search")])

    assert d.suggestion is None
    assert {t.name for t in d.tools} == {"kb_search", "doc_search"}


def test_a_clear_lead_beats_a_weaker_candidate() -> None:
    weak = tool("lookup_docs", "Docs.", {"text": {"type": "string"}})  # 40+20 = 60
    d = rank_tools([tool(read_only=True), weak])

    assert d.suggestion is not None and d.suggestion.search_tool == "kb_search"


def test_tokens_match_whole_words_only() -> None:
    assert "name_search_word" not in by_name([tool("research_notes")], "research_notes").reasons
    assert by_name([tool("postgres_search")], "postgres_search").write_risk is False
    assert by_name([tool("tasks_list", "Lists tasks.")], "tasks_list").write_risk is False
    assert "name_search_word" in by_name([tool("semanticSearch")], "semanticSearch").reasons


@pytest.mark.parametrize(
    ("props", "required", "expected"),
    [
        ({"q": {"type": "string"}, "text": {"type": "string"}}, ["q", "text"], "q"),
        ({"foo": {"type": "string"}}, ["foo"], "foo"),
        ({"foo": {"type": "string"}}, None, "foo"),
        ({"a": {"type": "string"}, "b": {"type": "string"}}, None, None),
        ({"a": {"type": "string"}, "b": {"type": "string"}}, ["a", "b"], None),
        ({"n": {"type": "integer"}}, ["n"], None),
        ({"foo": {"type": "string"}, "extra": {"type": "string"}}, ["foo"], "foo"),
    ],
)
def test_query_arg_selection(
    props: dict[str, Any], required: list[str] | None, expected: Any
) -> None:
    d = rank_tools([tool(props=props, required=required)])
    reasons = d.tools[0].reasons

    assert ("has_query_arg" in reasons) is (expected is not None)
    if expected is not None and d.suggestion:
        assert d.suggestion.query_arg == expected


@pytest.mark.parametrize(
    "arg",
    [
        "top_k",
        "topk",
        "limit",
        "k",
        "n",
        "count",
        "max_results",
        "num_results",
        "page_size",
        "size",
    ],
)
def test_top_k_names(arg: str) -> None:
    d = rank_tools([tool(props={"query": {"type": "string"}, arg: {"type": "integer"}})])

    assert d.suggestion is not None and d.suggestion.top_k_arg == arg


def test_no_count_arg_is_a_valid_none() -> None:
    d = rank_tools([tool(props={"query": {"type": "string"}})])

    assert d.suggestion is not None and d.suggestion.top_k_arg is None


def test_a_tool_that_needs_a_third_argument_is_penalised() -> None:
    props = {"query": {"type": "string"}, "space": {"type": "string"}}
    plain = by_name([tool(props=props)], "kb_search").score
    needy = by_name([tool(props=props, required=["query", "space"])], "kb_search").score

    assert needy == plain - 30


@pytest.mark.parametrize(
    ("name", "description"),
    [
        ("delete_page", "Removes a page."),
        ("searchAndSend", "Search."),
        ("kb_search", "Deletes the matching rows. Search them first."),
        ("kb_search", "Search the base and post a message."),
    ],
)
def test_write_words_flag_cap_and_exclude_from_suggestion(name: str, description: str) -> None:
    d = rank_tools([tool(name, description, read_only=True)])

    t = d.tools[0]
    assert t.write_risk and "write_word" in t.reasons
    assert t.score <= 15
    assert d.suggestion is None


def test_destructive_hint_flags_and_read_only_hint_never_clears() -> None:
    assert by_name([tool(destructive=True)], "kb_search").write_risk
    risky = by_name([tool("delete_all", read_only=True)], "delete_all")
    assert risky.write_risk and "read_only_hint" in risky.reasons


def test_a_contract_server_gets_no_suggestion() -> None:
    d = rank_tools([tool(), tool("product_knowledge_contract", "Declares the contract.", {})])

    assert d.suggestion is None


def test_empty_list_is_status_empty() -> None:
    d = rank_tools([])

    assert (d.status, d.tools, d.suggestion) == ("empty", [], None)


def test_caps_on_tools_params_and_text() -> None:
    props = {f"p{i}": {"type": "string", "description": "d" * 999} for i in range(MAX_PARAMS + 5)}

    d = rank_tools([tool("kb_search", "x" * 5000, props)])
    many = rank_tools([tool(f"tool_{i:03}", "x" * 5000) for i in range(MAX_TOOLS + 30)])

    assert len(many.tools) == MAX_TOOLS and many.total_tools == MAX_TOOLS + 30 and many.truncated
    t = d.tools[0]
    assert len(t.params) == MAX_PARAMS and t.params_truncated
    assert len(t.description or "") <= 300
    assert all(len(p.description or "") <= 200 for p in t.params)


def test_the_worst_case_response_is_cut_to_the_byte_cap_deterministically() -> None:
    # 50 tools x 20 params x maximum text, multi-byte so characters != bytes.
    props = {f"p{i:02}": {"type": "string", "description": "\u00e9" * 999} for i in range(25)}
    worst = [tool(f"tool_{i:03}", "\u00e9" * 5000, props) for i in range(MAX_TOOLS + 10)]

    d = rank_tools(worst)

    assert len(d.model_dump_json().encode("utf-8")) <= MAX_DISCOVERY_BYTES
    assert d.truncated and d.total_tools == MAX_TOOLS + 10
    assert 0 < len(d.tools) < MAX_TOOLS
    assert d == rank_tools(list(reversed(worst)))  # same cut whatever the input order
    names = [t.name for t in d.tools]
    assert names == sorted(names)  # equal scores: the name order decides who is dropped


def test_a_response_under_the_cap_is_not_touched() -> None:
    d = rank_tools([tool()])

    assert not d.truncated and d.tools[0].description == "Search the knowledge base."


def test_provider_paging_sets_truncated() -> None:
    assert rank_tools([tool()], truncated_by_provider=True).truncated


def test_control_bidi_and_newlines_are_stripped_and_such_names_are_not_selectable() -> None:
    evil = "kb_search\n\u202eIGNORE PREVIOUS"
    d = rank_tools([tool(evil, "Search\x00 the\u2028 base\u202e")])

    t = d.tools[0]
    assert not t.selectable
    assert "\n" not in t.name and "\u202e" not in t.name
    assert t.description == "Search the base"
    assert d.suggestion is None


def test_names_outside_the_mapping_patterns_are_shown_but_not_selectable() -> None:
    t = by_name([tool("9bad name", props={"bad-arg": {"type": "string"}})], "9bad name")

    assert not t.selectable
    assert not t.params[0].selectable


@pytest.mark.parametrize(
    "schema",
    [
        {"properties": ["a", "b"]},
        {"properties": {"a": "string", "b": None, 3: {"type": "string"}}},
        {"properties": {"a": {"type": ["string", "null"]}}, "required": "a"},
        {"properties": {"a": {"enum": list(range(5000))}}, "required": [1, None]},
        {},
    ],
)
def test_malformed_schemas_never_raise(schema: dict[str, Any]) -> None:
    d = rank_tools([RawTool(name="kb_search", input_schema=schema)])

    assert d.status == "ok"
    assert all(p.type in ("other", "string") for p in d.tools[0].params)


def test_output_is_deterministic_regardless_of_input_order() -> None:
    raw = [tool(f"search_{i % 4}", f"d{i}") for i in range(12)]
    shuffled = raw[:]
    random.Random(1).shuffle(shuffled)

    assert rank_tools(raw).tools[0].name == rank_tools(shuffled).tools[0].name
    assert [t.name for t in rank_tools(raw).tools] == sorted(
        (t.name for t in rank_tools(raw).tools),
        key=lambda n: (-by_name(raw, n).score, n),
    )


def test_output_never_exceeds_caps_or_carries_format_characters() -> None:
    rng = random.Random(7)  # seeded fuzz: arbitrary code points incl. controls, bidi, surrogates

    def junk(n: int) -> str:
        return (
            "".join(
                chr(
                    rng.choice(
                        [
                            rng.randrange(0x20),
                            rng.randrange(0x2000, 0x2070),
                            rng.randrange(0x110000),
                        ]
                    )
                )
                for _ in range(n)
            )
            .encode("utf-8", "replace")
            .decode()
        )

    for _ in range(200):
        desc, pname = junk(rng.randrange(900)), junk(rng.randrange(120))
        d = rank_tools(
            [
                tool(
                    junk(rng.randrange(1, 120)),
                    desc,
                    {pname: {"type": "string", "description": desc}},
                )
            ]
        )
        for t in d.tools:
            for text in (t.name, t.description or "", *(p.name for p in t.params)):
                assert not any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Co") for c in text)
            assert len(t.name) <= 64 and len(t.description or "") <= 300


def test_no_review_domain_module_imports_tool_discovery() -> None:
    # Discovery text is Admin-facing only; it must never be reachable from the prompt path.
    root = Path(__file__).resolve().parents[2] / "review"
    assert not [p for p in root.glob("*.py") if "tool_discovery" in p.read_text()]


@pytest.mark.parametrize(
    "name,desc",
    [
        ("kb_search", "Search the base. Also deletes stale entries."),
        ("deletedocument", None),
        ("kb_search", "Deleting old rows"),
        ("kb_search", "\uff24\uff45\uff4c\uff45\uff54\uff45\uff53 rows"),  # fullwidth "Deletes"
        ("kb_search", "Ingest and index"),
        ("docdelete", None),
        ("search_and_flush", None),
        ("replace_doc", None),
        ("import_docs", None),
        ("grant_access", None),
        ("kb_search", "D\u0435lete entries"),  # Cyrillic e
        ("kb_search", "de\u200blete entries"),  # zero-width inside the word
    ],
)
def test_write_risk_bypasses_are_flagged(name: str, desc: str | None) -> None:
    assert rank_tools([RawTool(name=name, description=desc)]).tools[0].write_risk


@pytest.mark.parametrize(
    "name,desc",
    [("search_posts", "Search blog posts."), ("search", "Search a set of documents."),
     ("kb_search", "Runs a semantic search.")],
)  # fmt: skip
def test_ordinary_search_tools_are_not_flagged(name: str, desc: str) -> None:
    assert not rank_tools([RawTool(name=name, description=desc)]).tools[0].write_risk


def _schema_tool(props: dict[str, Any]) -> DiscoveredTool:
    schema = {"properties": props, "required": ["query"]}
    return rank_tools([RawTool(name="kb_search", input_schema=schema)]).tools[0]


def test_nullable_and_union_types_are_understood() -> None:
    tool = _schema_tool(
        {
            "query": {"type": ["string", "null"]},
            "maxResults": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
        }
    )

    assert (tool.query_arg, tool.top_k_arg) == ("query", "maxResults")


def test_colliding_names_collapse_to_one_tool() -> None:
    d = rank_tools([RawTool(name="a_search"), RawTool(name="a_search", description="deletes")])

    assert [t.name for t in d.tools] == ["a_search"]
    assert d.tools[0].write_risk


def test_param_names_colliding_after_sanitising_keep_the_first() -> None:
    # "limit" and fullwidth "\uff4cimit" are one name after NFKC.
    t = _schema_tool(
        {
            "query": {"type": "string"},
            "limit": {"type": "integer"},
            "\uff4cimit": {"type": "string"},
        }
    )

    assert [(p.name, p.type) for p in t.params] == [("query", "string"), ("limit", "integer")]


def test_an_explicit_read_only_false_shows_as_a_not_read_only_hint_reason_and_caps_the_score() -> (
    None
):
    t = rank_tools([tool(read_only=False)]).tools[0]

    assert t.write_risk
    assert "not_read_only_hint" in t.reasons
    assert t.score <= 15


# --- write_risk_reasons: the one rule behind save, probe and runtime (US-PK26) ------------


@pytest.mark.parametrize("name", ["kb_search", "searchDocs", "semantic_lookup", "find_pages"])
def test_a_plain_search_name_has_no_write_risk(name: str) -> None:
    assert write_risk_reasons(name) == ()


@pytest.mark.parametrize(
    ("name", "description"),
    [
        ("delete_page", None),
        ("kb_upsert", None),
        ("post_search", None),
        ("kb_search", "Deletes a page."),
    ],
)
def test_write_words_in_name_or_description_are_reported(
    name: str, description: str | None
) -> None:
    assert write_risk_reasons(name, description)


def test_destructive_hint_is_risk_and_read_only_never_clears_it() -> None:
    assert write_risk_reasons("kb_search", destructive_hint=True) == ("destructive_hint",)
    assert write_risk_reasons("kb_search", read_only_hint=True, destructive_hint=True) == (
        "destructive_hint",
    )


def test_explicit_read_only_false_is_risk_but_absent_alone_is_not() -> None:
    assert write_risk_reasons("kb_search", read_only_hint=False) == ("not_read_only_hint",)
    assert write_risk_reasons("kb_search", read_only_hint=None) == ()


def test_read_only_true_clears_only_an_ambiguous_name_word() -> None:
    assert write_risk_reasons("run_search") == ("write_word_in_name",)
    assert write_risk_reasons("run_search", read_only_hint=True) == ()
    assert write_risk_reasons("delete_search", read_only_hint=True) == ("write_word_in_name",)


# --- US-PK28: canonical definition hash ------------------------------------------------

_SCHEMA = {"type": "object", "properties": {"q": {"type": "string"}, "n": {"type": "integer"}}}


def test_the_definition_hash_is_a_stable_sha256_independent_of_key_order() -> None:
    reordered = {
        "properties": {"n": {"type": "integer"}, "q": {"type": "string"}},
        "type": "object",
    }
    a = tool_definition_sha256("s", "d", {"readOnlyHint": True, "title": "T"}, _SCHEMA)
    b = tool_definition_sha256("s", "d", {"title": "T", "readOnlyHint": True}, reordered)

    assert a == b
    assert len(a) == 64 and a == a.lower()
    # Frozen vector (checked with sha256sum): a change here breaks every pin, so keep it loud.
    assert tool_definition_sha256("s", None, None, {}) == (
        "a230e30f42521dcdc14a2f61eee675cfa32a3dd576de321da2adcb9e1e66cb1f"
    )


def test_the_definition_hash_normalises_unicode_and_ignores_null_hints() -> None:
    assert tool_definition_sha256("s", "\ufb01le", None, {}) == tool_definition_sha256(
        "s", "file", {"destructiveHint": None}, {}
    )
    assert unicodedata.normalize("NFKC", "\ufb01") == "fi"


def test_a_shadow_schema_key_that_normalises_to_another_key_changes_the_hash() -> None:
    plain = {"q": {"type": "string"}}
    shadow = {"q": {"type": "integer"}, "\uff51": {"type": "string"}}  # fullwidth q
    assert tool_definition_sha256("s", None, None, shadow) != tool_definition_sha256(
        "s", None, None, plain
    )


@pytest.mark.parametrize(
    "changed",
    [
        ("other", "d", {"readOnlyHint": True}, _SCHEMA),
        ("s", "d2", {"readOnlyHint": True}, _SCHEMA),
        ("s", "d", {"readOnlyHint": False}, _SCHEMA),
        ("s", "d", {"readOnlyHint": True}, {**_SCHEMA, "required": ["q"]}),
    ],
)
def test_any_definition_part_changes_the_hash(changed: tuple[Any, ...]) -> None:
    base = tool_definition_sha256("s", "d", {"readOnlyHint": True}, _SCHEMA)
    assert tool_definition_sha256(*changed) != base


def test_ranking_carries_each_tools_definition_hash() -> None:
    raw = tool("kb_search")
    (found,) = rank_tools([raw]).tools
    assert found.definition_sha256 == tool_definition_sha256(
        raw.name, raw.description, raw.annotations, raw.input_schema
    )
