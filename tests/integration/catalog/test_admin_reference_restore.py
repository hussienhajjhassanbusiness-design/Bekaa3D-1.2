"""NEW-01 / ADR-054: `POST /api/v1/admin/{categories,materials,colours}/{id}/restore`
brings an archived value back disabled, audited, never over a live slug or name."""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from tests.integration.catalog.test_admin_reference_data import (
    CATEGORIES,
    PUBLIC_PATHS,
    RESOURCES,
    _admin_session,
    _audit_rows,
    _create,
    _slug,
    _unique_name,
)
from tests.integration.identity.test_mfa_enrollment import csrf_headers

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]


def _archive(client: TestClient, path: str, value_id: str) -> None:
    response = client.delete(f"{path}/{value_id}", headers=csrf_headers(client))
    assert response.status_code == 204, response.text


def _restore(client: TestClient, path: str, value_id: str, body: Any = None) -> Any:
    return client.post(f"{path}/{value_id}/restore", json=body, headers=csrf_headers(client))


@pytest.mark.parametrize(("path", "prefix", "entity_type"), RESOURCES)
async def test_restore_brings_an_archived_value_back_disabled_and_audited(
    db_session: AsyncSession, path: str, prefix: str, entity_type: str
) -> None:
    with TestClient(app) as client:
        admin_id = await _admin_session(client, db_session)
        created = _create(client, path)
        _archive(client, path, created["id"])
        restored = _restore(client, path, created["id"])
        public = {i["id"] for i in client.get(PUBLIC_PATHS[path]).json()["items"]}
        enabled = client.patch(
            f"{path}/{created['id']}", json={"is_active": True}, headers=csrf_headers(client)
        )

    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert (body["deleted_at"], body["is_active"], body["name"]) == (None, False, created["name"])
    assert created["id"] not in public
    assert enabled.status_code == 200 and enabled.json()["is_active"] is True

    rows = await _audit_rows(db_session, created["id"])
    assert [r.action for r in rows] == [
        f"{prefix}.created",
        f"{prefix}.archived",
        f"{prefix}.restored",
        f"{prefix}.updated",
    ]
    restore = rows[2]
    assert (restore.entity_type, restore.actor_user_id) == (entity_type, admin_id)
    assert restore.before_data is not None and restore.before_data["deleted_at"] is not None
    assert restore.after_data is not None
    assert (restore.after_data["deleted_at"], restore.after_data["is_active"]) == (None, False)


@pytest.mark.parametrize(("path", "prefix", "entity_type"), RESOURCES)
async def test_restoring_a_value_that_is_not_archived_is_refused(
    db_session: AsyncSession, path: str, prefix: str, entity_type: str
) -> None:
    with TestClient(app) as client:
        await _admin_session(client, db_session)
        created = _create(client, path)
        refused = _restore(client, path, created["id"])
        after = client.get(f"{path}/{created['id']}").json()

    assert refused.status_code == 409, refused.text
    assert refused.json()["code"] == "INVALID_STATE_TRANSITION"
    assert after == created
    assert [r.action for r in await _audit_rows(db_session, created["id"])] == [f"{prefix}.created"]


async def test_a_category_whose_slug_was_reused_restores_under_a_new_slug(
    db_session: AsyncSession,
) -> None:
    slug, new_slug = _slug(), _slug()
    with TestClient(app) as client:
        await _admin_session(client, db_session)
        old = _create(client, CATEGORIES, slug=slug)
        _archive(client, CATEGORIES, old["id"])
        _create(client, CATEGORIES, slug=slug)
        taken = _restore(client, CATEGORIES, old["id"])
        still = client.get(f"{CATEGORIES}/{old['id']}").json()
        renamed = _restore(client, CATEGORIES, old["id"], {"slug": f"  {new_slug.upper()} "})

    assert taken.status_code == 409 and taken.json()["code"] == "SLUG_CONFLICT", taken.text
    assert still["deleted_at"] is not None
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["slug"], renamed.json()["deleted_at"]) == (new_slug, None)


@pytest.mark.parametrize(("path", "prefix", "entity_type"), RESOURCES[1:])
async def test_a_value_whose_name_was_reused_restores_under_a_new_name(
    db_session: AsyncSession, path: str, prefix: str, entity_type: str
) -> None:
    name, new_name = _unique_name(), _unique_name("again")
    with TestClient(app) as client:
        await _admin_session(client, db_session)
        old = _create(client, path, name=name)
        _archive(client, path, old["id"])
        _create(client, path, name=name.upper())
        taken = _restore(client, path, old["id"])
        renamed = _restore(client, path, old["id"], {"name": new_name})

    assert taken.status_code == 409 and taken.json()["code"] == "SLUG_CONFLICT", taken.text
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["name"], renamed.json()["deleted_at"]) == (new_name, None)


@pytest.mark.parametrize(("path", "prefix", "entity_type"), RESOURCES)
async def test_restore_validates_its_request(
    db_session: AsyncSession, path: str, prefix: str, entity_type: str
) -> None:
    with TestClient(app) as client:
        await _admin_session(client, db_session)
        created = _create(client, path)
        _archive(client, path, created["id"])
        unknown = _restore(client, path, str(uuid.uuid4()))
        extra = _restore(client, path, created["id"], {"is_active": True})
        no_csrf = client.post(f"{path}/{created['id']}/restore")

    assert unknown.status_code == 404
    assert extra.status_code == 422
    assert no_csrf.status_code == 403
    assert [r.action for r in await _audit_rows(db_session, created["id"])] == [
        f"{prefix}.created",
        f"{prefix}.archived",
    ]


async def test_a_bad_restore_slug_is_a_validation_error(db_session: AsyncSession) -> None:
    with TestClient(app) as client:
        await _admin_session(client, db_session)
        created = _create(client, CATEGORIES)
        _archive(client, CATEGORIES, created["id"])
        bad = _restore(client, CATEGORIES, created["id"], {"slug": "Not a slug!"})
    assert bad.status_code == 422, bad.text
