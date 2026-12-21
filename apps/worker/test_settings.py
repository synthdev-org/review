"""Unit tests for WorkerSettings."""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from adapter.github.auth import validate_private_key
from adapter.github.exceptions import GitHubPrivateKeyInvalidError
from apps.worker.conftest import TEST_RSA_PRIVATE_KEY_PEM
from apps.worker.settings import WorkerSettings
from review.config import (
    NoViableStepConfigurationError,
    StepEnablement,
    check_step_configuration_viable,
)


def test_missing_required_environment_field_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("REVIEW_WORKER_ENVIRONMENT", raising=False)

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_minimal_valid_env_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "production")

    settings = WorkerSettings(_env_file=None)

    assert settings.environment == "production"
    assert settings.log_level == "INFO"


def test_accepts_dotenv_shaped_input(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A real env var outranks the .env file and would mask what this checks.
    monkeypatch.delenv("REVIEW_WORKER_ENVIRONMENT", raising=False)
    monkeypatch.delenv("REVIEW_WORKER_LOG_LEVEL", raising=False)
    env_file = tmp_path / ".env"
    env_file.write_text("REVIEW_WORKER_ENVIRONMENT=staging\nREVIEW_WORKER_LOG_LEVEL=DEBUG\n")

    settings = WorkerSettings(_env_file=env_file)

    assert settings.environment == "staging"
    assert settings.log_level == "DEBUG"


def test_rejects_invalid_environment_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "not-a-real-environment")

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_llm_fields_default_to_local_lm_studio(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert str(settings.llm_endpoint) == "http://host.docker.internal:1234/v1"
    assert settings.llm_model == "local-model"
    assert settings.llm_timeout_seconds == 30.0
    assert settings.llm_api_key.get_secret_value() == "not-needed"


def test_llm_api_key_never_appears_in_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_LLM_API_KEY", "super-secret-value")

    settings = WorkerSettings(_env_file=None)

    assert "super-secret-value" not in repr(settings)
    assert "super-secret-value" not in str(settings.llm_api_key)


def test_rejects_malformed_llm_endpoint_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_LLM_ENDPOINT", "not-a-valid-url")

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_accepts_custom_llm_endpoint_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "production")
    monkeypatch.setenv("REVIEW_WORKER_LLM_ENDPOINT", "https://api.example.com/v1")
    monkeypatch.setenv("REVIEW_WORKER_LLM_MODEL", "gpt-4o-mini")
    monkeypatch.setenv("REVIEW_WORKER_LLM_TIMEOUT_SECONDS", "15")

    settings = WorkerSettings(_env_file=None)

    assert str(settings.llm_endpoint) == "https://api.example.com/v1"
    assert settings.llm_model == "gpt-4o-mini"
    assert settings.llm_timeout_seconds == 15.0


def test_step_enablement_and_timeout_fields_default_per_the_plan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.prefilter_enabled is True
    assert settings.static_analysis_enabled is True
    assert settings.review_generation_enabled is True
    assert settings.output_enabled is True
    assert settings.prefilter_step_timeout_seconds == 30
    assert settings.static_analysis_step_timeout_seconds == 240
    assert settings.static_analysis_analyzer_timeout_seconds == 60
    assert settings.review_generation_step_timeout_seconds == 90
    assert settings.output_step_timeout_seconds == 30


def test_individual_step_flags_are_overridable_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "80")

    settings = WorkerSettings(_env_file=None)

    assert settings.static_analysis_enabled is False
    assert settings.review_generation_step_timeout_seconds == 80


def test_new_verification_pipeline_step_fields_default_per_the_plan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The three new/renamed steps' own enablement/timeout fields."""
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.intent_summary_enabled is True
    assert settings.verification_enabled is True
    assert settings.intent_summary_step_timeout_seconds == 30
    assert settings.verification_step_timeout_seconds == 120
    assert settings.stuck_job_warning_threshold_seconds == 720.0


def test_new_verification_pipeline_step_fields_are_overridable_from_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_INTENT_SUMMARY_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_INTENT_SUMMARY_STEP_TIMEOUT_SECONDS", "15")
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "95")

    settings = WorkerSettings(_env_file=None)

    assert settings.intent_summary_enabled is False
    assert settings.verification_enabled is False
    assert settings.intent_summary_step_timeout_seconds == 15
    assert settings.verification_step_timeout_seconds == 95


