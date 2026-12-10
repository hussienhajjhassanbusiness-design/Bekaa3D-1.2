# syntax=docker/dockerfile:1

# ---- Builder: compile deps into a venv ----
FROM python:3.13-slim AS builder

# Use HTTPS to avoid transparent HTTP caches serving mismatched archives.
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' \
        /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

ENV VENV_PATH=/opt/venv
RUN python -m venv "$VENV_PATH"
ENV PATH="$VENV_PATH/bin:$PATH"

WORKDIR /build
COPY pyproject.toml requirements.txt ./

# Runtime lock only: exact, hash-checked versions (CONTRIBUTING.md "Dependencies").
# Installed before src is copied, so a source change reuses this cached layer.
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir --require-hashes -r requirements.txt

# Then the project itself, without resolving anything further.
COPY src ./src
RUN pip install --no-cache-dir --no-deps .

# ---- Runtime: slim image, no compilers ----
FROM python:3.13-slim AS runtime

# Use HTTPS to avoid transparent HTTP caches serving mismatched archives.
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' \
        /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 appuser

ENV VENV_PATH=/opt/venv
COPY --from=builder "$VENV_PATH" "$VENV_PATH"
ENV PATH="$VENV_PATH/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app
COPY --chown=appuser:appuser src ./src
COPY --chown=appuser:appuser alembic.ini ./
COPY --chown=appuser:appuser migrations ./migrations

# Storage roots owned by appuser: an empty named volume mounted on /data copies this
# ownership on first use, so the app can write uploads. Dev bind-mounts over these paths.
RUN mkdir -p /data/media_public /data/uploads_private /data/stl_private \
    && chown -R appuser:appuser /data

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8000/health/live || exit 1

# Keep-alive must outlast every proxy's idle upstream connection (Node's agent: 5 s, the
# same as uvicorn's default), or a reused socket closes mid-request: ECONNRESET, a 500.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--app-dir", "src", \
     "--timeout-keep-alive", "75"]
