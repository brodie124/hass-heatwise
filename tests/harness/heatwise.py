"""Builders for Heatwise Store data and helpers to set the integration up in tests."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
import uuid

from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockConfigEntry

from custom_components.heatwise.const import (
    DOMAIN,
    ENTRY_MINOR_VERSION,
    ENTRY_VERSION,
    STORE_KEY,
    STORE_MINOR_VERSION,
    STORE_VERSION,
)
from custom_components.heatwise.models import Days, Room, Schedule, StoreData
from custom_components.heatwise.store import build_seed_data

NOW_ISO = "2026-11-22T12:00:00Z"
TEST_VERSION = "1.0.0"
# The version the integration reports at runtime (``manifest.json``), so release bumps
# need no test changes.
MANIFEST_VERSION: str = json.loads(
    (
        Path(__file__).resolve().parents[2]
        / "custom_components"
        / "heatwise"
        / "manifest.json"
    ).read_text(encoding="utf-8")
)["version"]

# Integrations listed in manifest ``dependencies`` that are not installed in the test
# environment (the HA frontend package is not part of pytest-homeassistant). Marking
# them as already set up lets ``async_setup_component("heatwise")`` proceed; later
# waves that need the real ``http``/``websocket_api`` set those up themselves.
STUBBED_DEPENDENCIES = ("frontend", "http", "panel_custom", "webhook", "websocket_api")


def stub_heatwise_dependencies(hass: HomeAssistant) -> None:
    """Pretend heatwise's manifest dependencies are already set up."""
    hass.config.components.update(STUBBED_DEPENDENCIES)


def default_days(*, night: float = 17.0, day: float = 20.0) -> Days:
    """Return a valid, fully expanded week: night 00:00, day 06:30, night 22:30."""
    blocks = [
        {"start": "00:00", "target": night},
        {"start": "06:30", "target": day},
        {"start": "22:30", "target": night},
    ]
    return {
        d: copy.deepcopy(blocks)
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }  # type: ignore[misc]


def new_uuid() -> str:
    """Return a fresh lowercase v4 UUID string (the Store's identity format)."""
    return str(uuid.uuid4())


def make_schedule(
    room_id: str,
    *,
    kind: str = "room",
    days: Days | None = None,
    schedule_id: str | None = None,
    revision: int = 1,
) -> Schedule:
    """Return a valid Store schedule object."""
    sid = schedule_id or new_uuid()
    return {
        "id": sid,
        "room_id": room_id,
        "kind": kind,  # type: ignore[typeddict-item]
        "days": days or default_days(),
        "revision": revision,
        "updated_at": NOW_ISO,
        "updated_by_user_id": None,
        "deleted_at": None,
    }


def make_room(
    name: str,
    zone_entity_ids: list[str],
    *,
    profile: str = "generic",
    room_id: str | None = None,
    schedule_id: str | None = None,
    **overrides: Any,
) -> Room:
    """Return a valid Store room object (all 04 rooms-map fields), then apply ``overrides``."""
    rid = room_id or new_uuid()
    room: dict[str, Any] = {
        "id": rid,
        "name": name,
        "enabled": True,
        "sort_order": 0,
        "area_id": None,
        "zones": [{"entity_id": e, "profile": profile} for e in zone_entity_ids],
        "zone_write_mode": "all",
        "primary_zone": None,
        "sensors": {"temperature": None, "humidity": None, "window_contacts": []},
        "schedule_id": schedule_id or new_uuid(),
        "fallback_schedule_id": None,
        "override_policy": {"type": "until_next_block", "duration_min": None},
        "away_temp": None,
        "presence_enabled": True,
        "window_enabled": True,
        "preheat_enabled": False,
        "preheat_level": "comfort",
        "revision": 1,
        "created_at": NOW_ISO,
        "updated_at": NOW_ISO,
        "deleted_at": None,
    }
    room.update(overrides)
    return room  # type: ignore[return-value]


def add_room(
    data: StoreData,
    name: str,
    zone_entity_ids: list[str],
    *,
    profile: str = "generic",
    days: Days | None = None,
    **overrides: Any,
) -> Room:
    """Insert a valid room and its schedule into ``data`` and return the room.

    ``sort_order`` defaults to the number of existing rooms. ``overrides`` are room
    fields (for example ``enabled=False``, ``zone_write_mode="primary"``).
    """
    overrides.setdefault("sort_order", len(data["rooms"]))
    room = make_room(name, zone_entity_ids, profile=profile, **overrides)
    schedule = make_schedule(room["id"], days=days, schedule_id=room["schedule_id"])
    data["rooms"][room["id"]] = room
    data["schedules"][schedule["id"]] = schedule
    return room


def seed_data() -> StoreData:
    """Return fresh first-run Store data (``build_seed_data`` with a fixed version)."""
    return build_seed_data(TEST_VERSION)


def store_envelope(
    data: StoreData | dict[str, Any],
    *,
    version: int = STORE_VERSION,
    minor_version: int = STORE_MINOR_VERSION,
) -> dict[str, Any]:
    """Return the ``.storage/heatwise`` envelope as HA writes it."""
    return {
        "version": version,
        "minor_version": minor_version,
        "key": STORE_KEY,
        "data": data,
    }


def make_entry(**kwargs: Any) -> MockConfigEntry:
    """Return an (unregistered) Heatwise ``MockConfigEntry`` at the current versions."""
    kwargs.setdefault("domain", DOMAIN)
    kwargs.setdefault("title", "Heatwise")
    kwargs.setdefault("data", {})
    kwargs.setdefault("version", ENTRY_VERSION)
    kwargs.setdefault("minor_version", ENTRY_MINOR_VERSION)
    return MockConfigEntry(**kwargs)


async def async_setup_heatwise(
    hass: HomeAssistant,
    *,
    hass_storage: dict[str, Any] | None = None,
    data: StoreData | dict[str, Any] | None = None,
    entry: MockConfigEntry | None = None,
) -> MockConfigEntry:
    """Set up the Heatwise config entry and return it.

    ``data`` (with ``hass_storage``, the HA fixture) is preloaded as the stored
    Store before setup; without it the first-run seeding path runs.
    """
    stub_heatwise_dependencies(hass)
    if data is not None:
        assert hass_storage is not None, "pass hass_storage to preload data"
        hass_storage[STORE_KEY] = store_envelope(data)
    entry = entry or make_entry()
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry
