"""review.config — per-step bootstrap configuration for the pipeline
registry (``review/pipeline.py``): which steps are enabled and each step's
own timeout.

Deliberately **not** ``pydantic_settings.BaseSettings`` — no env var
reading, no infra import — per docs/rules/architecture.md's "domain
packages: zero infra imports" rule and "parse config once at each
entrypoint ... pass it down explicitly" rule.
``apps/worker/settings.py``'s ``WorkerSettings`` is the one place these
values are actually read from the environment; ``apps/worker/main.py``
(the composition root) builds one ``StepEnablement`` and one
``StepTimeouts`` instance from it and passes both into whichever
registry/registries it constructs.
"""

from __future__ import annotations

from pydantic import BaseModel


class StepEnablement(BaseModel):
    """One boolean field per registered macro step, plus
    one boolean field per static-analysis analyzer sub-step
    (``static_analysis_gitleaks_enabled``, ``static_analysis_semgrep_enabled``)
    — per US-F4, Gitleaks and Semgrep genuinely need to be toggled
    separately.

    ``as_mapping()``'s returned dict carries both macro-step and analyzer-
    sub-step keys in one shape — the same single instance
    ``apps/worker/main.py`` builds once from ``WorkerSettings`` is passed
    both to the outer macro registry (which only looks up its own four
    keys) and, unchanged, into ``review.static_analysis.StaticAnalysisStep``
    (which only looks up ``"gitleaks"``/``"semgrep"``) — mirroring
    ``StepTimeouts.as_mapping()``'s own already-established shape below,
    not a second, narrower mapping built separately for the inner registry.
    """

    prefilter_enabled: bool = True
    static_analysis_enabled: bool = True
    # The context_builder step's own kill switch (spec-context-builder.md's
    # Rollout & Release Safety "decided" flag), default `True`, mirroring
    # every other macro-step flag's own naming/default convention exactly.
    context_builder_enabled: bool = True
    # The intent_summary step's own kill switch (US-V9), default
    # `True`, mirroring every other macro-step flag's own naming/default
    # convention exactly.
    intent_summary_enabled: bool = True
    # The spec_review step's own kill switch (US-S9), same convention.
    spec_review_enabled: bool = True
    # The architecture_review step's own kill switch (spec-architecture-review.md), same convention.
    architecture_review_enabled: bool = True
    # Only the LLM question pass; boundary findings are unaffected.
    architecture_review_question_pass_enabled: bool = True
    # Renamed from `llm_review_enabled`:
    # this step is now specifically one of three review-generation-stage
    # steps (intent_summary, review_generation, verification), so the old
    # name would be confusingly narrow.
    review_generation_enabled: bool = True
    # The verification step's own kill switch (US-V9), default
    # `True`, mirroring every other macro-step flag's own naming/default
    # convention exactly.
    verification_enabled: bool = True
    output_enabled: bool = True
    static_analysis_gitleaks_enabled: bool = True
    static_analysis_semgrep_enabled: bool = True
    # Default False, flipped on one release after the `Source` literal ships.
    static_analysis_markdown_links_enabled: bool = False
    static_analysis_sql_migrations_enabled: bool = False

    def as_mapping(self) -> dict[str, bool]:
        """Translate this model's fixed field set into the plain
        ``Mapping[str, bool]`` ``review.pipeline.StepRegistry`` actually
        consumes, keyed by each concrete step's own ``name`` — see that
        module's own docstring for why the translation lives here rather
        than inside the registry itself.
        """
        return {
            "prefilter": self.prefilter_enabled,
            "static_analysis": self.static_analysis_enabled,
            "context_builder": self.context_builder_enabled,
            "intent_summary": self.intent_summary_enabled,
            "review_generation": self.review_generation_enabled,
            "spec_review": self.spec_review_enabled,
            "architecture_review": self.architecture_review_enabled,
            "verification": self.verification_enabled,
            "output": self.output_enabled,
            "gitleaks": self.static_analysis_gitleaks_enabled,
            "semgrep": self.static_analysis_semgrep_enabled,
            "markdown_links": self.static_analysis_markdown_links_enabled,
            "sql_migrations": self.static_analysis_sql_migrations_enabled,
        }


