"""Unit tests for the ``review.architecture_rule.count`` gauge (in-memory OTel reader, no I/O)."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest
from opentelemetry import metrics
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader, NumberDataPoint
from opentelemetry.sdk.resources import Resource

from adapter.telemetry.conftest import (
    reset_otel_global_providers as _reset_otel_global_providers,  # noqa: F401
)
from apps.worker.rule_inventory import RuleInventoryGauge


@pytest.fixture
def reader(reset_otel_global_providers: None) -> Iterator[InMemoryMetricReader]:
    reader = InMemoryMetricReader()
    provider = MeterProvider(resource=Resource.create({}), metric_readers=[reader])
    metrics.set_meter_provider(provider)
    yield reader
    provider.shutdown()


def _gauge(reader: InMemoryMetricReader) -> dict[tuple[str, str], float]:
    data = reader.get_metrics_data()
    if data is None:
        return {}
    return {
        (str((p.attributes or {})["status"]), str((p.attributes or {})["kind"])): p.value
        for rm in data.resource_metrics
        for sm in rm.scope_metrics
        for m in sm.metrics
        if m.name == "review.architecture_rule.count"
        for p in m.data.data_points
        if isinstance(p, NumberDataPoint)
    }


@pytest.mark.asyncio
async def test_gauge_reports_zero_filled_counts_and_keeps_the_last_value_on_failure(
    reader: InMemoryMetricReader,
) -> None:
    results: list[dict[tuple[str, str], int] | Exception] = [
        {("pending", "boundary"): 3},
        RuntimeError("db down"),
    ]

    async def count_rules() -> dict[tuple[str, str], int]:
        item = results.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    gauge = RuleInventoryGauge(count_rules)
    assert _gauge(reader) == {}  # nothing before the first poll

    await gauge.refresh()
    seen = _gauge(reader)
    assert seen[("pending", "boundary")] == 3
    assert seen[("approved", "guidance")] == 0
    assert len(seen) == 6

    with pytest.raises(RuntimeError):
        await gauge.refresh()
    assert _gauge(reader) == seen


@pytest.mark.asyncio
async def test_a_failed_poll_is_counted(reader: InMemoryMetricReader) -> None:
    async def count_rules() -> dict[tuple[str, str], int]:
        raise RuntimeError("db down")

    gauge = RuleInventoryGauge(count_rules, interval_seconds=0.01)
    task = asyncio.create_task(gauge.run_forever())
    await asyncio.sleep(0.05)
    task.cancel()
    data = reader.get_metrics_data()
    points = [
        p.value  # type: ignore[union-attr]
        for rm in (data.resource_metrics if data else [])
        for sm in rm.scope_metrics
        for m in sm.metrics
        if m.name == "review.architecture_rule.inventory_refresh_failed_total"
        for p in m.data.data_points
    ]
    assert points and points[0] >= 1