def test_memory_suppression_fields_default_per_the_plan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Similarity-suppression's own bootstrap-config fields, read directly by
    `_build_review_registry` rather than going through `StepEnablement`."""
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.memory_suppression_enabled is True
    assert settings.memory_similarity_threshold == 0.90
    assert settings.memory_decay_half_life_days == 180.0


def test_memory_suppression_fields_are_overridable_from_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_MEMORY_SUPPRESSION_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_MEMORY_SIMILARITY_THRESHOLD", "0.75")
    monkeypatch.setenv("REVIEW_WORKER_MEMORY_DECAY_HALF_LIFE_DAYS", "90")

    settings = WorkerSettings(_env_file=None)

    assert settings.memory_suppression_enabled is False
    assert settings.memory_similarity_threshold == 0.75
    assert settings.memory_decay_half_life_days == 90.0


def test_model_routing_config_enabled_defaults_true(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mirrors `memory_suppression_enabled`'s own default-true shape exactly."""
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.model_routing_config_enabled is True


def test_model_routing_config_enabled_is_overridable_from_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_MODEL_ROUTING_CONFIG_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    assert settings.model_routing_config_enabled is False


# --- US-F7: an all-disabled step configuration is caught at startup --------
#
# This predicate operates at the
# granularity available today: static-analysis and review-generation are
# only two finding-producing macro steps (pre-filter and output produce no
# findings of their own). "Zero analyzers enabled" is expressed here as
# "static-analysis disabled".


def _step_enablement_from(settings: WorkerSettings) -> StepEnablement:
    """Mirrors `apps/worker/main.py`'s own `_build_step_enablement` — kept
    as a small local helper here (not imported) so this test proves the
    predicate against a `StepEnablement` built the same way the real
    composition root builds one, without coupling this test file to
    `apps/worker/main.py`'s internals."""
    return StepEnablement(
        prefilter_enabled=settings.prefilter_enabled,
        static_analysis_enabled=settings.static_analysis_enabled,
        review_generation_enabled=settings.review_generation_enabled,
        output_enabled=settings.output_enabled,
    )


def test_all_finding_producing_steps_disabled_fails_the_viability_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    with pytest.raises(NoViableStepConfigurationError):
        check_step_configuration_viable(_step_enablement_from(settings))


def test_one_analyzer_enabled_and_review_generation_disabled_passes_the_viability_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "true")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    # Must not raise: static-analysis alone is enough to produce a review.
    check_step_configuration_viable(_step_enablement_from(settings))


