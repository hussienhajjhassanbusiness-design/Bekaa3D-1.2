"""The compose stack serves public media on the frontend's dev media port (ADR-053):
the API does not serve `/media/*`, so without it every uploaded image breaks locally."""

from pathlib import Path
from typing import Any

import yaml  # type: ignore[import-untyped]  # PyYAML ships no stubs; no new dependency for one test

from app.core.config import Settings

COMPOSE = Path(__file__).resolve().parents[2] / "docker-compose.yml"
MEDIA_PORT = 8001  # the frontend's documented MEDIA_PROXY_TARGET (http://localhost:8001)


def _services() -> dict[str, Any]:
    services: dict[str, Any] = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]
    return services


def _mount_for(service: dict[str, Any], container_path: str) -> str:
    [mount] = [v for v in service["volumes"] if v.split(":")[1] == container_path]
    return str(mount)


def test_the_stack_serves_public_media_on_the_frontend_media_port() -> None:
    media = _services()["media"]
    assert media["ports"] == [f"127.0.0.1:{MEDIA_PORT}:{MEDIA_PORT}"]
    command = media["command"]
    assert command[:3] == ["python", "-m", "http.server"]
    assert str(MEDIA_PORT) in command
    assert command[command.index("--directory") + 1] == "/data/media_public"
    assert media["restart"] == "unless-stopped"


def test_it_serves_the_same_directory_the_api_writes_uploads_to_read_only() -> None:
    services = _services()
    api_dir = Settings.model_fields["media_public_dir"].default
    assert api_dir == "/data/media_public"
    api_mount = _mount_for(services["api"], api_dir)
    media_mount = _mount_for(services["media"], api_dir)
    assert media_mount == f"{api_mount}:ro"


def test_it_builds_the_api_image_under_any_project_name() -> None:
    """A hard-coded `<project>-api` image only exists when the checkout folder has that name."""
    services = _services()
    media = services["media"]
    assert media["build"] == services["api"]["build"] == "."
    assert "image" not in media and "pull_policy" not in media
    assert media["healthcheck"] == {"disable": True}
    assert "env_file" not in media and "environment" not in media
