from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: str = "development"
    debug: bool = False
    base_url: str = "http://localhost:8000"
    # Where email links point (BUG-09): the customer-facing frontend, not the
    # API. Tokens travel in the URL fragment, which browsers never send to a
    # server - see docs/notification-contract.md "Links in emails".
    frontend_base_url: str = "http://localhost:3000"
    app_version: str = "0.1.0"
    git_commit_sha: str = "unknown"

    database_url: str
    redis_url: str

    jwt_signing_key: str
    csrf_secret: str
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    # The IP-hash pepper (ADR-028); the env name predates the rotating DB salt.
    # Read only by `install_ip_hash_key`; a change needs a restart (lru_cache).
    ip_hash_salt: SecretStr
    # The key of the contact-phone hash (ADR-024 d6). NEVER rotated: every cash block
    # and open-cash-order match depends on it. Checked at boot (check_phone_hash_salt).
    phone_hash_salt: SecretStr
    # Encrypts the stored TOTP secret (database-design.md 5.6 requires
    # `secret_ciphertext`). Distinct from jwt_signing_key and csrf_secret on
    # purpose: one key, one job, so rotating or leaking one does not widen
    # into the others.
    mfa_secret_key: str
    # Shown by the authenticator app beside the account name.
    mfa_issuer: str = "Bekaa3D"

    storage_root: str = "/data"
    stl_private_dir: str = "/data/stl_private"
    uploads_private_dir: str = "/data/uploads_private"
    media_public_dir: str = "/data/media_public"
    # Public URL prefix the media directory is served under (nginx, VS-020).
    media_public_url: str = "/media"

    scanner: str = "clamav"
    clamav_host: str = "clamav"
    clamav_port: int = 3310
    clamav_timeout_seconds: float = 30.0
    xaccel_prefix: str = "/protected"

    # `manual` (ADR-049, production's V1 provider), `mock`, or `none` (checkout answers 503).
    payment_provider: str = "mock"
    # Signs mock webhooks; the default is refused outside development and test.
    mock_webhook_secret: str = "mock-webhook-dev-secret"
    whish_base_url: str = ""
    whish_channel: str = ""
    whish_secret: str = ""
    whish_webhook_ips: str = ""
    whish_verify_signature: bool = False

    # `console` (logs only; refused in production unless allowed below) or `resend` (VS-021).
    email_provider: str = "console"
    email_provider_key: SecretStr = SecretStr("")
    # The bare sender address and its display name: mail goes out as `Bekaa3D <orders@...>`.
    email_from: str = "no-reply@example.com"
    email_from_name: str = "Bekaa3D"
    # Where customers' replies land (a real inbox: the sender domain receives no mail).
    email_reply_to: str = ""
    email_timeout_seconds: float = 10.0
    # A deliberate "browse-only" production: console would mark every email sent while
    # dropping it, so production refuses it unless this is set.
    email_allow_console_in_production: bool = False

    captcha_provider: str = "turnstile"
    turnstile_secret: str = ""
    turnstile_timeout_seconds: float = 5.0

    # VS-051 "Continue with Google". Off unless the flag is true AND both credentials are set;
    # `google_login_available` is the one place that decides, and production needs none of
    # these three to keep working.
    google_oauth_enabled: bool = False
    google_client_id: str = ""
    google_client_secret: SecretStr = SecretStr("")

    sentry_dsn: str = ""
    log_level: str = "INFO"

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def google_login_available(self) -> bool:
        """True only when the flag is on and the OAuth client is fully configured."""
        return (
            self.google_oauth_enabled
            and bool(self.google_client_id.strip())
            and bool(self.google_client_secret.get_secret_value().strip())
        )

    @property
    def google_login_misconfigured(self) -> bool:
        """The flag is on but a credential is missing: treated as off, and logged at boot."""
        return self.google_oauth_enabled and not self.google_login_available


@lru_cache
def get_settings() -> Settings:
    return Settings()
