"""tenancy.architecture_use_product_knowledge: the runtime reader of the
``architecture_use_product_knowledge`` setting (ADR-0018), consumed by
``review.architecture_review`` through its own ``ArchitectureKnowledgeGate``
Protocol. Same shape as ``tenancy.show_nits`` but resolved down to repo scope.

Fails **closed**: a missing row, an invalid row or a read failure all mean
"do not send provider text to the review LLM" (the default), never a failed review.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Final, Protocol

from pydantic import ValidationError

from tenancy.settings import (
    ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_KEY,
    ArchitectureUseProductKnowledgeSetting,
    SettingRow,
    resolve_setting,
)

__all__ = ["DEFAULT_TIMEOUT_SECONDS", "FailClosedArchitectureKnowledgeResolver"]

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECONDS: Final = 2.0


class SettingRowReader(Protocol):
    async def list_rows_for_key(
        self, *, key: str, org_id: str | None, repo_id: str | None
    ) -> tuple[SettingRow, ...]:
        """Return the setting rows for ``key`` visible at the given scope."""


class FailClosedArchitectureKnowledgeResolver:
    """Implements ``review.architecture_review.ArchitectureKnowledgeGate``."""

    def __init__(
        self, reader: SettingRowReader, *, timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS
    ) -> None:
        self._reader = reader
        self._timeout = timeout_seconds

    async def enabled(self, org_id: str, repo_id: str) -> bool:
        key = ARCHITECTURE_USE_PRODUCT_KNOWLEDGE_KEY
        try:
            rows = await asyncio.wait_for(
                self._reader.list_rows_for_key(key=key, org_id=org_id, repo_id=repo_id),
                timeout=self._timeout,
            )
            row = resolve_setting(key, rows, org_id=org_id, repo_id=repo_id)
            if row is None:
                return False
            return ArchitectureUseProductKnowledgeSetting.model_validate(row.value).enabled
        except ValidationError:
            logger.warning("%s setting is invalid; provider text stays off", key)
        except Exception as exc:
            # Deliberately broad (documented fail-closed): a settings-store blip must
            # not fail a review, and the safe default is no provider text.
            logger.warning(
                "%s lookup failed; provider text stays off",
                key,
                extra={"org_id": org_id, "repo_id": repo_id, "error": type(exc).__name__},
            )
        return False