def test_static_analysis_enabled_with_prefilter_disabled_fails_the_viability_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "true")
    monkeypatch.setenv("REVIEW_WORKER_PREFILTER_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    # static_analysis has a fixed dependency on prefilter's output — this
    # combination would fail every review job at runtime, not just be
    # sub-optimal.
    with pytest.raises(NoViableStepConfigurationError):
        check_step_configuration_viable(_step_enablement_from(settings))


def test_review_generation_falling_back_to_disabled_prefilter_fails_the_viability_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "false")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_ENABLED", "true")
    monkeypatch.setenv("REVIEW_WORKER_PREFILTER_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    # static-analysis can't produce findings here, so apps/worker/main.py
    # wires review_generation to depend directly on prefilter's output — a
    # disabled prefilter would fail every review job at runtime.
    with pytest.raises(NoViableStepConfigurationError):
        check_step_configuration_viable(_step_enablement_from(settings))


def test_review_generation_depending_on_static_analysis_tolerates_disabled_prefilter_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STATIC_ANALYSIS_ENABLED", "true")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_ENABLED", "true")
    monkeypatch.setenv("REVIEW_WORKER_PREFILTER_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    # static-analysis is enabled (and can produce findings) but declares a
    # fixed dependency on prefilter, so the static-analysis check above
    # (not this one) is the check that must catch this combination.
    with pytest.raises(NoViableStepConfigurationError):
        check_step_configuration_viable(_step_enablement_from(settings))


def test_output_disabled_fails_the_viability_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_OUTPUT_ENABLED", "false")

    settings = WorkerSettings(_env_file=None)

    # output is the only step that ever posts a review/check-run — a
    # disabled output step would silently produce no visible result for
    # every job, with no failure signal at all.
    with pytest.raises(NoViableStepConfigurationError):
        check_step_configuration_viable(_step_enablement_from(settings))


# --- GitHub App auth / diff-fetch bootstrap config -----------------


def test_github_app_fields_are_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.delenv("REVIEW_WORKER_GITHUB_APP_ID", raising=False)
    monkeypatch.delenv("REVIEW_WORKER_GITHUB_APP_PRIVATE_KEY", raising=False)

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_github_fields_default_per_the_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.github_api_base_url == "https://api.github.com"
    assert settings.github_api_timeout_seconds == 10.0
    assert settings.github_retry_max_attempts == 3


def test_empty_otel_endpoint_env_value_is_treated_as_unset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """See WebhookAPISettings' identical test (same reasoning): the
    `observability` Compose profile's bare `OTEL_EXPORTER_OTLP_ENDPOINT:`
    pass-through still forwards a present-but-empty `.env` value (exactly
    what `.env.example` ships) as `""`, not absent — without the field
    validator this proves, that would silently break US10's
    no-op-by-default contract.
    """
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_HEADERS", "")

    settings = WorkerSettings(_env_file=None)

    assert settings.otel_exporter_otlp_endpoint is None
    assert settings.otel_exporter_otlp_headers is None


def test_non_empty_otel_endpoint_env_value_still_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://otel-collector:4317")

    settings = WorkerSettings(_env_file=None)

    assert settings.otel_exporter_otlp_endpoint == "http://otel-collector:4317"


def test_github_app_private_key_never_appears_in_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert TEST_RSA_PRIVATE_KEY_PEM not in repr(settings)
    assert TEST_RSA_PRIVATE_KEY_PEM not in str(settings.github_app_private_key)


# --- adapter.github.auth.validate_private_key startup check -------
#
# A valid test RSA key passes; a
# malformed/truncated key fails startup with SystemExit(1), the same shape
# as the existing pgvector/LLM startup-check tests — mirroring
# `test_all_finding_producing_steps_disabled_fails_the_viability_check`'s
# own precedent above of testing the pure check function directly, not
# only through `main()`'s own SystemExit wrapping (covered separately in
# `apps/worker/test_main.py`).


def test_validate_private_key_accepts_a_valid_rsa_key() -> None:
    # Must not raise.
    validate_private_key(app_id=123456, private_key_pem=TEST_RSA_PRIVATE_KEY_PEM)


def test_validate_private_key_rejects_a_malformed_key() -> None:
    with pytest.raises(GitHubPrivateKeyInvalidError):
        validate_private_key(app_id=123456, private_key_pem="not-a-real-private-key")


def test_validate_private_key_rejects_a_truncated_key() -> None:
    truncated = TEST_RSA_PRIVATE_KEY_PEM[: len(TEST_RSA_PRIVATE_KEY_PEM) // 2]
    with pytest.raises(GitHubPrivateKeyInvalidError):
        validate_private_key(app_id=123456, private_key_pem=truncated)


# --- Context Builder: the timeout-margin validator -
#
# The margin invariant, the single most important
# correctness property here:
# `context_builder_step_timeout_seconds` (the outer per-step timeout) must
# be strictly greater than `context_builder_internal_timeout_seconds` (the
# single `asyncio.wait_for` bounding `ContextBuilderStep`'s whole internal
# orchestration), mirroring `apps/webhook_api/test_settings.py`'s own
# `pytest.raises(ValidationError)` pattern for its own analogous validator.


def test_context_builder_default_timeouts_have_a_valid_margin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)

    assert settings.context_builder_step_timeout_seconds == 35
    assert settings.context_builder_internal_timeout_seconds == 25
    assert settings.context_builder_step_timeout_seconds > (
        settings.context_builder_internal_timeout_seconds
    )


def test_context_builder_internal_timeout_equal_to_step_timeout_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS", "20")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS", "20")

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_context_builder_internal_timeout_greater_than_step_timeout_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS", "20")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS", "25")

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_context_builder_internal_timeout_with_valid_margin_is_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS", "20")
    monkeypatch.setenv("REVIEW_WORKER_CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS", "10")

    settings = WorkerSettings(_env_file=None)

    assert settings.context_builder_step_timeout_seconds == 20
    assert settings.context_builder_internal_timeout_seconds == 10


