"""Optional product video: a YouTube or Vimeo link, never an uploaded file (ADR-059).
Any accepted link is stored in one canonical form, which `ck_products_video_url_format`
also checks, and is embedded only through the two privacy-friendly player hosts."""

import re
from dataclasses import dataclass
from enum import StrEnum
from urllib.parse import parse_qs, urlsplit

MAX_VIDEO_URL_LENGTH = 500
YOUTUBE_EMBED_ORIGIN = "https://www.youtube-nocookie.com"
VIMEO_EMBED_ORIGIN = "https://player.vimeo.com"

_YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_VIMEO_ID = re.compile(r"[0-9]{1,12}")
_VIMEO_HASH = re.compile(r"[0-9a-f]{6,20}")
_YOUTUBE_HOSTS = frozenset({"youtube.com", "www.youtube.com", "m.youtube.com"})
_YOUTUBE_PATH_PREFIXES = ("/shorts/", "/embed/", "/live/")
_VIMEO_HOSTS = frozenset({"vimeo.com", "www.vimeo.com"})

# The DB CHECK mirrors `canonical_video_url`'s two output shapes.
CANONICAL_PATTERN = (
    r"^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$"
    r"|^https://vimeo\.com/[0-9]{1,12}(/[0-9a-f]{6,20})?$"
)


class VideoProvider(StrEnum):
    YOUTUBE = "youtube"
    VIMEO = "vimeo"


@dataclass(frozen=True)
class ProductVideo:
    provider: VideoProvider
    video_id: str
    vimeo_hash: str | None = None

    @property
    def canonical_url(self) -> str:
        if self.provider is VideoProvider.YOUTUBE:
            return f"https://www.youtube.com/watch?v={self.video_id}"
        suffix = f"/{self.vimeo_hash}" if self.vimeo_hash else ""
        return f"https://vimeo.com/{self.video_id}{suffix}"

    @property
    def embed_url(self) -> str:
        if self.provider is VideoProvider.YOUTUBE:
            return f"{YOUTUBE_EMBED_ORIGIN}/embed/{self.video_id}"
        hash_param = f"h={self.vimeo_hash}&" if self.vimeo_hash else ""
        return f"{VIMEO_EMBED_ORIGIN}/video/{self.video_id}?{hash_param}dnt=1"


class InvalidVideoUrlError(ValueError):
    def __init__(self) -> None:
        super().__init__("must be a YouTube or Vimeo video link")


def parse_video_url(raw: str) -> ProductVideo:
    """Accepts only https links on the allowlisted hosts with a well-formed video id."""
    text = raw.strip()
    if len(text) > MAX_VIDEO_URL_LENGTH or any(c.isspace() for c in text):
        raise InvalidVideoUrlError()
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError as exc:
        raise InvalidVideoUrlError() from exc
    if parts.scheme != "https" or parts.username or parts.password or port is not None:
        raise InvalidVideoUrlError()
    host = (parts.hostname or "").lower()
    video = _youtube(host, parts.path, parts.query) or _vimeo(host, parts.path, parts.query)
    if video is None:
        raise InvalidVideoUrlError()
    return video


def canonical_video_url(raw: str) -> str:
    return parse_video_url(raw).canonical_url


def _youtube(host: str, path: str, query: str) -> ProductVideo | None:
    candidate: str | None = None
    if host == "youtu.be":
        candidate = path.removeprefix("/")
    elif host == "www.youtube-nocookie.com" and path.startswith("/embed/"):
        candidate = path.removeprefix("/embed/")
    elif host in _YOUTUBE_HOSTS:
        if path == "/watch":
            values = parse_qs(query).get("v", [])
            candidate = values[0] if len(values) == 1 else None
        else:
            prefix = next((p for p in _YOUTUBE_PATH_PREFIXES if path.startswith(p)), None)
            candidate = path.removeprefix(prefix) if prefix else None
    if candidate is None or not _YOUTUBE_ID.fullmatch(candidate.removesuffix("/")):
        return None
    return ProductVideo(VideoProvider.YOUTUBE, candidate.removesuffix("/"))


def _vimeo(host: str, path: str, query: str) -> ProductVideo | None:
    segments = [s for s in path.split("/") if s]
    if host == "player.vimeo.com" and segments[:1] == ["video"]:
        hashes = parse_qs(query).get("h", [])
        segments = segments[1:2] + (hashes[:1] if len(hashes) == 1 else [])
    elif host not in _VIMEO_HOSTS:
        return None
    if not 1 <= len(segments) <= 2 or not _VIMEO_ID.fullmatch(segments[0]):
        return None
    vimeo_hash = segments[1] if len(segments) == 2 else None
    if vimeo_hash is not None and not _VIMEO_HASH.fullmatch(vimeo_hash):
        return None
    return ProductVideo(VideoProvider.VIMEO, segments[0], vimeo_hash)
