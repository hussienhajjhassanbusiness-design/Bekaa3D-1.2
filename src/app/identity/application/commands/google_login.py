"""Sign in with Google (VS-051, ADR-060): the account rules, in one transaction.

The ID token has already been verified by the Google adapter; this decides what the verified
identity may do. Lock order is `users` then `sessions`, as everywhere, and the unique indexes
(live email, Google `sub`, one Google account per user) settle every race.

Rules, in order (plan section 4):
1. A `sub` we already know signs in that user.
2. A new `sub` needs an email Google has verified.
3. No account for the email -> a new verified customer with no password.
4. An administrator, or an account that cannot sign in -> refused; nothing is linked.
5. An account already linked to a *different* Google account -> refused.
6. A verified account -> linked.
7. An unverified account -> verified, its password removed, every session ended, its tokens
   burned, then linked: whoever pre-registered the address did not own the mailbox.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from app.identity.application.ports import (
    OAuthIdentityStore,
    PasswordResetTokenStore,
    SessionStore,
    UserStore,
    VerificationTokenStore,
)
from app.identity.application.services.session_issuer import IssuedSession, issue_session
from app.identity.domain.entities import OAuthIdentity, User
from app.identity.domain.enums import GoogleRefusal, OAuthProvider, UserRole
from app.identity.domain.exceptions import GoogleLoginRefusedError
from app.platform.application.ports.audit_writer import AuditWriter
from app.platform.application.ports.outbox_writer import OutboxWriter

LINKED_EMAIL_TEMPLATE = "google_account_linked"
ENTITY_TYPE = "User"


@dataclass(frozen=True)
class GoogleLoginResult:
    user_id: UUID
    created: bool
    linked: bool
    session: IssuedSession


class GoogleLogin:
    def __init__(
        self,
        *,
        users: UserStore,
        identities: OAuthIdentityStore,
        sessions: SessionStore,
        verification_tokens: VerificationTokenStore,
        reset_tokens: PasswordResetTokenStore,
        outbox: OutboxWriter,
        audit: AuditWriter,
    ) -> None:
        self._users = users
        self._identities = identities
        self._sessions = sessions
        self._verification_tokens = verification_tokens
        self._reset_tokens = reset_tokens
        self._outbox = outbox
        self._audit = audit

    async def execute(
        self,
        *,
        subject: str,
        email: str | None,
        email_verified: bool,
        ip_hash: str | None,
        user_agent: str | None,
        request_id: str | None,
        before_new_account: Callable[[], Awaitable[None]] | None = None,
    ) -> GoogleLoginResult:
        """`before_new_account` runs just before a new account is inserted (the route's
        per-IP cap on accounts created without a captcha); it may raise."""
        now = datetime.now(UTC)

        known = await self._identities.get_by_subject(
            provider=OAuthProvider.GOOGLE, subject=subject
        )
        if known is not None:
            user = await self._users.get_by_id_for_update(known.user_id)
            if user is None:
                raise GoogleLoginRefusedError(GoogleRefusal.ACCOUNT_DISABLED)
            self._require_allowed(user)
            await self._identities.touch_login(known.id, at=now)
            return await self._signed_in(
                user,
                created=False,
                linked=False,
                ip_hash=ip_hash,
                user_agent=user_agent,
                request_id=request_id,
            )

        if not email_verified or not email:
            raise GoogleLoginRefusedError(GoogleRefusal.UNVERIFIED_EMAIL)

        user = await self._users.get_by_email_for_update(email)
        created = False
        if user is None:
            if before_new_account is not None:
                await before_new_account()
            user = await self._users.add_verified_without_password(email=email, at=now)
            if user is None:
                # A simultaneous registration of the same address won; treat it as existing.
                user = await self._users.get_by_email_for_update(email)
                if user is None:
                    raise GoogleLoginRefusedError(GoogleRefusal.TOKEN_INVALID)
            else:
                created = True

        was_unverified = False
        sessions_revoked = 0
        if not created:
            self._require_allowed(user)
            link = await self._identities.get_for_user(
                user_id=user.id, provider=OAuthProvider.GOOGLE
            )
            if link is not None:
                if link.subject != subject:
                    raise GoogleLoginRefusedError(
                        GoogleRefusal.OTHER_ACCOUNT_LINKED, user_id=user.id
                    )
                # The same Google account, linked a moment ago by a simultaneous callback.
                await self._identities.touch_login(link.id, at=now)
                return await self._signed_in(
                    user,
                    created=False,
                    linked=False,
                    ip_hash=ip_hash,
                    user_agent=user_agent,
                    request_id=request_id,
                )
            if not user.is_verified:
                was_unverified = True
                sessions_revoked = await self._take_over_unverified(user, now)

        identity = await self._identities.add_if_absent(
            user_id=user.id, provider=OAuthProvider.GOOGLE, subject=subject, email=email
        )
        if identity is None:
            # Lost a race on `sub` or on the user's single Google slot: only a link to this
            # very user is acceptable, anything else is someone else's account.
            identity = await self._identities.get_by_subject(
                provider=OAuthProvider.GOOGLE, subject=subject
            )
            if identity is None or identity.user_id != user.id:
                raise GoogleLoginRefusedError(GoogleRefusal.OTHER_ACCOUNT_LINKED, user_id=user.id)
            created = False
        await self._identities.touch_login(identity.id, at=now)

        if created:
            await self._audit.record(
                actor_user_id=user.id,
                action="user.registered_via_google",
                entity_type=ENTITY_TYPE,
                entity_id=user.id,
                request_id=request_id,
                ip_hash=ip_hash,
            )
        else:
            await self._audit.record(
                actor_user_id=user.id,
                action="user.google_linked",
                entity_type=ENTITY_TYPE,
                entity_id=user.id,
                after_data={
                    "was_unverified": was_unverified,
                    "password_removed": was_unverified,
                    "sessions_revoked": sessions_revoked,
                },
                request_id=request_id,
                ip_hash=ip_hash,
            )
            # The mailbox owner is told, so a link they did not expect is noticed (D3).
            await self._outbox.add(
                user_id=user.id,
                recipient_email=user.email,
                template=LINKED_EMAIL_TEMPLATE,
                payload={"linked_at": now.isoformat()},
            )
        return await self._signed_in(
            user,
            created=created,
            linked=not created,
            ip_hash=ip_hash,
            user_agent=user_agent,
            request_id=request_id,
        )

    @staticmethod
    def _require_allowed(user: User) -> None:
        """Administrators never use Google (they keep password + TOTP), and disabled,
        anonymised or deleted accounts stay blocked. Checked on every Google sign-in."""
        if user.role is UserRole.ADMIN:
            raise GoogleLoginRefusedError(GoogleRefusal.ADMIN_NOT_ALLOWED, user_id=user.id)
        if not user.can_authenticate:
            raise GoogleLoginRefusedError(GoogleRefusal.ACCOUNT_DISABLED, user_id=user.id)

    async def _take_over_unverified(self, user: User, now: datetime) -> int:
        user.mark_verified(now)
        user.remove_password(at=now)
        user.invalidate_credentials(now)
        await self._users.save(user)
        revoked = await self._sessions.revoke_all_for_user(user_id=user.id, at=now)
        await self._verification_tokens.consume_outstanding_for_user(user_id=user.id, at=now)
        await self._reset_tokens.consume_outstanding_for_user(user_id=user.id, at=now)
        return revoked

    async def _signed_in(
        self,
        user: User,
        *,
        created: bool,
        linked: bool,
        ip_hash: str | None,
        user_agent: str | None,
        request_id: str | None,
    ) -> GoogleLoginResult:
        session = await issue_session(
            user=user,
            sessions=self._sessions,
            audit=self._audit,
            audit_action="user.google_logged_in",
            audit_after=None,
            ip_hash=ip_hash,
            user_agent=user_agent,
            request_id=request_id,
        )
        return GoogleLoginResult(user_id=user.id, created=created, linked=linked, session=session)


class ConfirmGoogleReauth:
    """The signed-in user proves, with a fresh Google sign-in, that they are the Google account
    linked to this Bekaa3D account (account deletion for an account with no password)."""

    def __init__(
        self, *, users: UserStore, identities: OAuthIdentityStore, audit: AuditWriter
    ) -> None:
        self._users = users
        self._identities = identities
        self._audit = audit

    async def execute(
        self, *, user_id: UUID, subject: str, ip_hash: str | None, request_id: str | None
    ) -> None:
        user = await self._users.get_by_id(user_id)
        if user is None or not user.can_authenticate or user.role is UserRole.ADMIN:
            raise GoogleLoginRefusedError(GoogleRefusal.ACCOUNT_DISABLED, user_id=user_id)
        identity: OAuthIdentity | None = await self._identities.get_for_user(
            user_id=user_id, provider=OAuthProvider.GOOGLE
        )
        if identity is None or identity.subject != subject:
            raise GoogleLoginRefusedError(GoogleRefusal.REAUTH_MISMATCH, user_id=user_id)
        await self._audit.record(
            actor_user_id=user_id,
            action="user.google_reauthenticated",
            entity_type=ENTITY_TYPE,
            entity_id=user_id,
            request_id=request_id,
            ip_hash=ip_hash,
        )
