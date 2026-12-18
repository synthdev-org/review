"""Unit tests for iam.sso's pure logic (normalisation, denylist, registration decision)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from iam.sso import (
    InvalidDomainError,
    InvalidEmailError,
    Invitation,
    PublicMailDomainError,
    decide_registration,
    effective_status,
    normalize_domain,
    normalize_email,
)

_NOW = datetime(2026, 12, 17, tzinfo=UTC)


def _invitation(*, role: str = "viewer", status: str = "pending", days: int = 7) -> Invitation:
    return Invitation(
        id="i1",
        email="dana@contractor.com",
        role=role,
        invited_by="u1",
        expires_at=_NOW + timedelta(days=days),
        status=status,
        created_at=_NOW,
    )


def test_normalize_email_trims_and_lowercases() -> None:
    assert normalize_email("  Alice@Example.COM ") == "alice@example.com"


@pytest.mark.parametrize(
    "bad", ["", "alice", "a@b", "a b@example.com", "a@@example.com", "@example.com"]
)
def test_normalize_email_rejects_malformed(bad: str) -> None:
    with pytest.raises(InvalidEmailError):
        normalize_email(bad)


def test_normalize_domain_strips_at_and_lowercases() -> None:
    assert normalize_domain(" @Example.COM ") == "example.com"


@pytest.mark.parametrize(
    "bad", ["", "localhost", "exa mple.com", "a@b.com", "-x.com", "*.example.com"]
)
def test_normalize_domain_rejects_non_domains(bad: str) -> None:
    with pytest.raises(InvalidDomainError):
        normalize_domain(bad)


@pytest.mark.parametrize("public", ["gmail.com", "@Outlook.com", "yahoo.com"])
def test_normalize_domain_refuses_public_mail_providers(public: str) -> None:
    with pytest.raises(PublicMailDomainError):
        normalize_domain(public)


def test_invitation_wins_over_domain_and_keeps_its_role() -> None:
    decision = decide_registration(
        email="erin@example.com", invitation=_invitation(role="admin"), allowed_domain="example.com"
    )
    assert (decision.kind, decision.role) == ("invited", "admin")


def test_invitation_admits_outside_the_allowed_domain() -> None:
    decision = decide_registration(
        email="dana@contractor.com", invitation=_invitation(), allowed_domain="example.com"
    )
    assert decision.kind == "invited"


def test_allowed_domain_registers_a_viewer() -> None:
    decision = decide_registration(
        email="Alice@Example.com", invitation=None, allowed_domain="example.com"
    )
    assert (decision.kind, decision.role) == ("domain", "viewer")


@pytest.mark.parametrize("email", ["bob@sub.example.com", "carol@other.com", "x@notexample.com"])
def test_other_domains_are_refused(email: str) -> None:
    assert (
        decide_registration(email=email, invitation=None, allowed_domain="example.com").kind
        == "refused"
    )


@pytest.mark.parametrize("domain", [None, ""])
def test_empty_domain_means_invitation_only(domain: str | None) -> None:
    assert (
        decide_registration(email="a@example.com", invitation=None, allowed_domain=domain).kind
        == "refused"
    )


def test_effective_status_derives_expired_only_for_pending() -> None:
    assert effective_status(_invitation(days=-1), _NOW) == "expired"
    assert effective_status(_invitation(days=1), _NOW) == "pending"
    assert effective_status(_invitation(status="revoked", days=-1), _NOW) == "revoked"


_KELVIN = chr(0x212A)  # str.lower() folds it to ASCII "k"


@pytest.mark.parametrize("kelvin", [f"bob@acme{_KELVIN}.com", f"bo{_KELVIN}@acme.com"])
def test_kelvin_sign_look_alike_is_not_folded_to_ascii(kelvin: str) -> None:
    # The value must be refused, not matched to the ASCII look-alike.
    with pytest.raises(InvalidEmailError):
        normalize_email(kelvin)


def test_kelvin_sign_domain_is_refused() -> None:
    with pytest.raises(InvalidDomainError):
        normalize_domain(f"ac{_KELVIN}.com")
