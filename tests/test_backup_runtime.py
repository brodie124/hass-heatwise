"""JSON export and import against a running integration (sim harness).

Requirements: FR-801 (export of a running instance), FR-802 (round trip, modes, dry run,
re-mapping), FR-803 (no device writes, reconciliation with trigger ``import``, summary),
NFR-004 (immediate save). IM-1..IM-10 are those of docs/10-resilience-and-backup.md.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest

from custom_components.heatwise.backup import (
    ImportInvalidError,
    async_export,
    async_import,
    build_export,
)
from custom_components.heatwise.const import (
    DOMAIN,
    SIGNAL_ROOM_ADDED,
    SIGNAL_ROOM_REMOVED,
    WriteReason,
    signal_room_updated,
)
from custom_components.heatwise.engine.types import ReconcileTrigger
from tests.harness import SimHeating, add_room, make_schedule, new_uuid
from tests.harness.coordinator import RunningEnv, async_setup_running, week_of

FIXTURES = Path(__file__).parent / "fixtures"


async def _env(
    hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, **kwargs: Any
) -> RunningEnv:
    """A running integration with Living room (2 zones) and Bedroom (1 zone)."""
    kwargs.setdefault("rooms", (("Living room", 2), ("Bedroom", 1)))
    env = await async_setup_running(hass, hass_storage, sim, freezer, **kwargs)
    # The harness sets 0 to speed writes up; the Store validates >= 100 (04 settings).
    env.data["settings"]["writes"]["spacing_ms"] = 100
    return env


async def _import(
    env: RunningEnv,
    document: Any,
    mode: str = "replace",
    *,
    entity_map: Any = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    result = await async_import(
        env.hass,
        env.runtime,
        document=document,
        mode=mode,
        entity_map=entity_map,
        dry_run=dry_run,
        context=env.ctx(),
    )
    await env.hass.async_block_till_done()
    return result


def _comparable(document: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in document.items() if k != "exported_at"}


def _example() -> dict[str, Any]:
    return json.loads((FIXTURES / "export_v1_example.json").read_text())


# --- Export of a running instance (FR-801) ------------------------------------------------


async def test_export_of_a_running_instance(hass, hass_storage, sim, freezer):
    """FR-801: envelope, version, clock, and the Store's own rooms and schedules."""
    env = await _env(hass, hass_storage, sim, freezer)
    living = env.data["rooms"][env.room_id("Living room")]
    fallback = make_schedule(
        living["id"], kind="fallback", days=week_of(("00:00", 10.0), ("06:30", 20.0))
    )
    env.data["schedules"][fallback["id"]] = fallback
    living["fallback_schedule_id"] = fallback["id"]
    doc = async_export(env.runtime)
    assert doc["format"] == "heatwise-export" and doc["format_version"] == 1
    assert doc["exported_by_integration_version"] == env.runtime.integration_version
    assert doc["exported_at"].startswith("2026-11-23T09:") and doc[
        "exported_at"
    ].endswith("Z")
    assert {r["name"] for r in doc["rooms"].values()} == {"Living room", "Bedroom"}
    assert doc["rooms"][living["id"]]["zones"] == living["zones"]
    assert doc["schedules"][fallback["id"]]["kind"] == "fallback"
    assert set(doc) == {
        "format",
        "format_version",
        "exported_at",
        "exported_by_integration_version",
        "settings",
        "rooms",
        "schedules",
    }
    json.dumps(doc)


async def test_export_include_archived(hass, hass_storage, sim, freezer):
    """FR-801/10: archived rooms and their schedules only with ``include_archived``."""
    env = await _env(hass, hass_storage, sim, freezer)
    bedroom = env.room_id("Bedroom")
    await env.service.delete_room(bedroom, env.ctx())
    plain = async_export(env.runtime)
    assert bedroom not in plain["rooms"]
    full = async_export(env.runtime, include_archived=True)
    assert full["rooms"][bedroom]["deleted_at"] is not None
    assert env.data["rooms"][bedroom]["schedule_id"] in full["schedules"]


# --- Round trip (FR-802) ------------------------------------------------------------------


