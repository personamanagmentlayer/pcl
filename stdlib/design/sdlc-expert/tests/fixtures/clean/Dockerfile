# Pinned by digest: a tag is a mutable pointer (L4).
FROM python:3.14-slim@sha256:1d2e3f405162738495a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 LC_ALL=C TZ=UTC
WORKDIR /app

COPY uv.lock pyproject.toml ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev

COPY src/ ./src/
USER 10001:10001
ENTRYPOINT ["python", "-m", "billing.invoice"]
