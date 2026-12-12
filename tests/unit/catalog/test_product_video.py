"""Product video links: the YouTube/Vimeo allowlist, canonical form and embed URLs (ADR-059)."""

import re
import uuid
from dataclasses import replace

import pytest

from app.catalog.domain.enums import ProductType
from app.catalog.domain.exceptions import ProductValidationError
from app.catalog.domain.product import ProductAttributes, ProductDraft
from app.catalog.domain.product_video import (
    CANONICAL_PATTERN,
    InvalidVideoUrlError,
    VideoProvider,
    canonical_video_url,
    parse_video_url,
)

YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.mark.parametrize(
    "raw",
    [
        YT,
        "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s",
        "https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ?si=abc",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube.com/embed/dQw4w9WgXcQ",
        "https://www.youtube.com/live/dQw4w9WgXcQ",
        "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
        "  https://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ  ",
    ],
)
def test_youtube_forms_canonicalise(raw: str) -> None:
    video = parse_video_url(raw)
    assert video.provider is VideoProvider.YOUTUBE
    assert video.canonical_url == YT
    assert video.embed_url == "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"


@pytest.mark.parametrize(
    ("raw", "canonical", "embed"),
    [
        (
            "https://vimeo.com/76979871",
            "https://vimeo.com/76979871",
            "https://player.vimeo.com/video/76979871?dnt=1",
        ),
        (
            "https://www.vimeo.com/76979871/",
            "https://vimeo.com/76979871",
            "https://player.vimeo.com/video/76979871?dnt=1",
        ),
        (
            "https://vimeo.com/76979871/a1b2c3d4e5",
            "https://vimeo.com/76979871/a1b2c3d4e5",
            "https://player.vimeo.com/video/76979871?h=a1b2c3d4e5&dnt=1",
        ),
        (
            "https://player.vimeo.com/video/76979871?h=a1b2c3d4e5",
            "https://vimeo.com/76979871/a1b2c3d4e5",
            "https://player.vimeo.com/video/76979871?h=a1b2c3d4e5&dnt=1",
        ),
    ],
)
def test_vimeo_forms_canonicalise(raw: str, canonical: str, embed: str) -> None:
    video = parse_video_url(raw)
    assert video.provider is VideoProvider.VIMEO
    assert (video.canonical_url, video.embed_url) == (canonical, embed)


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "not a url",
        "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
        "https://evil.example/www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://user@www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=short",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=aaaaaaaaaaa",
        "https://www.youtube.com/watch",
        "https://www.youtube.com/channel/UC1234567890",
        "https://youtu.be/dQw4w9WgXcQ/extra",
        "https://youtu.be/<script>xx",
        "https://vimeo.com/channels/staffpicks",
        "https://vimeo.com/76979871/NOTHEX",
        "https://vimeo.com/1/2/3",
        "https://player.vimeo.com/76979871",
        "javascript:alert(1)",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ\nx",
        "https://vimeo.com/" + "1" * 600,
    ],
)
def test_anything_off_the_allowlist_is_refused(raw: str) -> None:
    with pytest.raises(InvalidVideoUrlError):
        parse_video_url(raw)


@pytest.mark.parametrize(
    "raw",
    ["https://youtu.be/dQw4w9WgXcQ", "https://player.vimeo.com/video/7?h=abcdef"],
)
def test_canonical_output_matches_the_database_pattern(raw: str) -> None:
    assert re.fullmatch(CANONICAL_PATTERN, canonical_video_url(raw))


BASE = ProductAttributes(category_id=uuid.uuid4(), name="Dragon", slug="dragon", price_cents=5)


def test_a_digital_product_may_carry_a_canonical_video() -> None:
    ProductDraft(ProductType.STL, replace(BASE, video_url=YT))


@pytest.mark.parametrize("stored", ["https://youtu.be/dQw4w9WgXcQ", "https://example.com/v"])
def test_the_domain_refuses_a_non_canonical_stored_link(stored: str) -> None:
    with pytest.raises(ProductValidationError) as info:
        ProductDraft(ProductType.STL, replace(BASE, video_url=stored))
    assert set(info.value.errors) == {"video_url"}
