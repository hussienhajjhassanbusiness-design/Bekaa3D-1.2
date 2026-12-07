from app.core.config import Settings
from app.integrations.email.config_check import KNOWN_PROVIDERS, email_config_problem
from app.integrations.email.console import ConsoleEmailProvider
from app.integrations.email.errors import EmailConfigurationError
from app.integrations.email.ports import EmailProviderPort
from app.integrations.email.resend import ResendEmailProvider


def get_email_provider(settings: Settings) -> EmailProviderPort:
    """The configured provider, or an exception the worker dies on at startup.

    An unknown name stays a NotImplementedError (the worker's contract since VS-002);
    every other bad setting is an EmailConfigurationError."""
    if settings.email_provider not in KNOWN_PROVIDERS:
        raise NotImplementedError(
            f"Email provider {settings.email_provider!r} is not implemented - "
            f"choose one of: {', '.join(KNOWN_PROVIDERS)}."
        )
    problem = email_config_problem(settings)
    if problem is not None:
        raise EmailConfigurationError(problem)
    if settings.email_provider == "console":
        return ConsoleEmailProvider()
    return ResendEmailProvider(
        api_key=settings.email_provider_key.get_secret_value().strip(),
        from_address=settings.email_from.strip(),
        from_name=settings.email_from_name,
        reply_to=settings.email_reply_to.strip() or None,
        frontend_base_url=settings.frontend_base_url,
        timeout_seconds=settings.email_timeout_seconds,
    )
