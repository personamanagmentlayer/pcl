"""Bearer-token verification for a resource server. Framework-free on purpose (F2, F8).

Algorithms come from an allow-list, and audience, issuer, expiry and subject are all required.
With a JWKS URL the keys come from the identity provider and rotate with it; the HMAC path exists for
local development and tests only, and Settings rejects it in production.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import jwt

from app.errors import Unauthenticated, Unavailable
from app.settings import Settings


@dataclass(frozen=True, slots=True)
class Principal:
    subject: str
    scopes: frozenset[str]

    def has_scope(self, scope: str) -> bool:
        return scope in self.scopes


class TokenVerifier:
    def __init__(self, settings: Settings) -> None:
        self._issuer = settings.jwt_issuer
        self._audience = settings.jwt_audience
        self._algorithms = list(settings.jwt_algorithms)
        self._leeway = settings.jwt_leeway_s
        self._secret = settings.jwt_secret.get_secret_value() if settings.jwt_secret else None
        self._jwks = (jwt.PyJWKClient(settings.jwt_jwks_url, cache_keys=True, lifespan=300, timeout=5)
                      if settings.jwt_jwks_url else None)

    @property
    def may_block(self) -> bool:
        """True when verification can fetch keys over the network (JWKS refresh)."""
        return self._jwks is not None

    def verify(self, token: str) -> Principal:
        try:
            key: Any = self._jwks.get_signing_key_from_jwt(token).key if self._jwks else self._secret
            claims = jwt.decode(
                token,
                key,
                algorithms=self._algorithms,
                audience=self._audience,
                issuer=self._issuer,
                leeway=self._leeway,
                options={"require": ["exp", "iat", "sub"]},
            )
        except jwt.PyJWKClientConnectionError as exc:
            raise Unavailable("the identity provider's keys are unreachable") from exc
        except jwt.PyJWTError as exc:
            raise Unauthenticated("the access token is invalid or expired") from exc
        return Principal(subject=str(claims["sub"]), scopes=frozenset(str(claims.get("scope", "")).split()))