async def test_round_trip_replace_on_a_fresh_setup(hass, hass_storage, sim, freezer):
    """FR-802: export, wipe rooms/schedules/settings, import (replace) -> same export."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.data["settings"]["general"].update(temp_max=24.0, boost_temp=24.0)
    living = env.room_id("Living room")
    await env.coordinator.rooms.async_update_room(
        living, {"name": "Lounge", "presence_enabled": False}, context=env.ctx()
    )
    env.service.set_schedule(
        living,
        week_of(("00:00", 17.0), ("07:00", 21.0), ("22:00", 16.0)),
        context=env.ctx(),
    )
    doc = async_export(env.runtime)

    def wipe(data: dict[str, Any]) -> None:
        data["rooms"] = {}
        data["schedules"] = {}
        data["overrides"] = {}
        data["zone_state"] = {}
        data["settings"]["general"].update(temp_max=25.0, boost_temp=25.0)

    await env.restart(wipe)
    assert (
        env.data["rooms"] == {} and env.data["settings"]["general"]["temp_max"] == 25.0
    )
    result = await _import(env, doc)
    assert result["summary"]["rooms_added"] == 2
    assert result["summary"]["schedules_added"] == 2
    assert result["summary"]["settings_updated"] is True
    assert _comparable(async_export(env.runtime)) == _comparable(doc)
    assert {r["name"] for r in env.coordinator.rooms.active_rooms()} == {
        "Lounge",
        "Bedroom",
    }
    # The identity survived (ADR-005): entity unique ids and history stay valid.
    assert living in env.data["rooms"]


# --- Dry run, re-mapping (FR-802, IM-5) -----------------------------------------------------


async def test_dry_run_changes_nothing_and_reports_remap(
    hass, hass_storage, sim, freezer
):
    """FR-802: a dry run reports ``{summary, remap_required, warnings}`` and changes nothing."""
    env = await _env(hass, hass_storage, sim, freezer)
    area = await sim.async_create_area("Living room")
    in_area = await sim.async_add_zone("Area TRV", area_id=area)
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "sensor", "test", "t1", suggested_object_id="spare_temp"
    )
    registry.async_get_or_create(
        "binary_sensor", "test", "w1", suggested_object_id="spare_window"
    )
    doc = _example()
    doc["rooms"]["3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"]["area_id"] = area
    data_before = copy.deepcopy(env.data)
    storage_before = copy.deepcopy(hass_storage)
    seen: list[str] = []
    for name in (SIGNAL_ROOM_ADDED, SIGNAL_ROOM_REMOVED):
        async_dispatcher_connect(
            hass, name, callback(lambda *a, _n=name: seen.append(_n))
        )
    events: list[str] = []
    sub = env.coordinator.hub.subscribe(lambda t, p: events.append(t), env.admin)
    sub.send_snapshot()
    events.clear()
    sim.clear_calls()

    result = await _import(env, doc, dry_run=True)

    assert set(result) == {"summary", "remap_required", "warnings"}
    by_entity = {r["entity_id"]: r for r in result["remap_required"]}
    assert len(by_entity) == 4
    zone = by_entity["climate.tado_smart_radiator_thermostat_va1234567890"]
    assert zone["role"] == "zone"
    assert zone["candidates"][0] == in_area.entity_id  # same area first
    assert by_entity["sensor.living_room_temperature"]["candidates"] == [
        "sensor.spare_temp"
    ]
    assert by_entity["binary_sensor.living_room_window"]["candidates"] == [
        "binary_sensor.spare_window"
    ]
    assert result["summary"]["rooms_added"] == 1
    assert result["summary"]["rooms_archived"] == 2
    assert result["warnings"]
    # Nothing changed anywhere (IM-4): Store, saved file, signals, events, devices.
    assert env.data == data_before
    assert hass_storage == storage_before
    assert seen == [] and events == []
    assert sim.calls == []


async def test_remap_applied_on_a_real_run(hass, hass_storage, sim, freezer):
    """IM-5: the mapping replaces entities, ``null`` skips them, the summary counts them."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=())
    zone_a = await sim.async_add_zone("New A")
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "sensor", "test", "t1", suggested_object_id="spare_temp"
    )
    result = await _import(
        env,
        _example(),
        entity_map={
            "climate.tado_smart_radiator_thermostat_va1234567890": zone_a.entity_id,
            "climate.tado_smart_radiator_thermostat_va0987654321": None,
            "sensor.living_room_temperature": "sensor.spare_temp",
            "binary_sensor.living_room_window": None,
        },
    )
    assert result == {
        "summary": {
            "rooms_added": 1,
            "rooms_updated": 0,
            "rooms_disabled": 0,
            "rooms_unchanged": 0,
            "rooms_archived": 0,
            "schedules_added": 2,
            "schedules_updated": 0,
            "settings_updated": True,  # replace: the harness' test settings -> defaults
            "entities_remapped": 2,
            "entities_skipped": 2,
            "fields_ignored": 1,  # settings.general.away_temp_default (not a Store key)
        }
    }
    room = env.data["rooms"]["3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"]
    assert room["zones"] == [{"entity_id": zone_a.entity_id, "profile": "tado_homekit"}]
    assert room["sensors"] == {
        "temperature": "sensor.spare_temp",
        "humidity": None,
        "window_contacts": [],
    }
    assert room["area_id"] is None  # "living_room" does not exist here
    assert room["enabled"] is True
    assert env.writer.zone_ids_for_room(room["id"]) == [zone_a.entity_id]


