"""Continue with Google (VS-051, ADR-060): `/auth/providers`, `/auth/google/start`,
`/auth/google/reauth` and `/auth/google/callback`.

The two sign-in endpoints are browser navigations, so every outcome is a redirect, never JSON:
success lands on the site (with the session cookies, exactly as a password login sets them) and
every failure lands on `/login?error=google_<code>`. Nothing Google sends back is echoed.

With the feature off (flag false, or a credential missing) the three Google routes answer the same
404 as a route that does not exist. The route needs no database while it talks to Google: the
callback opens its own short transaction only after the ID token is verified."""

from typing import Annotated, Final
from urllib.parse import urlencode
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from redis.exceptions import RedisError

from app.api.cookies import cookie_secure, set_session_cookies
from app.api.dependencies import client_ip
from app.core.config import get_settings
from app.core.exceptions import ApiError
from app.core.rate_limit import enforce_rate_limit, rate_limiter
from app.core.security import hash_ip
from app.identity.api.dependencies import (
    current_verified_user,
    not_found_error,
    user_agent,
)
from app.identity.api.schemas import AuthProvidersRead
from app.identity.application.commands.google_login import ConfirmGoogleReauth, GoogleLogin
from app.identity.application.services.google_oauth_state import (
    FLOW_TTL,
    STATE_COOKIE,
    STATE_COOKIE_PATH,
    GoogleOAuthStore,
    OAuthFlow,
    code_challenge,
    new_flow,
    read_flow,
    safe_return_to,
    sign_flow,
    states_match,
)
from app.identity.domain.entities import User
from app.identity.domain.enums import GoogleRefusal
from app.identity.domain.exceptions import GoogleLoginRefusedError, InvalidSessionError
from app.identity.infrastructure.failed_login_audit import record_failed_login
from app.identity.infrastructure.repositories import (
    OAuthIdentityRepository,
    PasswordResetTokenRepository,
    SessionRepository,
    UserRepository,
    VerificationTokenRepository,
)
from app.integrations.google.factory import get_google_oidc
from app.integrations.google.ports import (
    GoogleOidcPort,
    GoogleTokenInvalidError,
    GoogleUnavailableError,
)
from app.platform.public import SqlAuditWriter, SqlOutboxWriter

logger = structlog.get_logger()

START_LIMIT: Final = 30
CALLBACK_LIMIT: Final = 30
# Accounts created here have no captcha, so their creation is capped per IP on its own.
REGISTER_LIMIT: Final = 10
WINDOW_SECONDS: Final = 3_600

_PROVIDERS_LIMIT = rate_limiter(key_prefix="auth:providers", limit=120, window_seconds=3_600)

providers_router = APIRouter(prefix="/auth", tags=["auth"])


@providers_router.get(
    "/providers",
    response_model=AuthProvidersRead,
    dependencies=[Depends(_PROVIDERS_LIMIT)],
    summary="Which optional sign-in methods are available",
)
async def read_auth_providers(response: Response) -> AuthProvidersRead:
    response.headers["Cache-Control"] = "no-store"
    return AuthProvidersRead(google=get_settings().google_login_available)


async def require_google_enabled() -> None:
    """Off means "no such route": the same 404 an unknown path gets."""
    if not get_settings().google_login_available:
        raise not_found_error()


google_router = APIRouter(
    prefix="/auth/google", tags=["auth"], dependencies=[Depends(require_google_enabled)]
)

# Refusal reason -> the code the login page turns into plain words.
_REFUSAL_CODES: Final = {
    GoogleRefusal.UNVERIFIED_EMAIL: "google_unverified_email",
    GoogleRefusal.ADMIN_NOT_ALLOWED: "google_admin_not_allowed",
    GoogleRefusal.ACCOUNT_DISABLED: "google_account_disabled",
    GoogleRefusal.OTHER_ACCOUNT_LINKED: "google_other_account_linked",
    GoogleRefusal.REAUTH_MISMATCH: "google_reauth_mismatch",
    GoogleRefusal.TOKEN_INVALID: "google_failed",
    GoogleRefusal.STATE_INVALID: "google_expired",
}


def _frontend(path: str) -> str:
    return get_settings().frontend_base_url.rstrip("/") + path


def _with_query(path: str, **params: str) -> str:
    separator = "&" if "?" in path else "?"
    return path + separator + urlencode(params)


