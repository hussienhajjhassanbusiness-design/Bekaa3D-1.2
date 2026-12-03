"""`GET /api/v1/settings/public` is rate limited, and says so the standard way.

api-endpoints.md:230 lists `429` as the only error this endpoint can return, so
the limiter is part of its contract rather than an optional hardening.

The policy itself is asserted from `PUBLIC_RATE_LIMIT` rather than from a number
copied into this file. That matters: this is the codebase's first public-read
limit - every other limiter guards an auth route - so its value is an
operational decision that may well be revised. A test that hardcoded 600 would
have to be edited alongside the policy, and would silently stop proving anything
if the two drifted.
"""

import pytest
import redis.asyncio as redis_asyncio
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.platform.api.settings import (
    PUBLIC_CACHE_SECONDS,
    PUBLIC_RATE_LIMIT,
    PUBLIC_RATE_WINDOW_SECONDS,
)

PUBLIC_PATH = "/api/v1/settings/public"

# Mirrors `rate_limiter`'s key construction: one counter per prefix per client
# IP. Every request in the test suite arrives from the same TestClient host, so
# the counter is shared - which is exactly why it has to be cleared explicitly.
_LIMITER_KEYS = "ratelimit:settings:public:*"


async def _clear_limiter() -> None:
    """Reset this endpoint's counters.

    Redis is a session-scoped container and `configured_app` flushes it only
    once, at setup - so without this the test would inherit whatever count
    earlier tests left behind and pass or fail depending on execution order.
    Only this endpoint's prefix is cleared, so other tests' throttle state is
    left alone.
    """
    redis = redis_asyncio.from_url(get_settings().redis_url)  # type: ignore[no-untyped-call]
    async for key in redis.scan_iter(_LIMITER_KEYS):
        await redis.delete(key)
    await redis.aclose()


async def _set_counter(value: int) -> None:
    """Move this endpoint's one live counter to `value` (real requests created it)."""
    redis = redis_asyncio.from_url(get_settings().redis_url)  # type: ignore[no-untyped-call]
    keys = [key async for key in redis.scan_iter(_LIMITER_KEYS)]
    assert len(keys) == 1, keys
    await redis.set(keys[0], value, keepttl=True)
    await redis.aclose()


@pytest.mark.integration
@pytest.mark.usefixtures("configured_app")
async def test_the_public_endpoint_is_rate_limited_and_uses_the_standard_contract() -> None:
    """A real request proves the limiter is wired to the route; the counter is then
    moved to the edge so the last allowed request and the refusal stay cheap."""
    from app.main import app

    await _clear_limiter()
    try:
        with TestClient(app) as client:
            first = client.get(PUBLIC_PATH)
            await _set_counter(PUBLIC_RATE_LIMIT - 1)
            last_allowed = client.get(PUBLIC_PATH)
            refused = client.get(PUBLIC_PATH)

        assert first.status_code == 200
        # RateLimit-* on success too, so a client can back off before being refused.
        assert first.headers["RateLimit-Limit"] == str(PUBLIC_RATE_LIMIT)
        assert first.headers["RateLimit-Remaining"] == str(PUBLIC_RATE_LIMIT - 1)
        assert last_allowed.status_code == 200
        assert last_allowed.headers["RateLimit-Remaining"] == "0"

        # The refusal follows the project's error contract (RFC 9457, SRS 22.2).
        assert refused.status_code == 429
        assert refused.headers["content-type"] == "application/problem+json"
        assert refused.headers["RateLimit-Limit"] == str(PUBLIC_RATE_LIMIT)
        assert refused.headers["RateLimit-Remaining"] == "0"
        # A refusal must never be cached as if it were the settings.
        assert "public" not in refused.headers.get("Cache-Control", "")

        body = refused.json()
        assert body["code"] == "RATE_LIMITED"
        assert body["status"] == 429
        assert body["instance"] == PUBLIC_PATH
        assert body["request_id"]
    finally:
        # Leave no counter behind for an unrelated test to trip over.
        await _clear_limiter()


def test_the_limit_leaves_room_for_many_visitors_behind_one_carrier_ip() -> None:
    """Shoppers on mobile CGNAT share one IP; with browser caching each sends at most
    one request per cache period, so the limit must cover dozens of them at that rate."""
    per_visitor_per_window = PUBLIC_RATE_WINDOW_SECONDS // PUBLIC_CACHE_SECONDS
    assert 50 * per_visitor_per_window <= PUBLIC_RATE_LIMIT
