# Two stages: resolve with uv against the committed lockfile, run as a non-root user without build tools.
# `uv lock` once before the first build: the image refuses to resolve anything the lockfile does not pin.
ARG PYTHON_VERSION=3.13
ARG UV_VERSION=0.12.3

FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM python:${PYTHON_VERSION}-slim AS build
COPY --from=uv /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY app ./app
RUN uv sync --locked --no-dev

FROM python:${PYTHON_VERSION}-slim
RUN useradd --system --uid 10001 --no-create-home app
WORKDIR /srv
COPY --from=build /srv /srv
ENV PATH="/srv/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    FORWARDED_ALLOW_IPS=10.0.0.0/8
USER 10001
EXPOSE 8000
# One process per container; scale with replicas. `fastapi run` reads [tool.fastapi] from pyproject.toml.
# FORWARDED_ALLOW_IPS: trust X-Forwarded-* only from the ingress network -- set it to your proxy's range.
CMD ["fastapi", "run", "--port", "8000", "--proxy-headers"]