class StepTimeouts(BaseModel):
    """One integer-seconds timeout field per registered step, mirroring
    ``StepEnablement``'s shape with one deliberate exception: the two
    analyzer sub-steps share one timeout field
    (``static_analysis_analyzer_timeout_seconds``) rather than one each,
    since neither has a documented reason to need a different time budget
    from the other — enablement and timeout are configured at the
    granularity each one actually needs, not forced into the same shape
    for its own sake.
    """

    prefilter_step_timeout_seconds: int = 30
    static_analysis_step_timeout_seconds: int = 240
    static_analysis_analyzer_timeout_seconds: int = 60
    # The markdown analyzer is pure Python, so shorter.
    static_analysis_markdown_links_timeout_seconds: int = 10
    static_analysis_sql_migrations_timeout_seconds: int = 60
    # The value the outer `StepRegistry` reads for this step
    # (distinct from `ContextBuilderStep`'s own internal
    # `context_builder_internal_timeout_seconds`, which never appears here:
    # this model only carries the *outer*, per-step timeout each step's own
    # `Step.run()` call is wrapped in, per `review.pipeline.StepRegistry`).
    context_builder_step_timeout_seconds: int = 35
    # A short summarization call, lighter than
    # `review_generation_step_timeout_seconds` below (see US-V9's NFR section
    # for the full worst-case-chain-sum reasoning).
    intent_summary_step_timeout_seconds: int = 30
    # Renamed from `llm_review_step_timeout_seconds`;
    # mirrors `StepEnablement.review_generation_enabled`'s own rename.
    review_generation_step_timeout_seconds: int = 90
    # The outer timeout; the step's own shorter internal deadline lives in
    # WorkerSettings and never appears here.
    spec_review_step_timeout_seconds: int = 60
    # Outer timeout; the step's shorter internal deadline lives in WorkerSettings.
    architecture_review_step_timeout_seconds: int = 60
    # A moderate batched-judgment call, lighter than
    # `review_generation_step_timeout_seconds` (see US-V9's NFR section for
    # the full worst-case-chain-sum reasoning).
    verification_step_timeout_seconds: int = 60
    output_step_timeout_seconds: int = 30

    def as_mapping(self) -> dict[str, int]:
        """See ``StepEnablement.as_mapping``'s docstring — the same
        translation, for timeouts. The two analyzer sub-step names
        (``gitleaks``, ``semgrep``) both map to the one shared
        ``static_analysis_analyzer_timeout_seconds`` field.
        """
        return {
            "prefilter": self.prefilter_step_timeout_seconds,
            "static_analysis": self.static_analysis_step_timeout_seconds,
            "context_builder": self.context_builder_step_timeout_seconds,
            "intent_summary": self.intent_summary_step_timeout_seconds,
            "review_generation": self.review_generation_step_timeout_seconds,
            "spec_review": self.spec_review_step_timeout_seconds,
            "architecture_review": self.architecture_review_step_timeout_seconds,
            "verification": self.verification_step_timeout_seconds,
            "output": self.output_step_timeout_seconds,
            "gitleaks": self.static_analysis_analyzer_timeout_seconds,
            "semgrep": self.static_analysis_analyzer_timeout_seconds,
            "markdown_links": self.static_analysis_markdown_links_timeout_seconds,
            "sql_migrations": self.static_analysis_sql_migrations_timeout_seconds,
        }


def static_analysis_can_produce_findings(enablement: StepEnablement) -> bool:
    """Whether ``StaticAnalysisStep`` can produce any findings at all under
    ``enablement`` — true only when the macro step itself is enabled *and*
    at least one of its two analyzer sub-steps is. Shared by
    ``check_step_configuration_viable`` below (the fail-fast startup check)
    and ``apps/worker/main.py``'s ``_build_review_registry`` (which, via
    ``resolve_review_pipeline_depends_on`` below, uses the same predicate to
    decide whether the chain depends on ``"static_analysis"`` or falls back
    to depending on ``"prefilter"`` directly) — one definition so the two
    stay in lockstep; duplicating it
    would let the startup check validate a configuration the registry then
    wires incorrectly.
    """
    return enablement.static_analysis_enabled and (
        enablement.static_analysis_gitleaks_enabled
        or enablement.static_analysis_semgrep_enabled
        or enablement.static_analysis_markdown_links_enabled
        or enablement.static_analysis_sql_migrations_enabled
    )


