"""Operator commands, run on the server through the api image (VS-021):

    dc run --rm -e PYTHONPATH=/app/src api python -m app.cli create-admin --email you@example.com
    dc run --rm -e PYTHONPATH=/app/src api python -m app.cli send-test-email --to you@example.com

Nothing here is reachable over HTTP. Neither command prints a secret.
"""

import argparse
import asyncio
import sys
from collections.abc import Sequence

from app.core import models as _models  # noqa: F401 - registers models onto Base.metadata
from app.core.config import get_settings
from app.core.database import make_engine, make_session_factory
from app.identity.application.commands.promote_to_admin import (
    PromoteToAdmin,
    PromotionOutcome,
    PromotionResult,
)
from app.identity.infrastructure.repositories import (
    OAuthIdentityRepository,
    UserRepository,
)
from app.integrations.email.console import ConsoleEmailProvider
from app.integrations.email.errors import EmailConfigurationError, EmailSendError
from app.integrations.email.factory import get_email_provider
from app.platform.infrastructure.audit_writer import SqlAuditWriter

EXIT_OK = 0
EXIT_REFUSED = 2

_REFUSALS = {
    PromotionOutcome.NOT_FOUND: "no account with that email; register on the site first",
    PromotionOutcome.NOT_LIVE: "that account is deactivated, anonymised or deleted",
    PromotionOutcome.NOT_VERIFIED: "that account's email is not verified; verify it first",
    PromotionOutcome.NO_PASSWORD: (
        "that account signed up with Google and has no password; "
        "use forgot password on the site to set one first"
    ),
}


async def create_admin(email: str) -> int:
    settings = get_settings()
    engine = make_engine(settings.database_url)
    try:
        async with make_session_factory(engine)() as session, session.begin():
            result: PromotionResult = await PromoteToAdmin(
                UserRepository(session), SqlAuditWriter(session), OAuthIdentityRepository(session)
            ).execute(email=email)
    finally:
        await engine.dispose()

    if result.outcome is PromotionOutcome.PROMOTED:
        print(f"promoted {email} (id {result.user_id}) to admin; existing sessions revoked")
        print("next: log in; the admin area asks for authenticator (MFA) enrolment first")
        return EXIT_OK
    if result.outcome is PromotionOutcome.ALREADY_ADMIN:
        print(f"{email} is already an admin; nothing changed")
        return EXIT_OK
    print(f"error: {_REFUSALS[result.outcome]}", file=sys.stderr)
    return EXIT_REFUSED


async def send_test_email(to: str) -> int:
    """Sends the real verification email with a dummy token: it renders and delivers like
    the real one, but its link verifies nothing."""
    settings = get_settings()
    try:
        provider = get_email_provider(settings)
    except (EmailConfigurationError, NotImplementedError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return EXIT_REFUSED
    if isinstance(provider, ConsoleEmailProvider):
        print("EMAIL_PROVIDER is console: nothing will be sent (set EMAIL_PROVIDER=resend)")
    try:
        await provider.send(
            to=to,
            template="verification_email",
            payload={"token": "TEST-ONLY-NOT-A-REAL-TOKEN", "expires_at": None},
        )
    except EmailSendError as exc:
        print(f"error: send failed: {exc}", file=sys.stderr)
        return EXIT_REFUSED
    print(f"send accepted for {to} via {settings.email_provider}; check the inbox and spam")
    return EXIT_OK


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    admin = commands.add_parser("create-admin", help="promote a verified account to admin")
    admin.add_argument("--email", required=True)
    test = commands.add_parser("send-test-email", help="send one test email to an address")
    test.add_argument("--to", required=True)
    args = parser.parse_args(argv)
    if args.command == "create-admin":
        return asyncio.run(create_admin(args.email))
    return asyncio.run(send_test_email(args.to))


if __name__ == "__main__":
    sys.exit(main())