# --- Product knowledge (US-PK13) --

_PK_CANARY = "CANARY-PK-TOKEN-8f14e45f"


def _pk_map(**overrides: object) -> str:
    import json

    entry: dict[str, object] = {"token": _PK_CANARY, "allowed_hosts": ["wiki.internal"]}
    entry.update(overrides)
    return json.dumps({"wiki-prod": entry})


def _worker_settings(monkeypatch: pytest.MonkeyPatch, **env: str) -> WorkerSettings:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    for key, value in env.items():
        monkeypatch.setenv(f"REVIEW_WORKER_{key}", value)
    return WorkerSettings(_env_file=None)


def test_product_knowledge_defaults_start_clean_with_no_map(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _worker_settings(monkeypatch)

    assert settings.product_knowledge_enabled is True
    assert settings.product_knowledge_call_timeout_seconds == 5
    assert settings.product_knowledge_deadline_seconds == 10
    assert settings.product_knowledge_allow_private_networks is True
    assert not settings.credential_map()
    assert settings.endpoint_allowlist() == ()


@pytest.mark.parametrize("blank", ["", "   "])
def test_empty_or_whitespace_credentials_are_the_same_as_unset(
    monkeypatch: pytest.MonkeyPatch, blank: str
) -> None:
    settings = _worker_settings(monkeypatch, PRODUCT_KNOWLEDGE_CREDENTIALS=blank)

    assert settings.product_knowledge_credentials is None
    assert not settings.credential_map()


def test_valid_map_is_parsed_and_token_stays_out_of_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _worker_settings(monkeypatch, PRODUCT_KNOWLEDGE_CREDENTIALS=_pk_map())

    assert settings.credential_map().refs == ("wiki-prod",)
    assert _PK_CANARY not in repr(settings)
    assert _PK_CANARY not in str(settings.model_dump())


def test_internal_timeout_of_8_with_no_map_starts_clean(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    An operator who tuned the Context Builder window <= 10 s still upgrades cleanly.

    The ordering rule applies only when the feature is in use.
    """
    settings = _worker_settings(
        monkeypatch,
        CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS="8",
        CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS="12",
    )

    assert settings.context_builder_internal_timeout_seconds == 8


def test_internal_timeout_of_8_with_a_map_fails_naming_the_ordering(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(ValidationError) as excinfo:
        _worker_settings(
            monkeypatch,
            PRODUCT_KNOWLEDGE_CREDENTIALS=_pk_map(),
            CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS="8",
            CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS="12",
        )

    assert "product_knowledge_deadline_seconds" in str(excinfo.value)
    assert _PK_CANARY not in str(excinfo.value)


def test_internal_timeout_of_8_with_only_an_allowlist_fails_naming_the_ordering(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    An unauthenticated-only provider (no credential map) counts as in use.

    It is reachable only via the allow-list, so a non-empty allow-list also
    means in use.
    """
    with pytest.raises(ValidationError) as excinfo:
        _worker_settings(
            monkeypatch,
            PRODUCT_KNOWLEDGE_ENDPOINT_ALLOWLIST="wiki.internal",
            CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS="8",
            CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS="12",
        )

    assert "product_knowledge_deadline_seconds" in str(excinfo.value)


def test_internal_timeout_of_8_with_an_allowlist_but_kill_switch_off_starts_clean(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _worker_settings(
        monkeypatch,
        PRODUCT_KNOWLEDGE_ENDPOINT_ALLOWLIST="wiki.internal",
        PRODUCT_KNOWLEDGE_ENABLED="false",
        CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS="8",
        CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS="12",
    )

    assert settings.context_builder_internal_timeout_seconds == 8


def test_internal_timeout_of_8_with_a_map_but_kill_switch_off_starts_clean(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _worker_settings(
        monkeypatch,
        PRODUCT_KNOWLEDGE_CREDENTIALS=_pk_map(),
        PRODUCT_KNOWLEDGE_ENABLED="false",
        CONTEXT_BUILDER_INTERNAL_TIMEOUT_SECONDS="8",
        CONTEXT_BUILDER_STEP_TIMEOUT_SECONDS="12",
    )

    assert settings.product_knowledge_enabled is False


@pytest.mark.parametrize(
    ("call", "deadline"),
    [("10", "10"), ("11", "10"), ("5", "25"), ("5", "30")],
)
def test_call_deadline_internal_ordering_is_strict_when_in_use(
    monkeypatch: pytest.MonkeyPatch, call: str, deadline: str
) -> None:
    with pytest.raises(ValidationError):
        _worker_settings(
            monkeypatch,
            PRODUCT_KNOWLEDGE_CREDENTIALS=_pk_map(),
            PRODUCT_KNOWLEDGE_CALL_TIMEOUT_SECONDS=call,
            PRODUCT_KNOWLEDGE_DEADLINE_SECONDS=deadline,
        )


@pytest.mark.parametrize(
    ("raw", "problem"),
    [
        ("not json", "not valid JSON"),
        ('["a"]', "non-empty JSON object"),
        ('{"ref": {"token": "", "allowed_hosts": ["h"]}}', "empty token"),
        ('{"ref": {"token": "x", "allowed_hosts": []}}', "no allowed_hosts"),
        ('{"ref": {"token": "x", "allowed_hosts": ["*"]}}', "invalid allowed_hosts"),
        ('{"ref": {"token": "x", "allowed_hosts": ["https://h"]}}', "invalid allowed_hosts"),
        ('{"Bad Ref": {"token": "x", "allowed_hosts": ["h"]}}', "invalid ref"),
        ('{"r": {"token": "x", "allowed_hosts": ["h"]}, "r": {"token": "y"}}', "duplicate"),
    ],
)
def test_malformed_credential_map_fails_fast_naming_the_problem_not_the_value(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, raw: str, problem: str
) -> None:
    with pytest.raises(ValidationError) as excinfo:
        _worker_settings(monkeypatch, PRODUCT_KNOWLEDGE_CREDENTIALS=raw)

    assert problem in str(excinfo.value)
    assert "REVIEW_WORKER_PRODUCT_KNOWLEDGE_CREDENTIALS" not in caplog.text


@pytest.mark.parametrize(
    "raw",
    [
        # Canary token inside every malformed shape: pydantic's `input_value`
        # echo must be suppressed everywhere.
        '{"ref": {"token": "' + _PK_CANARY + '", "allowed_hosts": []}}',
        '{"ref": {"token": "' + _PK_CANARY + '", "allowed_hosts": ["*"]}}',
        '{"ref": {"token": "' + _PK_CANARY + '"',
        '{"Bad Ref": {"token": "' + _PK_CANARY + '", "allowed_hosts": ["h"]}}',
    ],
)
def test_token_canary_is_never_echoed_by_a_validation_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, raw: str
) -> None:
    with pytest.raises(ValidationError) as excinfo:
        _worker_settings(monkeypatch, PRODUCT_KNOWLEDGE_CREDENTIALS=raw)

    assert _PK_CANARY not in str(excinfo.value)
    assert _PK_CANARY not in repr(excinfo.value)
    assert _PK_CANARY not in caplog.text
    # `ValidationError.errors()` (programmatic, never rendered by the
    # entrypoint) still carries pydantic's raw `input`; the loggable text
    # channels above are the contract.


def test_endpoint_allowlist_is_parsed_and_validated(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _worker_settings(
        monkeypatch, PRODUCT_KNOWLEDGE_ENDPOINT_ALLOWLIST="wiki.internal, *.corp.example"
    )
    assert settings.endpoint_allowlist() == ("wiki.internal", "*.corp.example")

    with pytest.raises(ValidationError):
        _worker_settings(monkeypatch, PRODUCT_KNOWLEDGE_ENDPOINT_ALLOWLIST="*")


def test_spec_review_defaults_and_internal_timeout_must_be_below_step_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """US-S9, US-S10."""
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")

    settings = WorkerSettings(_env_file=None)
    assert settings.spec_review_enabled is True
    assert settings.spec_review_step_timeout_seconds == 60
    assert settings.spec_review_internal_timeout_seconds == 45

    monkeypatch.setenv("REVIEW_WORKER_SPEC_REVIEW_INTERNAL_TIMEOUT_SECONDS", "60")
    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_stuck_job_threshold_must_cover_the_chain_including_spec_review(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The chain sum (with architecture_review) is 695s; anything below must fail startup.
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "630")
    with pytest.raises(ValidationError, match=r"stuck_job"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "695")
    WorkerSettings(_env_file=None)


def test_enable_flags_default_true_and_read_env(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _worker_settings(monkeypatch).smell_baseline_enabled is True
    off = _worker_settings(monkeypatch, SMELL_BASELINE_ENABLED="false", SPEC_REVIEW_ENABLED="false")
    assert off.smell_baseline_enabled is False
    assert off.spec_review_enabled is False


def test_spec_review_internal_timeout_not_above_llm_timeout_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_SPEC_REVIEW_STEP_TIMEOUT_SECONDS", "120")
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "800")
    monkeypatch.setenv("REVIEW_WORKER_SPEC_REVIEW_INTERNAL_TIMEOUT_SECONDS", "30")
    monkeypatch.setenv("REVIEW_WORKER_LLM_TIMEOUT_SECONDS", "30")

    with pytest.raises(ValidationError, match="must exceed llm_timeout_seconds"):
        WorkerSettings(_env_file=None)


def test_architecture_review_internal_timeout_must_be_below_step(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    settings = WorkerSettings(_env_file=None)
    assert settings.architecture_review_enabled is True
    assert settings.architecture_review_step_timeout_seconds == 60
    assert settings.architecture_review_internal_timeout_seconds == 20

    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS", "60")
    with pytest.raises(ValidationError, match="at least 2 seconds"):
        WorkerSettings(_env_file=None)
    # a 1s gap would let the question-pass 1s floor reach the registry timeout
    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS", "59")
    with pytest.raises(ValidationError, match="at least 2 seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS", "58")
    assert WorkerSettings(_env_file=None).architecture_review_internal_timeout_seconds == 58

    # A long LLM timeout is not refused: the question-pass budget is clamped at wiring time.
    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS", "20")
    monkeypatch.setenv("REVIEW_WORKER_LLM_TIMEOUT_SECONDS", "35")
    assert WorkerSettings(_env_file=None).llm_timeout_seconds == 35


def test_architecture_question_pass_budget_is_clamped_below_the_step_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from apps.worker.main import architecture_question_pass_budget

    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    assert architecture_question_pass_budget(WorkerSettings(_env_file=None)) == (30.0, 35.0)
    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS", "30")
    # step 60 - internal 30 - 1 = 29 < 30 + 5: clamped; the call timeout follows the budget
    assert architecture_question_pass_budget(WorkerSettings(_env_file=None)) == (29.0, 29.0)


def test_stuck_job_threshold_660_boots_with_a_warning_and_is_clamped_to_the_chain_sum(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv(
        "REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "660"
    )  # the old default
    with caplog.at_level("WARNING"):
        settings = WorkerSettings(_env_file=None)
    assert settings.stuck_job_warning_threshold_seconds == 695.0
    assert "architecture_review" in caplog.text


def test_stuck_job_threshold_below_the_chain_without_architecture_review_still_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "600")
    with pytest.raises(ValidationError, match="at least 695") as excinfo:
        WorkerSettings(_env_file=None)
    assert "REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED=false" in str(excinfo.value)


def test_stuck_job_threshold_ignores_architecture_review_when_it_is_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "660")
    monkeypatch.setenv("REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED", "false")
    settings = WorkerSettings(_env_file=None)
    assert settings.stuck_job_warning_threshold_seconds == 660.0


def test_phase4_analyzer_flags_default_off_and_reach_the_step_mappings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    settings = WorkerSettings()
    assert settings.static_analysis_markdown_links_enabled is False
    assert settings.static_analysis_sql_migrations_enabled is False

    mapping = _step_enablement_from(settings).as_mapping()
    assert mapping["markdown_links"] is False
    assert mapping["sql_migrations"] is False


def test_diff_batching_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    settings = WorkerSettings(_env_file=None)
    assert settings.diff_batching_enabled is True
    assert settings.max_diff_chunks == 8
    assert settings.diff_batch_concurrency == 4
    assert settings.diff_batch_link_timeout_seconds == 15


def test_batched_generation_timeout_must_fit_the_waves(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    # 8 chunks / 4 concurrent = 2 waves of 30s + 15s link = 75s needed.
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "74")
    with pytest.raises(ValidationError, match="review_generation_step_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "75")
    WorkerSettings(_env_file=None)


def test_batched_verification_timeout_must_fit_the_waves(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    # 9 groups / 4 concurrent = 3 waves of 30s = 90s needed.
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "89")
    with pytest.raises(ValidationError, match="verification_step_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "90")
    WorkerSettings(_env_file=None)


def test_review_context_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    """spec-review-context.md settings table: shrink/ordering/map on, the two
    prompt-changing enrichers and commit mode off."""
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    settings = WorkerSettings(_env_file=None)
    assert (settings.review_shrink_enabled, settings.review_stub_data_min_bytes) == (True, 8000)
    assert settings.review_prose_max_bytes == 12000
    assert settings.review_risk_ordering_enabled is True
    assert (settings.review_pr_map_enabled, settings.review_pr_map_max_bytes) == (True, 8000)
    assert settings.review_hunk_expansion_enabled is False
    assert settings.verification_file_context_enabled is False
    assert settings.verification_file_context_max_bytes == 24000
    assert settings.verification_file_context_total_bytes == 80000
    assert settings.verification_file_context_timeout_seconds == 10
    assert settings.review_commit_mode_enabled is False
    assert settings.review_commit_max_commits == 60
    assert settings.review_commit_fetch_timeout_seconds == 30


def test_commit_mode_generation_timeout_must_cover_the_commit_fetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_COMMIT_MODE_ENABLED", "true")
    # 75s for link + waves (see above) plus the 30s commit fetch = 105s.
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "104")
    with pytest.raises(ValidationError, match="review_commit_fetch_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "105")
    WorkerSettings(_env_file=None)


def test_file_context_verification_timeout_must_cover_the_fetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_FILE_CONTEXT_ENABLED", "true")
    # 90s of waves (see above) plus the 10s context fetch = 100s.
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "99")
    with pytest.raises(ValidationError, match="verification_file_context_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "100")
    WorkerSettings(_env_file=None)


def test_llm_concurrency_and_attempt_cap_default_to_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    settings = WorkerSettings(_env_file=None)
    assert settings.llm_max_concurrency is None
    assert settings.llm_attempt_timeout_seconds is None


@pytest.mark.parametrize(
    ("name", "value"),
    [("LLM_MAX_CONCURRENCY", "0"), ("LLM_ATTEMPT_TIMEOUT_SECONDS", "0")],
)
def test_llm_concurrency_and_attempt_cap_reject_zero(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv(f"REVIEW_WORKER_{name}", value)
    with pytest.raises(ValidationError, match=name.lower()):
        WorkerSettings(_env_file=None)


def test_a_one_call_gate_serialises_the_waves_the_step_timeouts_must_cover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REVIEW_WORKER_ENVIRONMENT", "development")
    monkeypatch.setenv("REVIEW_WORKER_LLM_MAX_CONCURRENCY", "1")
    # The chain-sum check on the stuck-job threshold also sees the wider step timeouts.
    monkeypatch.setenv("REVIEW_WORKER_STUCK_JOB_WARNING_THRESHOLD_SECONDS", "3000")
    # 8 chunks, one at a time = 8 waves of 30s + 15s link = 255s needed (4 concurrent needed 75).
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "254")
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "270")
    with pytest.raises(ValidationError, match="review_generation_step_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_REVIEW_GENERATION_STEP_TIMEOUT_SECONDS", "255")
    # 9 groups, one at a time = 9 waves of 30s = 270s.
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "269")
    with pytest.raises(ValidationError, match="verification_step_timeout_seconds"):
        WorkerSettings(_env_file=None)
    monkeypatch.setenv("REVIEW_WORKER_VERIFICATION_STEP_TIMEOUT_SECONDS", "270")
    WorkerSettings(_env_file=None)
