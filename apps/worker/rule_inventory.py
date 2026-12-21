"""apps.worker.rule_inventory — the ``review.architecture_rule.count`` gauge.

An observable-gauge callback is synchronous, so a background task polls the DB
and the callback reads the last result. Every replica reports the same global
number: aggregate with ``max``, not ``sum``.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterable

from opentelemetry import metrics
from opentelemetry.metrics import CallbackOptions, Observation

logger = logging.getLogger(__name__)

_STATUSES = ("pending", "approved", "rejected")
_KINDS = ("boundary", "guidance")


class RuleInventoryGauge:
    def __init__(
        self,
        count_rules: Callable[[], Awaitable[dict[tuple[str, str], int]]],
        *,
        interval_seconds: float = 60.0,
    ) -> None:
        self._count_rules = count_rules
        self._interval = interval_seconds
        self._counts: dict[tuple[str, str], int] = {}
        meter = metrics.get_meter("review.architecture_rule")
        self._refresh_failed = meter.create_counter(
            "review.architecture_rule.inventory_refresh_failed_total",
            description="Failed inventory polls; the count gauge keeps its last (stale) value.",
        )
        meter.create_observable_gauge(
            "review.architecture_rule.count",
            callbacks=[self._observe],
            description="Architecture rules by status and kind (pending = unreviewed proposals).",
        )

    def _observe(self, _options: CallbackOptions) -> Iterable[Observation]:
        return [
            Observation(n, {"status": status, "kind": kind})
            for (status, kind), n in self._counts.items()
        ]

    async def refresh(self) -> None:
        found = await self._count_rules()
        # Zero-fill, so an emptied bucket reads 0 rather than going stale or absent.
        self._counts = {(s, k): found.get((s, k), 0) for s in _STATUSES for k in _KINDS}

    async def run_forever(self) -> None:
        while True:
            try:
                await self.refresh()
            except Exception:  # a failed poll keeps the last value; telemetry only
                self._refresh_failed.add(1)
                logger.warning("architecture rule inventory refresh failed", exc_info=True)
            await asyncio.sleep(self._interval)