def context_builder_can_produce_value(enablement: StepEnablement) -> bool:
    """Whether running ``ContextBuilderStep`` can actually produce any value
    under ``enablement`` — true only when the step itself is enabled *and*
    ``review_generation`` is also enabled.

    ``review_generation`` is this predicate's one gating consumer, but as of
    the ``verification`` step it is no longer the *only* step that ever
    reads a job's ``context_bundle`` — ``review.verification.VerificationStep``
    also forwards and reads it (see ``review.verification._VerificationInput``).
    That's still safe to gate on ``review_generation_enabled`` alone today:
    ``verification`` always depends (directly or transitively) on
    ``review_generation``'s own output in this codebase's one pipeline chain
    (see ``resolve_review_pipeline_depends_on`` below), so
    ``review_generation`` disabled already means ``verification`` never
    receives a real ``context_bundle`` either, regardless of this predicate.
    If a future change ever lets ``verification`` run independently of
    ``review_generation``, this predicate must be revisited to also consider
    ``enablement.verification_enabled``, or it will silently starve
    ``verification`` of a ``context_bundle`` it needs.

    Without this check, ``context_builder_enabled``'s default of ``True``
    means disabling ``review_generation`` alone (e.g. during an LLM-endpoint
    outage or a cost-control measure) still pays the full cost of every
    ``ContextBuilderStep`` run — diff/tree content fetch, the blast-radius
    graph query, and the embedding+similarity query — for a
    ``ContextBundle`` no step ever consumes. Mirrors
    ``static_analysis_can_produce_findings``'s own shape and reasoning
    above: one shared predicate ``apps/worker/main.py`` uses both to gate
    the step's effective enablement and to keep that decision from drifting
    out of sync with any other place that needs the same answer.
    """
    return enablement.context_builder_enabled and enablement.review_generation_enabled


def intent_summary_can_produce_value(enablement: StepEnablement) -> bool:
    """Whether running ``IntentSummaryStep`` can actually produce any value
    under ``enablement`` — true only when the step itself is enabled *and*
    its one real consumer, ``review_generation``, is also enabled
    (``review_generation`` is the only step that ever reads a job's
    ``intent_summary`` — see ``review.intent_summary.IntentSummaryOutput``'s
    own docstring). Mirrors ``context_builder_can_produce_value``'s own
    shape/reasoning exactly, for the symmetric problem: running
    ``IntentSummaryStep`` while ``review_generation`` is disabled would waste
    a full LLM call producing an ``intent_summary`` field nothing reads.
    """
    return enablement.intent_summary_enabled and enablement.review_generation_enabled


def spec_review_can_produce_value(enablement: StepEnablement) -> bool:
    """Whether running ``SpecReviewStep`` can produce any posted value under
    ``enablement`` — needs ``review_generation`` (whose findings it extends)
    and ``verification`` (spec findings are never posted unverified),
    mirroring ``intent_summary_can_produce_value``.
    """
    return (
        enablement.spec_review_enabled
        and enablement.review_generation_enabled
        and enablement.verification_enabled
    )


def architecture_review_can_produce_value(enablement: StepEnablement) -> bool:
    """Whether ``ArchitectureReviewStep`` can produce posted value: it extends
    ``review_generation``'s findings and, like spec findings, needs
    ``verification`` downstream (boundary findings bypass it, but the step is
    only wired into the verified chain).
    """
    return (
        enablement.architecture_review_enabled
        and enablement.review_generation_enabled
        and enablement.verification_enabled
    )