async def test_room_without_zones_is_imported_disabled(
    hass, hass_storage, sim, freezer
):
    """IM-5: every zone skipped -> the room is imported ``enabled: false``."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=())
    result = await _import(
        env,
        _example(),
        entity_map={
            "climate.tado_smart_radiator_thermostat_va1234567890": None,
            "climate.tado_smart_radiator_thermostat_va0987654321": None,
        },
    )
    room_id = "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"
    assert result["summary"]["rooms_disabled"] == 1
    room = env.coordinator.rooms.get_active(room_id)
    assert room["enabled"] is False and room["zones"] == []
    assert room_id not in env.coordinator._enabled_room_ids()


async def test_unresolved_entities_are_kept_and_repaired(
    hass, hass_storage, sim, freezer
):
    """A real run without a mapping keeps the references (Repairs ``zone_missing_*``)."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=())
    await _import(env, _example())
    room = env.data["rooms"]["3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"]
    assert [z["entity_id"] for z in room["zones"]] == [
        "climate.tado_smart_radiator_thermostat_va1234567890",
        "climate.tado_smart_radiator_thermostat_va0987654321",
    ]
    issues = ir.async_get(hass).issues
    assert any(domain == DOMAIN and "zone_missing" in iid for domain, iid in issues)


# --- Modes on a running instance (IM-6) -----------------------------------------------------


async def test_merge_updates_adds_and_leaves_the_rest(hass, hass_storage, sim, freezer):
    """IM-6 merge: update by id, add new rooms, other rooms are untouched."""
    env = await _env(hass, hass_storage, sim, freezer)
    living, bedroom = env.room_id("Living room"), env.room_id("Bedroom")
    bedroom_before = copy.deepcopy(env.data["rooms"][bedroom])
    study_zone = await sim.async_add_zone("Study TRV")
    doc = async_export(env.runtime)
    del doc["rooms"][bedroom]
    del doc["schedules"][env.data["rooms"][bedroom]["schedule_id"]]
    doc["rooms"][living]["name"] = "Lounge"
    study, study_schedule = new_uuid(), new_uuid()
    doc["rooms"][study] = {
        **copy.deepcopy(doc["rooms"][living]),
        "id": study,
        "name": "Study",
        "zones": [{"entity_id": study_zone.entity_id, "profile": "generic"}],
        "schedule_id": study_schedule,
        "fallback_schedule_id": None,
        "sort_order": 0,
    }
    doc["schedules"][study_schedule] = {
        "id": study_schedule,
        "room_id": study,
        "kind": "room",
        "days": week_of(("00:00", 18.0)),
        "deleted_at": None,
    }
    result = await _import(env, doc, "merge")
    assert result["summary"]["rooms_added"] == 1
    assert result["summary"]["rooms_updated"] == 1
    assert result["summary"]["rooms_unchanged"] == 1
    assert env.data["rooms"][living]["name"] == "Lounge"
    assert env.data["rooms"][living]["revision"] == 2
    assert env.data["rooms"][bedroom] == bedroom_before
    assert env.data["schedules"][study_schedule]["updated_by_user_id"] == env.admin.id
    assert env.writer.zone_ids_for_room(study) == [study_zone.entity_id]
    assert {r["name"] for r in env.coordinator.rooms.active_rooms()} == {
        "Lounge",
        "Bedroom",
        "Study",
    }


