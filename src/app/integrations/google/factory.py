from app.core.config import Settings, get_settings
from app.integrations.google.client import GoogleOidcClient
from app.integrations.google.ports import GoogleOidcPort

REDIRECT_PATH = "/api/v1/auth/google/callback"

# One client per process so Google's signing keys are cached across requests.
_client: GoogleOidcClient | None = None
_client_key: tuple[str, str, str] | None = None


def redirect_uri(settings: Settings) -> str:
    """Built from BASE_URL (https://<domain> in production), never from the request."""
    return settings.base_url.rstrip("/") + REDIRECT_PATH


def google_oidc(settings: Settings) -> GoogleOidcPort:
    global _client, _client_key
    key = (
        settings.google_client_id,
        settings.google_client_secret.get_secret_value(),
        redirect_uri(settings),
    )
    if _client is None or _client_key != key:
        _client = GoogleOidcClient(client_id=key[0], client_secret=key[1], redirect_uri=key[2])
        _client_key = key
    return _client


def get_google_oidc() -> GoogleOidcPort:
    """FastAPI dependency; tests override it with a FakeGoogleOidc."""
    return google_oidc(get_settings())