# Resolves ``depends_on`` for the six dynamically-wired steps in the
# one review pipeline this codebase has (``context_builder ->
# intent_summary -> review_generation -> spec_review -> verification ->
# output``) —
# **one small, concrete, hard-coded-to-this-one-chain function, not a
# general-purpose, arbitrary-chain-length utility** (an
# earlier draft's generic ``resolve_chain_depends_on(chain: Sequence[str],
# enabled: Mapping[str, bool])`` utility was correctly flagged as
# speculative generality this codebase's own architecture.md rejects —
# exactly one review pipeline exists, so nothing here accepts or expects a
# different chain).
#
# Shared by ``check_step_configuration_viable`` (to validate) and
# ``apps/worker/main.py``'s ``_build_review_registry`` (to wire) so the
# two can't drift, the same "one definition" reasoning
# ``static_analysis_can_produce_findings``'s own docstring already gives
# for a simpler, one-predicate case.
#
# Pure, no I/O — see ``review/test_config.py`` and
# docs/adr/0005-pure-no-io-logic-unit-tested.md's own scope list.
def resolve_review_pipeline_depends_on(enablement: StepEnablement) -> dict[str, str]:
    """Resolves ``depends_on`` for the six dynamically-wired review steps; see above."""
    sa_can_produce_findings = static_analysis_can_produce_findings(enablement)
    upstream_of_context_builder = "static_analysis" if sa_can_produce_findings else "prefilter"

    context_builder_effectively_enabled = context_builder_can_produce_value(enablement)

    intent_summary_effectively_enabled = intent_summary_can_produce_value(enablement)
    intent_summary_depends_on = (
        "context_builder" if context_builder_effectively_enabled else upstream_of_context_builder
    )

    upstream_of_review_generation = (
        "intent_summary" if intent_summary_effectively_enabled else intent_summary_depends_on
    )

    # spec_review sits between review_generation and verification.
    spec_review_depends_on = (
        "review_generation"
        if enablement.review_generation_enabled
        else upstream_of_review_generation
    )

    # architecture_review sits between spec_review and verification.
    architecture_review_depends_on = (
        "spec_review" if spec_review_can_produce_value(enablement) else spec_review_depends_on
    )

    verification_depends_on = (
        "architecture_review"
        if architecture_review_can_produce_value(enablement)
        else architecture_review_depends_on
    )

    output_depends_on = (
        "verification" if enablement.verification_enabled else verification_depends_on
    )

    return {
        "context_builder": upstream_of_context_builder,
        "intent_summary": intent_summary_depends_on,
        "review_generation": upstream_of_review_generation,
        "spec_review": spec_review_depends_on,
        "architecture_review": architecture_review_depends_on,
        "verification": verification_depends_on,
        "output": output_depends_on,
    }


class NoViableStepConfigurationError(Exception):
    """Raised by ``check_step_configuration_viable`` when the enabled-step
    configuration can never produce a review.
    """


def check_step_configuration_viable(enablement: StepEnablement) -> None:
    """Raise ``NoViableStepConfigurationError`` if ``enablement`` can never
    produce a review — the pure half of US-F7's fail-fast startup check.
    The composition root (``apps/worker/main.py``) is the impure half that
    decides ``SystemExit(1)``, mirroring ``llmgateway.startup_check`` and
    ``adapter.storage.pgvector_check``'s own pure-check-plus-``SystemExit``
    split.

    A review can only ever be produced if
    static-analysis or review-generation — the two finding-producing macro
    steps — is enabled; pre-filter and output produce no findings of their
    own.
    **Refined** now that the static-analysis step's own two
    analyzer sub-flags exist: a configuration with ``static_analysis_enabled``
    set but *both* analyzers individually disabled is, for this predicate's
    purposes, equivalent to ``static_analysis_enabled=False`` — the macro
    step would run but every one of its own sub-steps would be skipped,
    producing no findings, so it can no longer act as the "review is still
    possible" leg of this predicate's ``or``.
    """
    sa_can_produce_findings = static_analysis_can_produce_findings(enablement)
    if not sa_can_produce_findings and not enablement.review_generation_enabled:
        raise NoViableStepConfigurationError(
            "no enabled step can produce a review: static-analysis (or both its analyzer "
            "sub-steps) and review-generation are all disabled"
        )
    _check_prefilter_for_static_analysis(enablement)
    _check_output_enabled(enablement)
    _check_resolved_dependencies(enablement, sa_can_produce_findings)