async def test_copy_creates_new_rooms_next_to_the_old_ones(
    hass, hass_storage, sim, freezer
):
    """IM-6 copy: new UUIDs everywhere, references consistent, originals untouched."""
    env = await _env(hass, hass_storage, sim, freezer)
    before = copy.deepcopy(env.data["rooms"]), copy.deepcopy(env.data["schedules"])
    new_zones = await sim.async_add_zones(3, prefix="Copy TRV")
    old_zones = [z.entity_id for zs in env.zones.values() for z in zs]
    doc = async_export(env.runtime)
    mapping = dict(zip(old_zones, (z.entity_id for z in new_zones), strict=True))
    result = await _import(env, doc, "copy", entity_map=mapping)
    assert result["summary"]["rooms_added"] == 2
    assert result["summary"]["schedules_added"] == 2
    for rid, room in before[0].items():
        assert env.data["rooms"][rid] == room
    for sid, schedule in before[1].items():
        assert env.data["schedules"][sid] == schedule
    copies = [r for rid, r in env.data["rooms"].items() if rid not in before[0]]
    assert sorted(c["name"] for c in copies) == ["Bedroom (copy)", "Living room (copy)"]
    for room in copies:
        schedule = env.data["schedules"][room["schedule_id"]]
        assert schedule["room_id"] == room["id"]
        assert room["enabled"] and room["zones"]
        assert env.writer.zone_ids_for_room(room["id"])
    assert len(env.coordinator.rooms.active_rooms()) == 4


# --- Validation: nothing changes on failure (IM-4) --------------------------------------------


async def test_invalid_document_changes_nothing(hass, hass_storage, sim, freezer):
    """IM-4/FR-802: every violation is reported and neither Store nor file nor runtime moves."""
    env = await _env(hass, hass_storage, sim, freezer)
    doc = async_export(env.runtime)
    living = env.room_id("Living room")
    doc["settings"]["general"]["temp_min"] = 40.0
    doc["rooms"][living]["name"] = ""
    schedule = doc["schedules"][env.data["rooms"][living]["schedule_id"]]
    schedule["days"]["mon"][1]["start"] = "00:00"
    data_before = copy.deepcopy(env.data)
    storage_before = copy.deepcopy(hass_storage)
    for dry_run in (True, False):
        with pytest.raises(ImportInvalidError) as err:
            await _import(env, doc, dry_run=dry_run)
        rules = {(v["path"], v["rule"]) for v in err.value.violations}
        assert ("settings.general.temp_min", "range") in rules
        assert (f"rooms.{living}.name", "name_length") in rules
        assert any(r == "SCH-3" for _, r in rules)
    assert env.data == data_before
    assert hass_storage == storage_before


# --- After the import: IM-8, IM-10, FR-803 ----------------------------------------------------


async def test_import_reconciles_saves_and_notifies(hass, hass_storage, sim, freezer):
    """FR-803/IM-8/IM-10: save at once, reconcile with trigger ``import``, never write a
    device, notify entities and subscribers."""
    env = await _env(hass, hass_storage, sim, freezer)
    living, bedroom = env.room_id("Living room"), env.room_id("Bedroom")
    study_zone = await sim.async_add_zone("Study TRV", initial_target=18.0)
    doc = async_export(env.runtime)
    # Living room: a schedule that differs from what its zones hold (20 °C).
    doc["schedules"][env.data["rooms"][living]["schedule_id"]]["days"] = week_of(
        ("00:00", 22.0)
    )
    study, study_schedule = new_uuid(), new_uuid()
    doc["rooms"][study] = {
        **copy.deepcopy(doc["rooms"][bedroom]),
        "id": study,
        "name": "Study",
        "zones": [{"entity_id": study_zone.entity_id, "profile": "generic"}],
        "schedule_id": study_schedule,
        "sort_order": 5,
    }
    doc["schedules"][study_schedule] = {
        "id": study_schedule,
        "room_id": study,
        "kind": "room",
        "days": week_of(("00:00", 19.0)),  # the zone holds 18.0: a real mismatch
        "deleted_at": None,
    }
    revision = env.data["meta"]["config_revision"]
    seen: list[tuple[str, tuple[Any, ...]]] = []
    for name in (SIGNAL_ROOM_ADDED, SIGNAL_ROOM_REMOVED, signal_room_updated(living)):
        async_dispatcher_connect(
            hass, name, callback(lambda *a, _n=name: seen.append((_n, a)))
        )
    events: list[tuple[str, Any]] = []
    sub = env.coordinator.hub.subscribe(lambda t, p: events.append((t, p)), env.admin)
    sub.send_snapshot()
    events.clear()
    sim.clear_calls()
    reconciler = env.reconciler
    with patch.object(
        reconciler, "reconcile_room", wraps=reconciler.reconcile_room
    ) as reconcile:
        await _import(env, doc, "merge")

    # NFR-004: saved immediately (no time passed, a delayed save would not be here yet).
    saved = hass_storage["heatwise"]["data"]
    assert study in saved["rooms"] and study_schedule in saved["schedules"]
    assert saved["meta"]["config_revision"] == revision + 1
    # IM-8: reconciliation with trigger ``import`` for the changed and the new room only.
    imported = {
        call.args[0]
        for call in reconcile.call_args_list
        if call.args[1] == ReconcileTrigger.IMPORT
    }
    assert imported == {living, study}
    await env.settle()
    assert reconciler.is_reconciled(study) and reconciler.is_reconciled(living)
    # A zone that differs from the schedule is not overwritten: a ``reconciled`` override
    # with sub-source ``import`` keeps its value (09 Reconciliation).
    override = env.data["overrides"][study]
    assert override["source"] == "reconciled" and override["sub_source"] == "import"
    assert override["target"] == 18.0
    assert study_zone.calls == []
    # Living room's zones still hold their last command: that is the "missed transition"
    # of 09 RM-1, so the *reconciliation* (never the import itself, IM-8) sends the new
    # scheduled target. Every write carries the reason ``reconcile_write``.
    living_zones = {z.entity_id for z in env.zones["Living room"]}
    assert {c.entity_id for c in sim.calls} <= living_zones
    assert {c.data["temperature"] for c in sim.calls} <= {22.0}
    for call in sim.calls:
        last = env.writer.zone_state(call.entity_id).last_cmd
        assert last is not None and last.reason == WriteReason.RECONCILE_WRITE
    # Bedroom was not touched by the file: no reconciliation, no write.
    assert env.zone("Bedroom").calls == []
    # Entities and the engine follow (04 Runtime room changes).
    assert (SIGNAL_ROOM_ADDED, (study,)) in seen
    assert (signal_room_updated(living), ()) in seen
    assert not [s for s in seen if s[0] == SIGNAL_ROOM_REMOVED]
    assert env.writer.zone_state(study_zone.entity_id) is not None
    # IM-10 / 04: a fresh snapshot reaches every subscriber.
    snapshots = [p for t, p in events if t == "snapshot"]
    assert snapshots
    assert {r["name"] for r in snapshots[-1]["rooms"]} == {
        "Living room",
        "Bedroom",
        "Study",
    }


async def test_replace_archives_rooms_and_stops_their_runtime(
    hass, hass_storage, sim, freezer
):
    """IM-6 replace: rooms not in the file are archived; override, queue and zone state go."""
    env = await _env(hass, hass_storage, sim, freezer)
    living, bedroom = env.room_id("Living room"), env.room_id("Bedroom")
    bedroom_zone = env.zone("Bedroom").entity_id
    env.service.set_override(bedroom, 21.0, context=env.ctx())
    await env.settle()
    assert bedroom in env.data["overrides"]
    doc = async_export(env.runtime)
    del doc["rooms"][bedroom]
    del doc["schedules"][env.data["rooms"][bedroom]["schedule_id"]]
    seen: list[tuple[str, tuple[Any, ...]]] = []
    async_dispatcher_connect(
        hass,
        SIGNAL_ROOM_REMOVED,
        callback(lambda *a: seen.append((SIGNAL_ROOM_REMOVED, a))),
    )
    sim.clear_calls()
    result = await _import(env, doc)
    assert result["summary"]["rooms_archived"] == 1
    archived = env.data["rooms"][bedroom]
    assert archived["deleted_at"] is not None
    assert env.data["schedules"][archived["schedule_id"]]["deleted_at"] is not None
    assert bedroom not in env.data["overrides"]
    assert bedroom_zone not in env.data["zone_state"]
    assert seen == [(SIGNAL_ROOM_REMOVED, (bedroom,))]
    assert {r["id"] for r in env.coordinator.rooms.active_rooms()} == {living}
    assert sim.calls == []  # the archived room's zone is left as it is (FR-110)


