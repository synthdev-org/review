"""Unit tests for the pure evidence filter (spec US-A6)."""

from __future__ import annotations

from review.architecture_evidence import (
    MAX_QUESTION_FINDINGS,
    EvidenceResult,
    QuestionItem,
    filter_by_evidence,
)

_ADDED = {"a.py": "now = datetime.now()\nreturn now"}
_COMMENTABLE = {"a.py": frozenset({1, 2})}


def _run(*items: QuestionItem) -> EvidenceResult:
    return filter_by_evidence(
        list(items),
        bundle_ids={1, 2},
        rule_texts={"r1": "prefer passing the clock in"},
        added_text=_ADDED,
        commentable=_COMMENTABLE,
    )


def _item(**kw: object) -> QuestionItem:
    return QuestionItem(**{"file": "a.py", "line": 1, "message": "m", **kw})


def test_each_evidence_kind_keeps_and_nothing_drops() -> None:
    out = _run(
        _item(context_item_ids=[1, 99]),
        _item(diff_quote="now  =  datetime.now()"),
        _item(rule_ids=["r1"]),
    )
    assert out.dropped == 0
    assert out.findings[0].context_ref_ids == (1,)
    assert "prefer passing the clock in" in out.findings[2].message


def test_unsupported_unknown_short_quote_and_unchanged_file_are_dropped() -> None:
    out = _run(
        _item(),
        _item(context_item_ids=[99]),
        _item(rule_ids=["nope"]),
        _item(diff_quote="now"),
        _item(diff_quote="not in the diff at all"),
        _item(file="other.py", context_item_ids=[1]),
    )
    assert out.findings == [] and out.dropped == 6


def test_severity_is_capped_defaulted_and_line_anchored_only_when_commentable() -> None:
    out = _run(
        _item(severity="critical", context_item_ids=[1]),
        _item(context_item_ids=[1], line=50),
    )
    assert [f.severity for f in out.findings] == ["medium", "low"]
    assert [f.line for f in out.findings] == [1, None]
    assert all(f.source == "llm" and f.category == "architecture" for f in out.findings)


def test_findings_are_capped() -> None:
    out = _run(*[_item(context_item_ids=[1])] * (MAX_QUESTION_FINDINGS + 3))
    assert len(out.findings) == MAX_QUESTION_FINDINGS
    assert (out.dropped, out.over_cap) == (0, 3)  # the cap is not an evidence drop


def test_the_cap_keeps_the_most_severe_findings_not_the_first_ones() -> None:
    out = _run(
        *[_item(context_item_ids=[1], severity="low", message=f"m{i}") for i in range(10)],
        _item(context_item_ids=[1], severity="medium", message="the-high-one"),
    )
    assert len(out.findings) == MAX_QUESTION_FINDINGS
    assert out.findings[0].message == "the-high-one"
    assert out.findings[1].message == "m0"  # stable within a severity
    assert [f.message for f in out.findings][-1] == "m8"
    assert out.over_cap == 1
