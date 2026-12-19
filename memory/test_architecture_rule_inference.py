"""Unit tests for the pure candidate generator of the rule-inference job."""

from __future__ import annotations

from memory.architecture_rule_inference import (
    ImportAggregation,
    ImportEdge,
    RuleCandidate,
    generate_candidates,
    select_proposals,
)


def _agg(packages: dict[str, int], *edges: ImportEdge) -> ImportAggregation:
    return ImportAggregation(package_files=packages, edges=edges)


def _pairs(agg: ImportAggregation) -> list[tuple[str, str]]:
    return [(c.source_pattern, c.target_pattern) for c in generate_candidates(agg)]


def test_one_way_layering_proposes_the_forbidden_direction() -> None:
    agg = _agg({"domain": 5, "adapter": 5}, ImportEdge("adapter", "domain", False, 5, 9))
    assert _pairs(agg) == [("domain", "adapter")]
    assert generate_candidates(agg)[0] == RuleCandidate("domain", "adapter", 9, 5)


def test_exactly_the_minimum_file_count_qualifies_and_one_fewer_does_not() -> None:
    edge = ImportEdge("adapter", "domain", False, 1, 1)
    assert _pairs(_agg({"domain": 5, "adapter": 1}, edge)) == [("domain", "adapter")]
    assert _pairs(_agg({"domain": 4, "adapter": 1}, edge)) == []


def test_a_reverse_import_means_no_proposal() -> None:
    agg = _agg(
        {"domain": 5, "adapter": 5},
        ImportEdge("adapter", "domain", False, 5, 5),
        ImportEdge("domain", "adapter", False, 1, 1),
    )
    assert _pairs(agg) == []


def test_unrelated_packages_are_not_proposed() -> None:
    assert _pairs(_agg({"domain": 5, "adapter": 5})) == []


def test_external_root_is_proposed_when_enough_files_elsewhere_import_it() -> None:
    agg = _agg(
        {"domain": 5, "adapter": 5},
        ImportEdge("adapter", "requests", True, 5, 7),
    )
    assert _pairs(agg) == [("domain", "requests")]


def test_external_root_needs_the_minimum_files_elsewhere() -> None:
    agg = _agg({"domain": 5, "adapter": 5}, ImportEdge("adapter", "requests", True, 4, 7))
    assert _pairs(agg) == []


def test_external_root_not_proposed_for_a_package_that_imports_it() -> None:
    agg = _agg(
        {"domain": 5, "adapter": 5, "api": 5},
        ImportEdge("adapter", "requests", True, 3, 3),
        ImportEdge("api", "requests", True, 3, 3),
    )
    assert _pairs(agg) == [("domain", "requests")]


def test_external_root_needs_half_of_the_other_packages_to_import_it() -> None:
    pkgs = {"a": 5, "b": 5, "c": 5, "d": 5, "e": 5}
    one = _agg(pkgs, ImportEdge("b", "requests", True, 9, 9))  # 1 of 4 others
    assert _pairs(one) == []
    two = _agg(
        pkgs,
        ImportEdge("b", "requests", True, 5, 5),
        ImportEdge("c", "requests", True, 5, 5),
    )  # 2 of 4 others for a, d, e
    assert sorted(_pairs(two)) == [("a", "requests"), ("d", "requests"), ("e", "requests")]


def test_external_root_naming_an_internal_package_is_ignored() -> None:
    agg = _agg({"domain": 5, "adapter": 5}, ImportEdge("adapter", "domain", True, 5, 5))
    assert _pairs(agg) == []


def test_ranked_by_evidence_and_unsafe_patterns_are_dropped() -> None:
    agg = _agg(
        {"a": 5, "b": 5, "c": 5},
        ImportEdge("b", "a", False, 1, 2),
        ImportEdge("c", "a", False, 1, 9),
        ImportEdge("c", "bad\x00root", True, 5, 20),
    )
    ranked = _pairs(agg)
    assert ranked[:2] == [("a", "c"), ("a", "b")]
    assert all("\x00" not in target for _, target in ranked)


def test_select_skips_existing_pairs_in_any_status_then_caps() -> None:
    cands = [RuleCandidate("a", f"t{i}", 10 - i, 5) for i in range(5)]
    picked = select_proposals(cands, frozenset({("a", "t0")}), cap=2)
    assert [c.target_pattern for c in picked] == ["t1", "t2"]
    assert (
        select_proposals(cands, frozenset((c.source_pattern, c.target_pattern) for c in cands))
        == []
    )
