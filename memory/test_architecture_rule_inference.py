"""Unit tests for the pure candidate generator of the rule-inference job."""

from __future__ import annotations

import logging
from typing import Any

import pytest

import memory.architecture_rule_inference as inference
from memory.architecture_rule_inference import (
    ArchitectureRuleInferenceJobDependencies,
    ArchitectureRuleInferenceJobFailedError,
    ImportAggregation,
    ImportEdge,
    RuleCandidate,
    generate_candidates,
    run_architecture_rule_inference_job,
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


_REPO = "11111111-1111-1111-1111-111111111111"
_ORG = "22222222-2222-2222-2222-222222222222"


class _Reader:
    def __init__(self, aggregation: ImportAggregation) -> None:
        self._aggregation = aggregation

    async def aggregate(self, *, repo_id: str) -> ImportAggregation:
        return self._aggregation


class _Store:
    def __init__(self) -> None:
        self.created: list[Any] = []

    async def existing_boundary_pairs(self, *, repo_id: str) -> frozenset[tuple[str, str]]:
        return frozenset()

    async def create_proposals(self, *, repo_id: str, candidates: Any) -> Any:
        self.created.extend(candidates)
        return inference.ProposalWriteResult(created=len(candidates), pending_inferred=0)


def _deps(
    aggregation: ImportAggregation, store: _Store
) -> ArchitectureRuleInferenceJobDependencies:
    return ArchitectureRuleInferenceJobDependencies(
        reader=_Reader(aggregation), store=store, enabled=True, imports_enabled=True
    )


class _BoomCounter:
    def add(self, *_: Any, **__: Any) -> None:
        raise RuntimeError("exporter down")


@pytest.mark.asyncio
async def test_a_malformed_payload_fails_the_job_with_a_typed_error_and_writes_nothing() -> None:
    store = _Store()
    deps = _deps(_agg({"domain": 5}), store)

    with pytest.raises(ArchitectureRuleInferenceJobFailedError) as excinfo:
        await run_architecture_rule_inference_job({"org_id": "nope"}, deps)

    assert excinfo.value.detail == "invalid payload"
    assert store.created == []


@pytest.mark.asyncio
async def test_a_run_with_no_qualifying_candidates_reports_no_candidates_and_writes_nothing() -> (
    None
):
    store = _Store()
    deps = _deps(_agg({"domain": 5, "adapter": 5}), store)  # packages, but no edges

    outcome = await run_architecture_rule_inference_job({"org_id": _ORG, "repo_id": _REPO}, deps)

    assert outcome == "no_candidates"
    assert store.created == []


@pytest.mark.asyncio
async def test_a_telemetry_failure_never_changes_the_job_outcome(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(inference, "_runs_counter", _BoomCounter())
    store = _Store()
    agg = _agg({"domain": 5, "adapter": 5}, ImportEdge("adapter", "domain", False, 5, 9))

    with caplog.at_level(logging.WARNING, logger=inference.logger.name):
        outcome = await run_architecture_rule_inference_job(
            {"org_id": _ORG, "repo_id": _REPO}, _deps(agg, store)
        )

    assert outcome == "proposed"
    assert [(c.source_pattern, c.target_pattern) for c in store.created] == [("domain", "adapter")]
    assert "telemetry failed" in caplog.text
