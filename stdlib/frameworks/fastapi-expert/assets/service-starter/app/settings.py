"""Configuration: one typed object, read from the environment once, validated at startup (F9).

Invalid combinations fail the process at boot, not the first request that happens to need them.
List values are JSON in the environment: APP_CORS_ORIGINS='["https://app.example.com"]'.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

JOSE_ALGORITHMS = frozenset({
    "HS256", "HS384", "HS512", "RS256", "RS384", "RS512", "PS256", "PS384", "PS512",
    "ES256", "ES384", "ES512", "EdDSA",
})


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="APP_", env_file=".env", extra="ignore", frozen=True)

    environment: Literal["development", "test", "staging", "production"] = "development"
    service_name: str = "service-starter"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    # HTTP surface (F10)
    public_docs: bool = False  # serve /docs and /openapi.json from this instance
    cors_origins: list[str] = Field(default_factory=list)
    allowed_hosts: list[str] = Field(default_factory=lambda: ["*"])
    root_path: str = ""  # when a proxy mounts the service under a prefix

    # Database (F4, F5)
    database_url: str = "sqlite+aiosqlite:///./dev.db"
    db_pool_size: int = Field(default=5, ge=1)
    db_max_overflow: int = Field(default=5, ge=0)
    db_pool_timeout_s: float = Field(default=5.0, gt=0)
    db_create_schema: bool = False  # tests and throwaway development only: production runs migrations

    # Authentication: this service is a resource server; tokens come from an identity provider (F8)
    jwt_issuer: str
    jwt_audience: str
    jwt_algorithms: list[str] = Field(default_factory=lambda: ["RS256"])
    jwt_jwks_url: str | None = None
    jwt_secret: SecretStr | None = None  # HS* only -- local development and tests
    jwt_leeway_s: int = Field(default=30, ge=0, le=300)

    @model_validator(mode="after")
    def _coherent(self) -> Settings:
        algorithms = self.jwt_algorithms
        unknown = [a for a in algorithms if a not in JOSE_ALGORITHMS]  # case-sensitive names; never 'none'
        if not algorithms or unknown:
            raise ValueError(f"jwt_algorithms: a non-empty list of JOSE algorithm names; unknown {unknown}")
        hmac = any(a.startswith("HS") for a in algorithms)
        if hmac and any(not a.startswith("HS") for a in algorithms):
            raise ValueError("do not mix HMAC and asymmetric algorithms (key-confusion risk)")
        if hmac:
            if self.jwt_secret is None or len(self.jwt_secret.get_secret_value().encode()) < 32:
                raise ValueError("HS* algorithms need APP_JWT_SECRET of at least 32 bytes")
        elif not self.jwt_jwks_url:
            raise ValueError("asymmetric algorithms need APP_JWT_JWKS_URL")
        if self.environment == "production":
            problems = []
            if self.db_create_schema:
                problems.append("db_create_schema must be false (run migrations)")
            if hmac:
                problems.append("verify asymmetric tokens against the IdP's JWKS")
            if self.database_url.startswith("sqlite"):
                problems.append("use a server database")
            if "*" in self.cors_origins:
                problems.append("list CORS origins explicitly")
            if problems:
                raise ValueError("invalid production settings: " + "; ".join(problems))
        return self

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")