def _finish(response: RedirectResponse) -> RedirectResponse:
    """Every response here: the one-shot cookie goes, and nothing is cacheable."""
    response.delete_cookie(
        STATE_COOKIE,
        path=STATE_COOKIE_PATH,
        httponly=True,
        secure=cookie_secure(),
        samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


def _error_redirect(code: str, flow: OAuthFlow | None = None) -> RedirectResponse:
    """A re-confirmation (`reauth`) returns to the page that asked; sign-in returns to login."""
    if flow is not None and flow.purpose == "reauth":
        target = _with_query(flow.return_to, google_error=code)
    elif flow is not None and flow.return_to != "/":
        target = "/login?" + urlencode({"error": code, "returnTo": flow.return_to})
    else:
        target = "/login?" + urlencode({"error": code})
    return _finish(RedirectResponse(_frontend(target), status_code=status.HTTP_302_FOUND))


def _to_google(oidc: GoogleOidcPort, flow: OAuthFlow, *, prompt: str) -> RedirectResponse:
    url = oidc.authorization_url(
        state=flow.state,
        nonce=flow.nonce,
        code_challenge=code_challenge(flow.code_verifier),
        prompt=prompt,
    )
    response = RedirectResponse(url, status_code=status.HTTP_302_FOUND)
    # Lax, not Strict: the callback is a cross-site top-level GET from accounts.google.com, and a
    # Strict cookie would not be sent with it.
    response.set_cookie(
        STATE_COOKIE,
        sign_flow(flow),
        max_age=int(FLOW_TTL.total_seconds()),
        httponly=True,
        secure=cookie_secure(),
        samesite="lax",
        path=STATE_COOKIE_PATH,
    )
    response.headers["Cache-Control"] = "no-store"
    return response


async def _limited(request: Request, *, prefix: str, limit: int) -> bool:
    """True when this IP is over the limit. A navigation cannot show a JSON 429."""
    ip = client_ip(request) or "unknown"
    try:
        await enforce_rate_limit(
            request,
            Response(),
            key_prefix=prefix,
            subject=ip,
            limit=limit,
            window_seconds=WINDOW_SECONDS,
        )
    except ApiError as exc:
        if exc.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            return True
        raise
    return False


ReturnTo = Annotated[str | None, Query(alias="returnTo", max_length=1000)]


class _NewAccountsLimitedError(Exception):
    """Internal: the per-IP cap on accounts created without a captcha was hit."""


@google_router.get(
    "/start",
    status_code=status.HTTP_302_FOUND,
    response_class=RedirectResponse,
    summary="Begin Continue with Google (a redirect to Google)",
    responses={
        302: {"description": "To Google, or to /login?error=google_rate_limited."},
        404: {"description": "Google sign-in is not enabled."},
    },
)
async def google_start(
    request: Request,
    return_to: ReturnTo = None,
    oidc: GoogleOidcPort = Depends(get_google_oidc),
) -> RedirectResponse:
    if await _limited(request, prefix="auth:google-start", limit=START_LIMIT):
        return _error_redirect("google_rate_limited")
    flow = new_flow(return_to=safe_return_to(return_to), purpose="login", user_id=None)
    return _to_google(oidc, flow, prompt="select_account")


@google_router.get(
    "/reauth",
    status_code=status.HTTP_302_FOUND,
    response_class=RedirectResponse,
    summary="Re-confirm with Google before deleting an account that has no password",
    responses={
        302: {"description": "To Google, or back with ?google_error=..."},
        401: {"description": "AUTH_REQUIRED."},
        404: {"description": "Google sign-in is not enabled."},
    },
)
async def google_reauth_start(
    request: Request,
    return_to: ReturnTo = None,
    user: User = Depends(current_verified_user),
    oidc: GoogleOidcPort = Depends(get_google_oidc),
) -> RedirectResponse:
    path = safe_return_to(return_to)
    if await _limited(request, prefix="auth:google-start", limit=START_LIMIT):
        return _error_redirect(
            "google_rate_limited",
            new_flow(return_to=path, purpose="reauth", user_id=user.id),
        )
    flow = new_flow(return_to=path, purpose="reauth", user_id=user.id)
    # `login` forces Google to ask for the account again rather than reuse a live session.
    return _to_google(oidc, flow, prompt="login")


async def _audit_refusal(request: Request, *, reason: str, user_id: UUID | None = None) -> None:
    ip = client_ip(request)
    await record_failed_login(
        request.app.state.db_session_factory,
        ip_hash=hash_ip(ip) if ip else None,
        request_id=getattr(request.state, "request_id", None),
        reason=f"google_{reason}",
        user_id=user_id,
    )


@google_router.get(
    "/callback",
    status_code=status.HTTP_302_FOUND,
    response_class=RedirectResponse,
    summary="Where Google sends the visitor back (always a redirect)",
    responses={
        302: {"description": "To the site with a session, or to /login?error=google_..."},
        404: {"description": "Google sign-in is not enabled."},
    },
)
async def google_callback(
    request: Request,
    code: Annotated[str | None, Query(max_length=2048)] = None,
    state: Annotated[str | None, Query(max_length=512)] = None,
    error: Annotated[str | None, Query(max_length=128)] = None,
    agent: str | None = Depends(user_agent),
    oidc: GoogleOidcPort = Depends(get_google_oidc),
) -> RedirectResponse:
    if await _limited(request, prefix="auth:google-callback", limit=CALLBACK_LIMIT):
        return _error_redirect("google_rate_limited")

    try:
        flow = read_flow(request.cookies.get(STATE_COOKIE))
    except InvalidSessionError:
        await _audit_refusal(request, reason=GoogleRefusal.STATE_INVALID)
        return _error_redirect("google_expired")
    if not states_match(flow.state, state):
        await _audit_refusal(request, reason=GoogleRefusal.STATE_INVALID, user_id=flow.user_id)
        return _error_redirect("google_expired", flow)
    if error is not None:
        # The visitor said no at Google (or Google refused): nothing to verify.
        return _error_redirect(
            "google_cancelled" if error == "access_denied" else "google_failed", flow
        )

    store = GoogleOAuthStore(request.app.state.redis)
    try:
        first_use = await store.claim_state(flow.state)
    except RedisError:
        await logger.aerror("google_state_store_unavailable")
        return _error_redirect("google_unavailable", flow)
    if not first_use:
        await _audit_refusal(request, reason=GoogleRefusal.STATE_INVALID, user_id=flow.user_id)
        return _error_redirect("google_expired", flow)
    if not code:
        return _error_redirect("google_failed", flow)

    try:
        claims = await oidc.exchange_and_verify(
            code=code, code_verifier=flow.code_verifier, nonce=flow.nonce
        )
    except GoogleTokenInvalidError:
        await _audit_refusal(request, reason=GoogleRefusal.TOKEN_INVALID, user_id=flow.user_id)
        return _error_redirect("google_failed", flow)
    except GoogleUnavailableError:
        return _error_redirect("google_unavailable", flow)

    ip = client_ip(request)
    ip_hash = hash_ip(ip) if ip else None
    request_id = getattr(request.state, "request_id", None)
    factory = request.app.state.db_session_factory

    if flow.purpose == "reauth":
        if flow.user_id is None:
            return _error_redirect("google_expired", flow)
        try:
            async with factory() as db, db.begin():
                await ConfirmGoogleReauth(
                    users=UserRepository(db),
                    identities=OAuthIdentityRepository(db),
                    audit=SqlAuditWriter(db),
                ).execute(
                    user_id=flow.user_id,
                    subject=claims.subject,
                    ip_hash=ip_hash,
                    request_id=request_id,
                )
        except GoogleLoginRefusedError as exc:
            await _audit_refusal(request, reason=exc.reason, user_id=exc.user_id)
            return _error_redirect(_REFUSAL_CODES[GoogleRefusal(exc.reason)], flow)
        try:
            await store.grant_reauth(flow.user_id)
        except RedisError:
            await logger.aerror("google_state_store_unavailable")
            return _error_redirect("google_unavailable", flow)
        return _finish(
            RedirectResponse(
                _frontend(_with_query(flow.return_to, reauth="google")),
                status_code=status.HTTP_302_FOUND,
            )
        )

    async def before_new_account() -> None:
        if await _limited(request, prefix="auth:google-register", limit=REGISTER_LIMIT):
            raise _NewAccountsLimitedError

    try:
        async with factory() as db, db.begin():
            result = await GoogleLogin(
                users=UserRepository(db),
                identities=OAuthIdentityRepository(db),
                sessions=SessionRepository(db),
                verification_tokens=VerificationTokenRepository(db),
                reset_tokens=PasswordResetTokenRepository(db),
                outbox=SqlOutboxWriter(db),
                audit=SqlAuditWriter(db),
            ).execute(
                subject=claims.subject,
                email=claims.email,
                email_verified=claims.email_verified,
                ip_hash=ip_hash,
                user_agent=agent,
                request_id=request_id,
                before_new_account=before_new_account,
            )
    except _NewAccountsLimitedError:
        return _error_redirect("google_rate_limited", flow)
    except GoogleLoginRefusedError as exc:
        await _audit_refusal(request, reason=exc.reason, user_id=exc.user_id)
        return _error_redirect(_REFUSAL_CODES[GoogleRefusal(exc.reason)], flow)

    response = RedirectResponse(_frontend(flow.return_to), status_code=status.HTTP_302_FOUND)
    set_session_cookies(
        response,
        access_token=result.session.access_token,
        refresh_token=result.session.refresh_token,
        csrf_token=result.session.csrf_token,
    )
    return _finish(response)
