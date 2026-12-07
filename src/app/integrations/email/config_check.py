from app.core.config import Settings

KNOWN_PROVIDERS = ("console", "resend")


def email_config_problem(settings: Settings) -> str | None:
    """What is wrong with the email settings, or None. Never includes a secret.

    One function for three callers: the factory (the worker refuses to start on it),
    the API's startup log, and /health/ready. They cannot disagree about what
    "misconfigured" means."""
    provider = settings.email_provider
    if provider not in KNOWN_PROVIDERS:
        return f"EMAIL_PROVIDER {provider!r} is not one of {', '.join(KNOWN_PROVIDERS)}"
    if provider == "console":
        if settings.is_production and not settings.email_allow_console_in_production:
            return (
                "EMAIL_PROVIDER=console in production silently drops every email "
                "(verification, password reset, orders); set EMAIL_PROVIDER=resend, or "
                "EMAIL_ALLOW_CONSOLE_IN_PRODUCTION=true if that is really intended"
            )
        return None
    if not settings.email_provider_key.get_secret_value().strip():
        return "EMAIL_PROVIDER_KEY is empty"
    address = settings.email_from.strip()
    local, _, domain = address.rpartition("@")
    if not local or "." not in domain or any(c in address for c in " <>\r\n\t,;"):
        return "EMAIL_FROM must be a bare address such as orders@example.com"
    if domain.lower() in {"example.com", "example.org", "example.net"}:
        return "EMAIL_FROM still uses the example.com placeholder"
    name = settings.email_from_name
    if any(c in name for c in '\r\n"<>'):
        return "EMAIL_FROM_NAME contains a character that is not allowed"
    reply_to = settings.email_reply_to.strip()
    if reply_to and ("@" not in reply_to or any(c in reply_to for c in " <>\r\n\t,;")):
        return "EMAIL_REPLY_TO must be a bare address"
    if settings.email_timeout_seconds <= 0:
        return "EMAIL_TIMEOUT_SECONDS must be positive"
    return None
