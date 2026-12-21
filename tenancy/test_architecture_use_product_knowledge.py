"""Unit tests for tenancy.architecture_use_product_knowledge: the fail-closed reader."""

from __future__ import annotations

import asyncio

import pytest

from tenancy.architecture_use_product_knowledge import FailClosedArchitectureKnowledgeResolver
from tenancy.settings import SettingRow

_ORG = "org-1"
_REPO = "repo-1"
_KEY = "architecture_use_product_knowledge"


def _row(org_id: str | None, value: dict[str, object], repo_id: str | None = None) -> SettingRow:
    return SettingRow(org_id=org_id, repo_id=repo_id, team_id=None, key=_KEY, value=value)


class _Reader:
    def __init__(self, rows: tuple[SettingRow, ...] = (), error: Exception | None = None) -> None:
        self.rows = rows
        self.error = error
        self.calls: list[tuple[str, str | None, str | None]] = []

    async def list_rows_for_key(
        self, *, key: str, org_id: str | None, repo_id: str | None
    ) -> tuple[SettingRow, ...]:
        self.calls.append((key, org_id, repo_id))
        if self.error:
            raise self.error
        return self.rows


@pytest.mark.asyncio
async def test_absent_setting_is_off() -> None:
    assert await FailClosedArchitectureKnowledgeResolver(_Reader()).enabled(_ORG, _REPO) is False


@pytest.mark.asyncio
async def test_org_row_enables_and_reads_at_repo_scope() -> None:
    reader = _Reader((_row(_ORG, {"enabled": True}),))

    assert await FailClosedArchitectureKnowledgeResolver(reader).enabled(_ORG, _REPO) is True
    assert reader.calls == [(_KEY, _ORG, _REPO)]


@pytest.mark.asyncio
async def test_repo_row_overrides_org_and_platform_rows() -> None:
    reader = _Reader(
        (
            _row(None, {"enabled": True}),
            _row(_ORG, {"enabled": True}),
            _row(_ORG, {"enabled": False}, repo_id=_REPO),
        )
    )

    assert await FailClosedArchitectureKnowledgeResolver(reader).enabled(_ORG, _REPO) is False


@pytest.mark.asyncio
async def test_another_repos_row_is_ignored() -> None:
    reader = _Reader((_row(_ORG, {"enabled": True}, repo_id="other"),))

    assert await FailClosedArchitectureKnowledgeResolver(reader).enabled(_ORG, _REPO) is False


@pytest.mark.asyncio
async def test_invalid_row_fails_closed() -> None:
    reader = _Reader((_row(_ORG, {"enabled": "yes please"}),))

    assert await FailClosedArchitectureKnowledgeResolver(reader).enabled(_ORG, _REPO) is False


@pytest.mark.asyncio
async def test_store_error_and_timeout_fail_closed() -> None:
    erroring = FailClosedArchitectureKnowledgeResolver(_Reader(error=RuntimeError("db")))
    assert await erroring.enabled(_ORG, _REPO) is False

    class _Slow(_Reader):
        async def list_rows_for_key(
            self, *, key: str, org_id: str | None, repo_id: str | None
        ) -> tuple[SettingRow, ...]:
            await asyncio.sleep(1)
            return ()

    slow = FailClosedArchitectureKnowledgeResolver(_Slow(), timeout_seconds=0.01)
    assert await slow.enabled(_ORG, _REPO) is False
