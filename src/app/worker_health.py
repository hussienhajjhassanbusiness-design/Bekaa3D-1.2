"""The worker container's health probe: arq's heartbeat check without importing the app,
which over a Windows bind mount outlasted the healthcheck timeout (ADR-053).
Exit 0 = healthy, 1 = no heartbeat. Run as `python -m app.worker_health`."""

import asyncio
import os
import sys

from arq.connections import RedisSettings
from arq.worker import async_check_health


def redis_settings() -> RedisSettings:
    return RedisSettings.from_dsn(os.environ["REDIS_URL"])


def main() -> int:
    return asyncio.run(async_check_health(redis_settings()))


if __name__ == "__main__":
    sys.exit(main())