async def test_settings_are_applied_and_lease_config_is_reevaluated(
    hass, hass_storage, sim, freezer
):
    """IM-4/04 Repairs: a lease interval the Store tolerates raises ``lease_config_invalid``."""
    env = await _env(hass, hass_storage, sim, freezer)
    registry = ir.async_get(hass)
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is None
    doc = async_export(env.runtime)
    doc["settings"]["lease"]["interval_min"] = 110  # > timer_min (120) - 20
    result = await _import(env, doc, "merge")
    assert result["summary"]["settings_updated"] is True
    assert env.data["settings"]["lease"]["interval_min"] == 110
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is not None
    doc["settings"]["lease"]["interval_min"] = 90
    await _import(env, doc, "merge")
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is None


async def test_failed_save_restores_the_previous_state(
    hass, hass_storage, sim, freezer
):
    """All-or-nothing: when the immediate save fails the old contents are put back."""
    env = await _env(hass, hass_storage, sim, freezer)
    doc = async_export(env.runtime)
    bedroom = env.room_id("Bedroom")
    del doc["rooms"][bedroom]
    del doc["schedules"][env.data["rooms"][bedroom]["schedule_id"]]
    doc["settings"]["general"].update(temp_max=24.0, boost_temp=24.0)
    before = copy.deepcopy(env.data)
    with (
        patch.object(env.runtime.store, "async_save_data", side_effect=OSError("disk")),
        pytest.raises(OSError, match="disk"),
    ):
        await _import(env, doc)
    assert env.data == before
    assert {r["id"] for r in env.coordinator.rooms.active_rooms()} == {
        env.room_id("Living room"),
        bedroom,
    }


async def test_hand_edited_file_secrets_and_unknown_fields_never_land(
    hass, hass_storage, sim, freezer
):
    """IM-9/FR-803: secrets and runtime keys of a hand-edited file are ignored."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=())
    zone = await sim.async_add_zone("Study TRV")
    doc = json.loads((FIXTURES / "export_v1_hand_edited.json").read_text())
    result = await _import(
        env,
        doc,
        entity_map={
            "climate.old_study_trv": zone.entity_id,
            "sensor.old_study_temperature": None,
            "binary_sensor.old_study_window": None,
        },
    )
    assert result["summary"]["fields_ignored"] >= 8
    stored = json.dumps(hass_storage["heatwise"]["data"])
    for secret in ("SECRET", "SOME-HA-USER-ID", "future_setting", "allow_user_pairing"):
        assert secret not in stored
    assert env.data["mirror"] is None
    assert env.data["settings"]["general"]["temp_max"] == 24.0
    schedule = env.data["schedules"]["0b8f2d64-93c1-4e7a-b5d2-17a4c8e90f33"]
    assert schedule["days"]["sun"] == schedule["days"]["mon"]  # copy:mon expanded
    assert schedule["updated_by_user_id"] == env.admin.id


async def test_add_room_fixture_keeps_working(hass, hass_storage, sim, freezer):
    """Sanity: the harness' ``add_room`` data imports like any export."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=())
    zone = await sim.async_add_zone("Hall TRV")
    data = copy.deepcopy(env.data)
    add_room(data, "Hall", [zone.entity_id])
    doc = build_export(
        data, integration_version="1.0.0", exported_at="2026-11-23T09:00:00Z"
    )
    result = await _import(env, doc)
    assert result["summary"]["rooms_added"] == 1
