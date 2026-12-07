from abc import ABC, abstractmethod
from typing import Any


class EmailProviderPort(ABC):
    @abstractmethod
    async def send(
        self,
        *,
        to: str,
        template: str,
        payload: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> None:
        """Send one email. Must raise on failure so the outbox worker can retry -
        never swallow errors here.

        `idempotency_key` is the outbox row's id: a provider that supports it uses it
        so a re-delivery after a failed commit is not sent twice."""
        raise NotImplementedError
