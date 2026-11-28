"""``heatwise/export`` and ``heatwise/import`` through HA's WebSocket API.

Requirements: FR-801/FR-802 (commands, params, results), FR-803 (reconciliation, summary,
never a direct device write), FR-804 (``import_unsupported_version``), NFR-011 (admin
tier: ``require_admin``), NFR-004 (immediate save). Errors per 04 § Conventions:
``unauthorized``, ``invalid_format``, ``not_loaded``, ``import_invalid`` (``data.violations``),
``import_unsupported_version``.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from homeassistant.setup import async_setup_component
import pytest

from custom_components.heatwise.websocket_backup import async_register_commands
from tests.harness import SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
async def env(hass, hass_storage, sim: SimHeating, freezer) -> RunningEnv:
    """A running integration with real ``http`` / ``websocket_api`` and our commands."""
    # The harness stubs both as "already set up"; here they must really run.
    hass.config.components.difference_update({"http", "websocket_api"})
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "websocket_api", {})
    env = await async_setup_running(
        hass, hass_storage, sim, freezer, rooms=(("Living room", 2), ("Bedroom", 1))
    )
    env.data["settings"]["writes"]["spacing_ms"] = 100
    async_register_commands(hass)
    return env


async def _call(client: Any, command: str, **params: Any) -> dict[str, Any]:
    await client.send_json_auto_id({"type": f"heatwise/{command}", **params})
    return await client.receive_json()


async def test_export_command(env: RunningEnv, hass_ws_client) -> None:
    """FR-801: ``heatwise/export`` returns the document of 10 § JSON export format."""
    client = await hass_ws_client(env.hass)
    reply = await _call(client, "export")
    assert reply["success"] is True
    doc = reply["result"]
    assert doc["format"] == "heatwise-export" and doc["format_version"] == 1
    assert {r["name"] for r in doc["rooms"].values()} == {"Living room", "Bedroom"}
    assert "devices" not in doc and "mirror" not in doc and "meta" not in doc


async def test_export_include_archived_param(env: RunningEnv, hass_ws_client) -> None:
    """FR-801: ``include_archived`` adds archived rooms (default: not)."""
    bedroom = env.room_id("Bedroom")
    await env.service.delete_room(bedroom, env.ctx())
    client = await hass_ws_client(env.hass)
    plain = await _call(client, "export")
    assert bedroom not in plain["result"]["rooms"]
    full = await _call(client, "export", include_archived=True)
    assert full["result"]["rooms"][bedroom]["deleted_at"] is not None
    bad = await _call(client, "export", include_archived="yes")
    assert bad["success"] is False and bad["error"]["code"] == "invalid_format"


async def test_import_dry_run_then_real_run(env: RunningEnv, hass_ws_client) -> None:
    """FR-802/FR-803: dry run -> ``{summary, remap_required, warnings}`` (default),
    real run -> ``{summary}``, saved at once and a snapshot pushed to subscribers."""
    client = await hass_ws_client(env.hass)
    document = (await _call(client, "export"))["result"]
    bedroom = env.room_id("Bedroom")
    del document["rooms"][bedroom]
    del document["schedules"][env.data["rooms"][bedroom]["schedule_id"]]
    before = copy.deepcopy(env.data)

    # ``dry_run`` defaults to true (04): nothing changes.
    dry = await _call(client, "import", document=document, mode="replace")
    assert dry["success"] is True
    assert set(dry["result"]) == {"summary", "remap_required", "warnings"}
    assert dry["result"]["remap_required"] == []
    assert dry["result"]["summary"]["rooms_archived"] == 1
    assert env.data == before

    events: list[str] = []
    sub = env.coordinator.hub.subscribe(lambda t, _p: events.append(t), env.admin)
    sub.send_snapshot()
    events.clear()
    real = await _call(
        client, "import", document=document, mode="replace", dry_run=False
    )
    assert real["success"] is True
    assert set(real["result"]) == {"summary"}
    assert real["result"]["summary"]["rooms_archived"] == 1
    assert env.data["rooms"][bedroom]["deleted_at"] is not None
    saved = env.hass_storage["heatwise"]["data"]  # NFR-004: immediate, not delayed
    assert saved["rooms"][bedroom]["deleted_at"] is not None
    assert "snapshot" in events


async def test_import_remap_through_the_command(
    env: RunningEnv, hass_ws_client, sim: SimHeating
) -> None:
    """IM-5: ``remap_required`` lists the missing entities; ``entity_map`` resolves them."""
    zone = await sim.async_add_zone("Fresh TRV")
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    client = await hass_ws_client(env.hass)
    # "Living room" exists already (a merge would clash on the name): import it as a copy.
    dry = await _call(client, "import", document=document, mode="copy")
    assert dry["success"] is True
    zones = [r for r in dry["result"]["remap_required"] if r["role"] == "zone"]
    assert len(zones) == 2 and zone.entity_id in zones[0]["candidates"]
    mapping = {
        z["entity_id"]: (zone.entity_id if i == 0 else None)
        for i, z in enumerate(zones)
    }
    mapping["sensor.living_room_temperature"] = None
    mapping["binary_sensor.living_room_window"] = None
    real = await _call(
        client,
        "import",
        document=document,
        mode="copy",
        entity_map=mapping,
        dry_run=False,
    )
    assert real["success"] is True, real
    assert real["result"]["summary"]["rooms_added"] == 1
    assert real["result"]["summary"]["entities_remapped"] == 1
    assert real["result"]["summary"]["entities_skipped"] == 3
    names = {r["name"] for r in env.coordinator.rooms.active_rooms()}
    assert "Living room (copy)" in names


async def test_import_invalid_has_violations_and_changes_nothing(
    env: RunningEnv, hass_ws_client
) -> None:
    """IM-4: ``import_invalid`` carries ``data.violations``; nothing is changed."""
    client = await hass_ws_client(env.hass)
    document = (await _call(client, "export"))["result"]
    living = env.room_id("Living room")
    document["rooms"][living]["name"] = ""
    document["settings"]["general"]["temp_min"] = 40.0
    before = copy.deepcopy(env.data)
    for dry_run in (True, False):
        reply = await _call(
            client, "import", document=document, mode="replace", dry_run=dry_run
        )
        assert reply["success"] is False
        assert reply["error"]["code"] == "import_invalid"
        violations = reply["error"]["data"]["violations"]
        assert {"path": f"rooms.{living}.name", "rule": "name_length"} in violations
        assert {"path": "settings.general.temp_min", "rule": "range"} in violations
    assert env.data == before


@pytest.mark.parametrize(
    ("mutate", "rule"),
    [
        (lambda d: d.update(format="not-heatwise"), "format"),
        (lambda d: d.update(format_version=0), "format_version"),
        (lambda d: d.update(blob="x" * (1024 * 1024 + 1)), "too_large"),
    ],
)
async def test_import_rejects_wrong_format_version_and_size(
    env: RunningEnv, hass_ws_client, mutate: Any, rule: str
) -> None:
    """IM-2: a wrong ``format``, a malformed version or an oversize file -> ``import_invalid``."""
    client = await hass_ws_client(env.hass)
    document = (await _call(client, "export"))["result"]
    mutate(document)
    reply = await _call(client, "import", document=document, mode="replace")
    assert reply["success"] is False
    assert reply["error"]["code"] == "import_invalid"
    assert rule in {v["rule"] for v in reply["error"]["data"]["violations"]}


async def test_import_newer_format_version_is_unsupported(
    env: RunningEnv, hass_ws_client
) -> None:
    """IM-3/FR-804: a newer ``format_version`` -> ``import_unsupported_version``."""
    client = await hass_ws_client(env.hass)
    document = (await _call(client, "export"))["result"]
    document["format_version"] = 2
    before = copy.deepcopy(env.data)
    reply = await _call(client, "import", document=document, mode="replace")
    assert reply["success"] is False
    assert reply["error"]["code"] == "import_unsupported_version"
    assert "update the integration" in reply["error"]["message"]
    assert reply["error"]["data"] == {
        "format_version": 2,
        "supported_format_version": 1,
    }
    assert env.data == before


async def test_import_parameter_schema(env: RunningEnv, hass_ws_client) -> None:
    """Malformed parameters are ``invalid_format`` (Probatio schema, 04 Registration)."""
    client = await hass_ws_client(env.hass)
    document = (await _call(client, "export"))["result"]
    for params in (
        {"mode": "replace"},  # no document
        {"document": document},  # no mode
        {"document": document, "mode": "overwrite"},
        {"document": "text", "mode": "replace"},
        {"document": document, "mode": "replace", "dry_run": "no"},
        {"document": document, "mode": "replace", "entity_map": {"a": 5}},
    ):
        reply = await _call(client, "import", **params)
        assert reply["success"] is False, params
        assert reply["error"]["code"] == "invalid_format", params


async def test_non_admin_users_are_rejected(
    env: RunningEnv, hass_ws_client, hass_read_only_access_token: str
) -> None:
    """IM-1/NFR-011: both commands are admin only (``unauthorized``)."""
    client = await hass_ws_client(env.hass, hass_read_only_access_token)
    before = copy.deepcopy(env.data)
    export = await _call(client, "export")
    assert export["success"] is False and export["error"]["code"] == "unauthorized"
    imported = await _call(
        client,
        "import",
        document={"format": "heatwise-export", "format_version": 1},
        mode="replace",
        dry_run=False,
    )
    assert imported["success"] is False
    assert imported["error"]["code"] == "unauthorized"
    assert env.data == before


async def test_not_loaded(env: RunningEnv, hass_ws_client) -> None:
    """04 Registration: with no loaded entry both commands answer ``not_loaded``."""
    client = await hass_ws_client(env.hass)
    assert await env.unload()
    export = await _call(client, "export")
    assert export["success"] is False and export["error"]["code"] == "not_loaded"
    imported = await _call(
        client,
        "import",
        document={"format": "heatwise-export", "format_version": 1},
        mode="merge",
    )
    assert imported["success"] is False and imported["error"]["code"] == "not_loaded"
