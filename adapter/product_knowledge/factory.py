"""adapter.product_knowledge.factory — builds a per-endpoint provider client from parsed config.

The config is already parsed: this yields the ``ProviderOpener`` the
Worker injects and the probe factory the Admin API's test-connection uses.

The credential is resolved from the operator map by *name* here; the job-time
binding re-check (credential exists and is bound to the endpoint's host)
happens before any DNS or network, and fails closed with
``credential_unavailable``. The guarded transport re-checks the same binding
per request after DNS - defense in depth, same canonicaliser.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Unpack

import httpx2

from adapter.egress.credentials import CredentialMap
from adapter.egress.transport import EgressPolicy, Resolver, system_resolver
from adapter.product_knowledge.client import (
    ClientTimeouts,
    EndpointGate,
    FactoryTuning,
    McpProductKnowledgeClient,
    NegotiationCache,
)
from review.product_knowledge import TOP_K, ProductKnowledgeError, ProviderOutcome, ToolMapping

__all__ = ["ProviderClientFactory"]


class ProviderClientFactory:
    """Implements ``review.product_knowledge.ProviderOpener`` (``__call__``)."""

    def __init__(
        self,
        *,
        credentials: CredentialMap,
        policy: EgressPolicy,
        timeouts: ClientTimeouts | None = None,
        resolver: Resolver = system_resolver,
        inner_transport: httpx2.AsyncBaseTransport | None = None,
        **tuning: Unpack[FactoryTuning],
    ) -> None:
        """Bind the operator credential map, egress policy and transport seams."""
        unknown = sorted(set(tuning) - FactoryTuning.__optional_keys__)
        if unknown:
            raise TypeError(f"unexpected keyword argument {unknown[0]!r}")
        self._credentials = credentials
        self._policy = policy
        self._timeouts = timeouts or ClientTimeouts()
        # Shared across every client this factory builds: one negotiation per
        # endpoint per TTL and one concurrency bound per endpoint.
        self._cache = tuning.get("cache") or NegotiationCache()
        self._gate = tuning.get("gate") or EndpointGate()
        self._bypass_cache = tuning.get("bypass_cache", False)
        self._top_k = tuning.get("top_k", TOP_K)
        self._resolver = resolver
        self._inner = inner_transport

    def __call__(
        self,
        endpoint_url: str,
        credential_ref: str | None,
        tool_mapping: ToolMapping | None = None,
    ) -> McpProductKnowledgeClient:
        problem = self._credentials.binding_problem(
            credential_ref, endpoint_url, self._policy.endpoint_allowlist
        )
        if problem is not None:
            raise ProductKnowledgeError(ProviderOutcome.CREDENTIAL_UNAVAILABLE)
        credential = self._credentials.get(credential_ref) if credential_ref is not None else None
        return McpProductKnowledgeClient(
            endpoint_url,
            credential=credential,
            policy=replace(self._policy, credential_hosts=self._credentials.all_allowed_hosts()),
            timeouts=self._timeouts,
            cache=self._cache,
            gate=self._gate,
            bypass_cache=self._bypass_cache,
            top_k=self._top_k,
            tool_mapping=tool_mapping,
            resolver=self._resolver,
            inner_transport=self._inner,
        )