def _check_prefilter_for_static_analysis(enablement: StepEnablement) -> None:
    # StaticAnalysisStep (review/static_analysis.py) declares a fixed
    # depends_on=("prefilter",) — unlike review_generation/output, it has no
    # constructor parameter letting the composition root re-point it at a
    # different upstream step when prefilter is disabled. Disabling
    # prefilter while static_analysis stays enabled therefore wires a step
    # whose declared dependency will always report status "disabled",
    # which review.pipeline.StepRegistry treats as a fatal error on every
    # job — not a graceful skip. Reject that combination here, at the same
    # fail-fast startup check, rather than at first-job runtime.
    if enablement.static_analysis_enabled and not enablement.prefilter_enabled:
        raise NoViableStepConfigurationError(
            "static-analysis is enabled but prefilter is disabled: static_analysis has a "
            "fixed dependency on prefilter's output, so this configuration would fail every "
            "review job at runtime"
        )


def _check_output_enabled(enablement: StepEnablement) -> None:
    # apps/worker/main.py wires ReviewGenerationStep to depend directly on
    # "prefilter" whenever static-analysis can't itself produce findings
    # (mirroring StaticAnalysisStep's own fixed dependency above) — so the
    # same fail-fast rule applies transitively: prefilter disabled while
    # review-generation is enabled and static-analysis can't produce
    # findings would also fail every review job at runtime. Not a
    # hand-written check here (it used to be — dropped once genuinely
    # subsumed): the generic loop in ``_check_resolved_dependencies``, driven
    # by ``resolve_review_pipeline_depends_on``, already catches exactly this
    # combination (``review_generation``/``context_builder``/
    # ``intent_summary`` all effectively resolve back to a disabled
    # ``prefilter``) — keeping a second, hand-written copy of the same rule
    # risked the two silently diverging if the resolver's own fallback logic
    # ever changed without a matching edit here.
    # The registered `terminal_step` ("output") is the only step that ever
    # posts a review/check-run to GitHub — review.pipeline.StepRegistry
    # treats a disabled step as a silent skip, not a failure, so disabling
    # it produces no PipelineFailedError and no operator-visible signal at
    # all: every job would compute real findings and then post nothing.
    if not enablement.output_enabled:
        raise NoViableStepConfigurationError(
            "output is disabled: no review or check-run would ever be posted, and nothing "
            "would signal that at runtime — every job would silently produce no visible result"
        )


# A strict superset of the remaining hand-written `static_analysis`/
# `prefilter` check in `check_step_configuration_viable`, now covering all
# five dynamically-wired steps uniformly via the one shared resolver both
# this check and `apps/worker/main.py`'s own wiring use. The one hand-written
# check this loop fully subsumed (the `review_generation`-falls-back-to-
# `prefilter` case) was removed rather than kept as a second, hand-maintained
# copy of the same rule — see the comment above the `output_enabled` check.
# The `static_analysis`-depends-on-`prefilter` check stays hand-written
# because `static_analysis` isn't one of this loop's five dynamically-
# wired steps (its `depends_on` is fixed, not resolved). Catches, e.g.,
# `verification` enabled while `review_generation` is disabled
# (verification would depend on a step that never runs).
def _check_resolved_dependencies(enablement: StepEnablement, sa_can_produce_findings: bool) -> None:
    """Every dynamically-wired step's resolved dependency must itself be enabled.

    Driven by ``resolve_review_pipeline_depends_on`` (shared with
    ``apps/worker/main.py``'s wiring) so the two can't drift; also subsumes the
    transitive "review-generation falls back to a disabled prefilter" case.
    """
    resolved_depends_on = resolve_review_pipeline_depends_on(enablement)
    effectively_enabled: dict[str, bool] = {
        "prefilter": enablement.prefilter_enabled,
        "static_analysis": sa_can_produce_findings,
        "context_builder": context_builder_can_produce_value(enablement),
        "intent_summary": intent_summary_can_produce_value(enablement),
        "review_generation": enablement.review_generation_enabled,
        "spec_review": spec_review_can_produce_value(enablement),
        "architecture_review": architecture_review_can_produce_value(enablement),
        "verification": enablement.verification_enabled,
        "output": enablement.output_enabled,
    }
    for step_name, target_name in resolved_depends_on.items():
        if effectively_enabled[step_name] and not effectively_enabled[target_name]:
            raise NoViableStepConfigurationError(
                f"{step_name} is enabled but its resolved dependency {target_name!r} is not "
                "— this configuration would fail every review job at runtime"
            )
