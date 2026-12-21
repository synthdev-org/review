"""Unit tests for ``review.architecture_rule.change_total`` (in-memory OTel reader, no I/O)."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import HTTPException
from opentelemetry import metrics
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader, NumberDataPoint
from opentelemetry.sdk.resources import Resource

from adapter.telemetry.conftest import (
    reset_otel_global_providers as _reset_otel_global_providers,  # noqa: F401
)
from apps.admin_api.architecture_rule_routes import _counted


@pytest.fixture
def reader(reset_otel_global_providers: None) -> Iterator[InMemoryMetricReader]:
    reader = InMemoryMetricReader()
    provider = MeterProvider(resource=Resource.create({}), metric_readers=[reader])
    metrics.set_meter_provider(provider)
    yield reader
    provider.shutdown()


def _points(reader: InMemoryMetricReader) -> dict[tuple[str, str], float]:
    data = reader.get_metrics_data()
    assert data is not None
    return {
        (str((p.attributes or {})["action"]), str((p.attributes or {})["outcome"])): p.value
        for rm in data.resource_metrics
        for sm in rm.scope_metrics
        for m in sm.metrics
        if m.name == "review.architecture_rule.change_total"
        for p in m.data.data_points
        if isinstance(p, NumberDataPoint)
    }


def test_counted_labels_ok_http_errors_and_unexpected_errors(
    reader: InMemoryMetricReader,
) -> None:
    with _counted("approved"):
        pass
    for status, action in ((404, "enabled"), (409, "created"), (422, "edited"), (500, "deleted")):
        with pytest.raises(HTTPException), _counted(action):
            raise HTTPException(status_code=status)
    with pytest.raises(ValueError), _counted("rejected"):
        raise ValueError

    assert _points(reader) == {
        ("approve", "ok"): 1,
        ("enable", "not_found"): 1,
        ("create", "conflict"): 1,
        ("edit", "validation_rejected"): 1,
        ("delete", "store_error"): 1,
        ("reject", "store_error"): 1,
    }
