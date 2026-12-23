"""Framework-free units: settings coherence, cursors, token verification. No app, no database."""
from __future__ import annotations

import jwt
import pytest
from pydantic import ValidationError

from app.errors import InvalidCursor, Unauthenticated
from app.pagination import decode_cursor, encode_cursor
from app.security import TokenVerifier
from app.settings import Settings
from tests.conftest import AUDIENCE, ISSUER, SECRET

BASE = {"_env_file": None, "jwt_issuer": ISSUER, "jwt_audience": AUDIENCE}


def test_settings_fail_fast_on_incoherent_auth() -> None:
    with pytest.raises(ValidationError):
        Settings(**BASE, jwt_algorithms=["HS256"], jwt_secret="too-short")
    with pytest.raises(ValidationError):
        Settings(**BASE, jwt_algorithms=["none"])
    with pytest.raises(ValidationError):
        Settings(**BASE, jwt_algorithms=["rs256"], jwt_jwks_url="https://idp.test/jwks")  # case matters
    with pytest.raises(ValidationError):
        Settings(**BASE, jwt_algorithms=["HS256", "RS256"], jwt_secret=SECRET)
    with pytest.raises(ValidationError):
        Settings(**BASE, jwt_algorithms=["RS256"])  # no JWKS URL


def test_production_rejects_development_shortcuts() -> None:
    with pytest.raises(ValidationError, match="db_create_schema"):
        Settings(**BASE, environment="production", jwt_jwks_url="https://idp.example.com/jwks",
                 database_url="postgresql+asyncpg://db/app", db_create_schema=True)
    ok = Settings(**BASE, environment="production", jwt_jwks_url="https://idp.example.com/jwks",
                  database_url="postgresql+asyncpg://db/app")
    assert ok.jwt_algorithms == ["RS256"]


def test_cursor_round_trip_and_rejection() -> None:
    assert decode_cursor(encode_cursor(42)) == 42
    assert decode_cursor(None) is None
    for bad in ("", "!!!", encode_cursor(1)[:-2] + "zz", "djI6MQ"):  # "djI6MQ" is "v2:1"
        with pytest.raises(InvalidCursor):
            decode_cursor(bad)


def test_token_verifier_pins_algorithm_audience_and_issuer() -> None:
    verifier = TokenVerifier(Settings(**BASE, jwt_algorithms=["HS256"], jwt_secret=SECRET))
    good = jwt.encode({"sub": "u", "iss": ISSUER, "aud": AUDIENCE, "iat": 1, "exp": 4102444800,
                       "scope": "projects:read"}, SECRET, algorithm="HS256")
    principal = verifier.verify(good)
    assert principal.subject == "u" and principal.has_scope("projects:read")
    forged = jwt.encode({"sub": "u", "iss": ISSUER, "aud": AUDIENCE, "iat": 1, "exp": 4102444800},
                        SECRET * 2, algorithm="HS512")  # not on the allow-list
    no_exp = jwt.encode({"sub": "u", "iss": ISSUER, "aud": AUDIENCE, "iat": 1}, SECRET, algorithm="HS256")
    for token in (forged, no_exp, "not-a-jwt"):
        with pytest.raises(Unauthenticated):
            verifier.verify(token)
