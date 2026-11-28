"""JSON export and import: the pure parts (10 § JSON export format, § Import rules).

Requirements: FR-801 (export content and exclusions), FR-802 (modes, dry run,
all-or-nothing validation, entity re-mapping), FR-803 (secrets never imported, summary),
FR-804 (format upgrade chain, newer versions refused). IM-1..IM-10 are those of
docs/10-resilience-and-backup.md.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
import re
from typing import Any

import pytest

from custom_components.heatwise.backup import (
    EXPORT_FORMAT,
    EXPORT_FORMAT_VERSION,
    EXPORT_UPGRADES,
    MAX_IMPORT_BYTES,
    ImportInvalidError,
    ImportUnsupportedVersionError,
    build_export,
    check_envelope,
    plan_import,
    upgrade_document,
)
from custom_components.heatwise.const import SETTINGS_BY_KEY
from custom_components.heatwise.store import default_settings
from tests.harness import add_room, default_days, make_schedule, new_uuid, seed_data

FIXTURES = Path(__file__).parent / "fixtures"
NOW = "2026-11-23T09:00:00Z"
UUID4 = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)


class FakeCatalog:
    """An entity catalog: everything exists except ``missing``; candidates are fixed."""

    def __init__(
        self, missing: set[str] | None = None, candidates: list[str] | None = None
    ) -> None:
        self.missing = missing or set()
        self._candidates = candidates or []
        self.areas: set[str] | None = None  # None: every area exists

    def usable(self, entity_id: str, role: str) -> bool:
        return entity_id not in self.missing

    def area_exists(self, area_id: str) -> bool:
        return self.areas is None or area_id in self.areas

    def candidates(self, entity_id: str, role: str, area_id: str | None) -> list[str]:
        return [c for c in self._candidates if c.split(".")[0] == _domain(role)]


def _domain(role: str) -> str:
    return {
        "zone": "climate",
        "temperature": "sensor",
        "humidity": "sensor",
        "window_contact": "binary_sensor",
    }[role]


def _store() -> dict[str, Any]:
    """Return a Store with two rooms (Living room: two zones, fallback; Bedroom)."""
    data: dict[str, Any] = seed_data()  # type: ignore[assignment]
    living = add_room(data, "Living room", ["climate.a", "climate.b"])
    add_room(data, "Bedroom", ["climate.c"], days=default_days(night=16.0, day=19.0))
    fallback = make_schedule(
        living["id"], kind="fallback", days=default_days(night=10.0, day=20.0)
    )
    data["schedules"][fallback["id"]] = fallback
    data["rooms"][living["id"]]["fallback_schedule_id"] = fallback["id"]
    return data


def _export(data: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
    return build_export(data, integration_version="1.0.0", exported_at=NOW, **kwargs)


def _plan(
    document: dict[str, Any],
    current: dict[str, Any],
    mode: str = "replace",
    **kwargs: Any,
):
    kwargs.setdefault("catalog", FakeCatalog())
    return plan_import(
        upgrade_document(check_envelope(document)),
        mode=mode,
        current=current,
        now=NOW,
        user_id="importer",
        **kwargs,
    )


def _apply(current: dict[str, Any], plan: Any) -> dict[str, Any]:
    """Return ``current`` with the plan applied (what the coordinator does to the Store)."""
    out = copy.deepcopy(current)
    out["rooms"] = plan.rooms
    out["schedules"] = plan.schedules
    if plan.settings is not None:
        out["settings"] = plan.settings
    return out


def _violations(err: pytest.ExceptionInfo[ImportInvalidError]) -> set[tuple[str, str]]:
    return {(v["path"], v["rule"]) for v in err.value.violations}


# --- Export (FR-801, 10 § Mapping to the Store, § Explicitly excluded) ------------------


def test_export_envelope_and_sections() -> None:
    """FR-801: envelope fields and the three parts, same names as the Store."""
    data = _store()
    doc = _export(data)
    assert list(doc) == [
        "format",
        "format_version",
        "exported_at",
        "exported_by_integration_version",
        "settings",
        "rooms",
        "schedules",
    ]
    assert doc["format"] == EXPORT_FORMAT == "heatwise-export"
    assert doc["format_version"] == EXPORT_FORMAT_VERSION == 1
    assert doc["exported_at"] == NOW
    assert doc["exported_by_integration_version"] == "1.0.0"
    assert set(doc["rooms"]) == set(data["rooms"])
    # Every setting of the 04 table is exported, with every key (10 Notes).
    flat = {f"{g}.{n}" for g, values in doc["settings"].items() for n in values}
    assert flat == set(SETTINGS_BY_KEY)
    json.dumps(doc)  # JSON-serialisable
    assert "\r" not in json.dumps(doc, indent=2)  # LF line endings (design decision)


def test_export_omits_ids_revisions_secrets_and_runtime_state() -> None:
    """FR-801: no devices, mirror, meta, global, overrides, zone_state, presence,
    suggestions, heating_model, user ids, revisions or timestamps."""
    data = _store()
    living = next(r for r in data["rooms"].values() if r["name"] == "Living room")
    next(iter(data["schedules"].values()))["updated_by_user_id"] = "USER-ID-1"
    data["devices"] = {"d": {"webhook_id": "SECRET-WEBHOOK", "key": "SECRET-KEY"}}
    data["mirror"] = {"refresh_token": "SECRET-REFRESH"}
    data["presence"] = {"d": {"home": True}}
    data["heating_model"] = {living["id"]: {"rate": 1.0}}
    data["overrides"] = {living["id"]: {"source": "app"}}
    data["zone_state"] = {"climate.a": {"dirty": False}}
    doc = _export(data)
    text = json.dumps(doc)
    for secret in (
        "SECRET",
        "USER-ID-1",
        "webhook_id",
        "refresh_token",
        "heating_model",
    ):
        assert secret not in text
    for key in ("devices", "mirror", "meta", "global", "overrides", "zone_state"):
        assert key not in doc
    assert set(doc) == {
        "format",
        "format_version",
        "exported_at",
        "exported_by_integration_version",
        "settings",
        "rooms",
        "schedules",
    }
    assert "devices" not in doc["settings"]
    room = doc["rooms"][living["id"]]
    assert set(room) == {
        "id", "name", "enabled", "sort_order", "area_id", "zones", "zone_write_mode",
        "primary_zone", "sensors", "schedule_id", "fallback_schedule_id",
        "override_policy", "away_temp", "presence_enabled", "window_enabled",
        "preheat_enabled", "preheat_level", "deleted_at",
    }  # fmt: skip
    for schedule in doc["schedules"].values():
        assert set(schedule) == {"id", "room_id", "kind", "days", "deleted_at"}


def test_export_includes_fallback_schedules() -> None:
    """Design decision / 10: ``kind = fallback`` schedules are part of the export."""
    data = _store()
    doc = _export(data)
    kinds = sorted(s["kind"] for s in doc["schedules"].values())
    assert kinds == ["fallback", "room", "room"]
    living = next(r for r in doc["rooms"].values() if r["name"] == "Living room")
    assert doc["schedules"][living["fallback_schedule_id"]]["kind"] == "fallback"


def test_export_archived_only_when_asked() -> None:
    """10: archived rooms and their schedules only on request; they keep deleted_at."""
    data = _store()
    bedroom = next(r for r in data["rooms"].values() if r["name"] == "Bedroom")
    bedroom["deleted_at"] = "2026-11-20T10:00:00Z"
    data["schedules"][bedroom["schedule_id"]]["deleted_at"] = "2026-11-20T10:00:00Z"
    plain = _export(data)
    assert bedroom["id"] not in plain["rooms"]
    assert bedroom["schedule_id"] not in plain["schedules"]
    full = _export(data, include_archived=True)
    assert full["rooms"][bedroom["id"]]["deleted_at"] == "2026-11-20T10:00:00Z"
    assert full["schedules"][bedroom["schedule_id"]]["deleted_at"] == (
        "2026-11-20T10:00:00Z"
    )


def test_export_is_a_copy() -> None:
    """The document shares no objects with the live Store."""
    data = _store()
    doc = _export(data)
    doc["settings"]["general"]["temp_max"] = 99
    next(iter(doc["rooms"].values()))["zones"].append("x")
    assert data["settings"]["general"]["temp_max"] != 99
    assert len(next(iter(data["rooms"].values()))["zones"]) == 2


# --- Envelope, size, upgrade chain (IM-2, IM-3, FR-804) ---------------------------------


def test_envelope_checks_json_object_and_format() -> None:
    """IM-2: a JSON object with ``format`` heatwise-export and an integer version."""
    check_envelope({"format": "heatwise-export", "format_version": 1})
    for bad in ([], "text", None, 5):
        with pytest.raises(ImportInvalidError):
            check_envelope(bad)
    with pytest.raises(ImportInvalidError) as err:
        check_envelope({"format": "something-else", "format_version": 1})
    assert err.value.code == "import_invalid"
    assert err.value.violations == [{"path": "format", "rule": "format"}]
    for version in (0, -1, "1", 1.5, None, True):
        with pytest.raises(ImportInvalidError) as err2:
            check_envelope({"format": "heatwise-export", "format_version": version})
        assert err2.value.violations == [
            {"path": "format_version", "rule": "format_version"}
        ]


def test_envelope_size_limit() -> None:
    """IM-2: documents over the size limit are refused (1 MiB)."""
    assert MAX_IMPORT_BYTES == 1024 * 1024
    big = {
        "format": "heatwise-export",
        "format_version": 1,
        "note": "x" * (MAX_IMPORT_BYTES + 1),
    }
    with pytest.raises(ImportInvalidError) as err:
        check_envelope(big)
    assert err.value.violations[0]["rule"] == "too_large"
    check_envelope(big, max_bytes=MAX_IMPORT_BYTES + 100)


def test_newer_format_version_is_unsupported() -> None:
    """IM-3/FR-804: newer than the code knows -> import_unsupported_version."""
    document = check_envelope({"format": "heatwise-export", "format_version": 2})
    with pytest.raises(ImportUnsupportedVersionError) as err:
        upgrade_document(document)
    assert err.value.code == "import_unsupported_version"
    assert err.value.data == {"format_version": 2, "supported_format_version": 1}
    assert "update the integration" in err.value.message


def test_version_1_needs_no_upgrade() -> None:
    """IM-3: the chain is empty while only version 1 exists; the input is unchanged."""
    assert EXPORT_UPGRADES == {}
    doc = _export(_store())
    assert upgrade_document(doc) == doc


def test_upgrade_chain_steps_in_order_and_pure() -> None:
    """IM-3/FR-804: older versions are upgraded step by step (synthetic steps)."""
    order: list[int] = []

    def step_1(document: dict[str, Any]) -> dict[str, Any]:
        order.append(1)
        document["rooms"] = {
            rid: {**room, "preheat_level": "comfort"}
            for rid, room in document["rooms"].items()
        }
        return document

    def step_2(document: dict[str, Any]) -> dict[str, Any]:
        order.append(2)
        assert document["format_version"] == 2  # the chain advanced the version
        document["upgraded_by"] = "step_2"
        return document

    original = {
        "format": "heatwise-export",
        "format_version": 1,
        "rooms": {"r": {"name": "x"}},
    }
    snapshot = copy.deepcopy(original)
    upgraded = upgrade_document(original, current=3, steps={1: step_1, 2: step_2})
    assert order == [1, 2]
    assert upgraded["format_version"] == 3
    assert upgraded["rooms"]["r"]["preheat_level"] == "comfort"
    assert upgraded["upgraded_by"] == "step_2"
    assert original == snapshot  # pure
    # Starting in the middle runs only the remaining steps.
    order.clear()
    upgrade_document({**original, "format_version": 2}, current=3, steps={2: step_2})
    assert order == [2]


def test_upgrade_chain_gap_is_invalid() -> None:
    """A missing step cannot be skipped: no upgrade path."""
    with pytest.raises(ImportInvalidError) as err:
        upgrade_document(
            {"format": "heatwise-export", "format_version": 1},
            current=3,
            steps={2: dict},
        )
    assert err.value.violations == [
        {"path": "format_version", "rule": "no_upgrade_path"}
    ]


# --- Round trip, modes (FR-802, IM-6) -----------------------------------------------------


def test_replace_round_trip_reproduces_rooms_schedules_settings() -> None:
    """FR-802: export -> import (replace) into an empty Store reproduces everything."""
    source = _store()
    source["settings"]["general"].update(temp_max=24.0, boost_temp=24.0)
    doc = _export(source)
    target: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(doc, target)
    assert plan.summary["rooms_added"] == 2
    assert plan.summary["schedules_added"] == 3
    assert plan.summary["settings_updated"] is True
    assert plan.remap_required == []
    assert plan.warnings == []
    assert _export(_apply(target, plan)) == doc
    # Identities are kept (ADR-005): entity unique ids and history survive.
    assert set(plan.rooms) == set(source["rooms"])
    assert set(plan.schedules) == set(source["schedules"])
    for room in plan.rooms.values():
        assert room["revision"] == 1
        assert room["created_at"] == NOW


def test_replace_archives_rooms_not_in_the_document() -> None:
    """IM-6 replace: active rooms that are not in the file are archived, not purged."""
    current = _store()
    doc = _export(current)
    bedroom = next(r for r in current["rooms"].values() if r["name"] == "Bedroom")
    del doc["rooms"][bedroom["id"]]
    del doc["schedules"][bedroom["schedule_id"]]
    plan = _plan(doc, current)
    archived = plan.rooms[bedroom["id"]]
    assert archived["deleted_at"] == NOW
    assert archived["revision"] == bedroom["revision"] + 1
    assert plan.schedules[bedroom["schedule_id"]]["deleted_at"] == NOW
    assert plan.summary["rooms_archived"] == 1
    assert any("Bedroom" in w and "archived" in w for w in plan.warnings)
    # The untouched room keeps its object (no revision bump, no update).
    living = next(r for r in current["rooms"].values() if r["name"] == "Living room")
    assert plan.rooms[living["id"]] == living
    assert plan.summary["rooms_unchanged"] == 1


def test_merge_updates_by_id_and_adds_new_rooms() -> None:
    """IM-6 merge: update existing rooms by id, add new ones, leave the others alone."""
    current = _store()
    living = next(r for r in current["rooms"].values() if r["name"] == "Living room")
    bedroom = next(r for r in current["rooms"].values() if r["name"] == "Bedroom")
    doc = _export(current)
    del doc["rooms"][bedroom["id"]]  # not in the file: untouched
    del doc["schedules"][bedroom["schedule_id"]]
    doc["rooms"][living["id"]]["name"] = "Lounge"
    doc["rooms"][living["id"]]["sort_order"] = 9  # the user's own order stays
    new_room = new_uuid()
    new_schedule = new_uuid()
    doc["rooms"][new_room] = {
        **copy.deepcopy(doc["rooms"][living["id"]]),
        "id": new_room,
        "name": "Study",
        "zones": [{"entity_id": "climate.d", "profile": "generic"}],
        "schedule_id": new_schedule,
        "fallback_schedule_id": None,
        "sort_order": 0,
    }
    doc["schedules"][new_schedule] = {
        "id": new_schedule,
        "room_id": new_room,
        "kind": "room",
        "days": default_days(),
        "deleted_at": None,
    }
    doc["settings"]["general"].update(temp_max=24.0, boost_temp=24.0)
    plan = _plan(doc, current, "merge")
    assert plan.rooms[living["id"]]["name"] == "Lounge"
    assert plan.rooms[living["id"]]["revision"] == living["revision"] + 1
    assert plan.rooms[living["id"]]["created_at"] == living["created_at"]
    assert plan.rooms[living["id"]]["sort_order"] == living["sort_order"]
    assert plan.rooms[bedroom["id"]] == bedroom  # untouched
    assert plan.rooms[new_room]["revision"] == 1
    assert plan.rooms[new_room]["sort_order"] == 2  # appended after the existing rooms
    assert plan.schedules[new_schedule]["updated_by_user_id"] == "importer"
    assert plan.summary["rooms_added"] == 1
    assert plan.summary["rooms_updated"] == 1
    assert plan.summary["rooms_unchanged"] == 1
    assert plan.summary["rooms_archived"] == 0
    assert plan.settings is not None
    assert plan.settings["general"]["temp_max"] == 24.0
    # Merge never removes: the schedules of the untouched room are still there.
    assert bedroom["schedule_id"] in plan.schedules


def test_merge_name_conflict_with_an_untouched_room_is_invalid() -> None:
    """IM-4: name uniqueness holds against the rooms that stay."""
    current = _store()
    doc = _export(current)
    living = next(r for r in current["rooms"].values() if r["name"] == "Living room")
    bedroom = next(r for r in current["rooms"].values() if r["name"] == "Bedroom")
    del doc["rooms"][bedroom["id"]]
    del doc["schedules"][bedroom["schedule_id"]]
    doc["rooms"][living["id"]]["name"] = "bedroom"
    with pytest.raises(ImportInvalidError) as err:
        _plan(doc, current, "merge")
    assert (f"rooms.{living['id']}.name", "name_conflict") in _violations(err)


def test_merge_drops_zones_used_by_another_room() -> None:
    """A zone cannot belong to two active rooms: dropped with a warning (like restore)."""
    current = _store()
    doc = _export(current)
    bedroom = next(r for r in current["rooms"].values() if r["name"] == "Bedroom")
    del doc["rooms"][bedroom["id"]]
    del doc["schedules"][bedroom["schedule_id"]]
    living_id = next(
        r["id"] for r in current["rooms"].values() if r["name"] == "Living room"
    )
    doc["rooms"][living_id]["zones"].append(
        {"entity_id": "climate.c", "profile": "generic"}  # Bedroom's zone
    )
    plan = _plan(doc, current, "merge")
    assert [z["entity_id"] for z in plan.rooms[living_id]["zones"]] == [
        "climate.a",
        "climate.b",
    ]
    assert any("climate.c" in w and "Bedroom" in w for w in plan.warnings)


def test_copy_assigns_new_uuids_and_rewrites_references() -> None:
    """IM-6 copy: new UUIDs; ``schedule_id``, ``fallback_schedule_id``, ``room_id`` match."""
    current = _store()
    doc = _export(current)
    plan = _plan(doc, current, "copy")
    old_rooms, old_schedules = set(current["rooms"]), set(current["schedules"])
    new_rooms = set(plan.rooms) - old_rooms
    new_schedules = set(plan.schedules) - old_schedules
    assert len(new_rooms) == 2 and len(new_schedules) == 3
    assert new_rooms.isdisjoint(doc["rooms"])
    assert new_schedules.isdisjoint(doc["schedules"])
    for rid in new_rooms:
        room = plan.rooms[rid]
        assert room["id"] == rid and UUID4.match(rid)
        assert room["revision"] == 1
        schedule = plan.schedules[room["schedule_id"]]
        assert schedule["room_id"] == rid and schedule["kind"] == "room"
        assert schedule["id"] in new_schedules
        if room["fallback_schedule_id"] is not None:
            fallback = plan.schedules[room["fallback_schedule_id"]]
            assert fallback["room_id"] == rid and fallback["kind"] == "fallback"
            assert fallback["id"] in new_schedules
    # Existing rooms and settings are not touched.
    for rid in old_rooms:
        assert plan.rooms[rid] == current["rooms"][rid]
    assert plan.settings is None
    assert plan.summary["rooms_added"] == 2
    assert plan.summary["settings_updated"] is False


def test_copy_renames_duplicates_and_drops_zones_in_use() -> None:
    """A copy of a room onto the same instance: unique name, zones are taken -> disabled."""
    current = _store()
    plan = _plan(_export(current), current, "copy")
    copies = [plan.rooms[r] for r in set(plan.rooms) - set(current["rooms"])]
    assert sorted(c["name"] for c in copies) == [
        "Bedroom (copy)",
        "Living room (copy)",
    ]
    for copy_room in copies:
        assert copy_room["zones"] == []
        assert copy_room["enabled"] is False
    assert plan.summary["rooms_disabled"] == 2
    assert any("already a zone" in w for w in plan.warnings)


def test_copy_with_entity_map_keeps_the_copies_enabled() -> None:
    """IM-5 + IM-6: re-mapped to free entities the copy keeps its zones."""
    current = _store()
    plan = _plan(
        _export(current),
        current,
        "copy",
        entity_map={
            "climate.a": "climate.new_a",
            "climate.b": "climate.new_b",
            "climate.c": "climate.new_c",
        },
    )
    copies = [plan.rooms[r] for r in set(plan.rooms) - set(current["rooms"])]
    assert all(c["enabled"] for c in copies)
    assert sorted(z["entity_id"] for c in copies for z in c["zones"]) == [
        "climate.new_a",
        "climate.new_b",
        "climate.new_c",
    ]
    assert plan.summary["entities_remapped"] == 3


def test_copy_skips_archived_rooms() -> None:
    """A copy imports active rooms only (an archived copy would be purged at once)."""
    current = _store()
    doc = _export(current)
    doc["rooms"][next(iter(doc["rooms"]))]["deleted_at"] = "2026-11-01T00:00:00Z"
    plan = _plan(doc, current, "copy")
    assert len(set(plan.rooms) - set(current["rooms"])) == 1
    assert any("archived room" in w and "not copied" in w for w in plan.warnings)


# --- Entity re-mapping (IM-5) --------------------------------------------------------------


def test_missing_entities_are_listed_with_candidates() -> None:
    """IM-5/FR-802: missing entities -> ``remap_required[{entity_id, role, candidates}]``."""
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    catalog = FakeCatalog(
        missing={
            "climate.tado_smart_radiator_thermostat_va1234567890",
            "climate.tado_smart_radiator_thermostat_va0987654321",
            "sensor.living_room_temperature",
            "binary_sensor.living_room_window",
        },
        candidates=["climate.free_1", "sensor.free_temp", "binary_sensor.free_window"],
    )
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(document, current, catalog=catalog)
    by_entity = {r["entity_id"]: r for r in plan.remap_required}
    assert len(plan.remap_required) == 4
    zone = by_entity["climate.tado_smart_radiator_thermostat_va1234567890"]
    assert zone == {
        "entity_id": "climate.tado_smart_radiator_thermostat_va1234567890",
        "role": "zone",
        "candidates": ["climate.free_1"],
    }
    assert by_entity["sensor.living_room_temperature"]["role"] == "temperature"
    assert by_entity["sensor.living_room_temperature"]["candidates"] == [
        "sensor.free_temp"
    ]
    assert by_entity["binary_sensor.living_room_window"]["role"] == "window_contact"
    # The plan itself is complete and unchanged by the missing entities (dry run).
    assert len(plan.rooms) == 1
    assert any("not found" in w for w in plan.warnings)


def test_remap_applies_map_and_skip() -> None:
    """IM-5: a mapped entity replaces the old one; ``null`` skips it (sensor, contact)."""
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(
        document,
        current,
        entity_map={
            "climate.tado_smart_radiator_thermostat_va1234567890": "climate.new_1",
            "climate.tado_smart_radiator_thermostat_va0987654321": None,
            "sensor.living_room_temperature": "sensor.new_temp",
            "binary_sensor.living_room_window": None,
        },
    )
    room = next(iter(plan.rooms.values()))
    assert room["zones"] == [{"entity_id": "climate.new_1", "profile": "tado_homekit"}]
    assert room["sensors"] == {
        "temperature": "sensor.new_temp",
        "humidity": None,
        "window_contacts": [],
    }
    assert room["enabled"] is True
    assert plan.summary["entities_remapped"] == 2
    assert plan.summary["entities_skipped"] == 2
    assert plan.remap_required == []


def test_remap_target_must_be_usable() -> None:
    """A mapping to an entity that does not exist is refused (``entity_not_eligible``)."""
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    with pytest.raises(ImportInvalidError) as err:
        _plan(
            document,
            current,
            catalog=FakeCatalog(missing={"climate.nope"}),
            entity_map={
                "climate.tado_smart_radiator_thermostat_va1234567890": "climate.nope"
            },
        )
    assert (
        "entity_map.climate.tado_smart_radiator_thermostat_va1234567890",
        "entity_not_eligible",
    ) in _violations(err)


def test_room_left_without_zones_is_imported_disabled() -> None:
    """IM-5: a room with no zone left is imported ``enabled: false`` (and counted)."""
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(
        document,
        current,
        entity_map={
            "climate.tado_smart_radiator_thermostat_va1234567890": None,
            "climate.tado_smart_radiator_thermostat_va0987654321": None,
        },
    )
    room = next(iter(plan.rooms.values()))
    assert room["zones"] == [] and room["enabled"] is False
    assert plan.summary["rooms_disabled"] == 1
    assert plan.summary["entities_skipped"] == 2
    assert any("no zones left" in w for w in plan.warnings)


def test_primary_zone_follows_the_mapping() -> None:
    """A skipped primary zone falls back to write mode ``all``; a mapped one follows."""
    current = _store()
    doc = _export(current)
    living = next(r for r in doc["rooms"].values() if r["name"] == "Living room")
    living["zone_write_mode"] = "primary"
    living["primary_zone"] = "climate.a"
    target: dict[str, Any] = seed_data()  # type: ignore[assignment]
    mapped = _plan(doc, target, entity_map={"climate.a": "climate.z"})
    room = mapped.rooms[living["id"]]
    assert room["primary_zone"] == "climate.z" and room["zone_write_mode"] == "primary"
    skipped = _plan(doc, target, entity_map={"climate.a": None})
    room = skipped.rooms[living["id"]]
    assert room["primary_zone"] is None and room["zone_write_mode"] == "all"
    assert [z["entity_id"] for z in room["zones"]] == ["climate.b"]


def test_unknown_area_is_cleared_with_a_warning() -> None:
    """A room's area that does not exist here is cleared (not a violation)."""
    current = _store()
    doc = _export(current)
    living = next(r for r in doc["rooms"].values() if r["name"] == "Living room")
    living["area_id"] = "elsewhere"
    catalog = FakeCatalog()
    catalog.areas = set()
    plan = _plan(doc, {**current, "rooms": {}, "schedules": {}}, catalog=catalog)
    assert plan.rooms[living["id"]]["area_id"] is None
    assert any("elsewhere" in w for w in plan.warnings)


# --- Validation: everything before anything changes (IM-4) ---------------------------------


def test_invalid_document_reports_all_violations() -> None:
    """IM-4/FR-802: settings, rooms and schedules are validated; every violation is listed."""
    current = _store()
    doc = _export(current)
    living = next(r for r in current["rooms"].values() if r["name"] == "Living room")
    bedroom = next(r for r in current["rooms"].values() if r["name"] == "Bedroom")
    doc["settings"]["general"]["temp_min"] = 40.0  # range
    doc["settings"]["lease"]["jitter_min"] = 500  # range
    doc["rooms"][living["id"]]["name"] = " "  # name length
    doc["rooms"][living["id"]]["override_policy"] = {"type": "sometimes"}
    doc["rooms"][bedroom["id"]]["schedule_id"] = new_uuid()  # dangling reference
    days = doc["schedules"][living["schedule_id"]]["days"]
    days["tue"][1]["start"] = "00:00"  # SCH-3 (not increasing)
    days["wed"][0]["start"] = "00:15"  # SCH-2 (day does not start at 00:00)
    fallback = doc["schedules"][living["fallback_schedule_id"]]
    fallback["days"]["mon"][0]["target"] = "off"  # no "off" in a fallback schedule
    del doc["schedules"][bedroom["schedule_id"]]["days"]["sun"]  # SCH-1
    with pytest.raises(ImportInvalidError) as err:
        _plan(doc, current)
    found = _violations(err)
    assert err.value.code == "import_invalid"
    assert ("settings.general.temp_min", "range") in found
    assert ("settings.lease.jitter_min", "range") in found
    assert (f"rooms.{living['id']}.name", "name_length") in found
    assert (f"rooms.{living['id']}.override_policy", "choice") in found
    assert (f"rooms.{bedroom['id']}.schedule_id", "schedule_ref") in found
    assert (f"schedules.{living['schedule_id']}.days.tue.1", "SCH-3") in found
    assert (f"schedules.{living['schedule_id']}.days.wed.0", "SCH-2") in found
    assert (f"schedules.{living['fallback_schedule_id']}.days.mon.0", "SCH-6") in found
    assert (f"schedules.{bedroom['schedule_id']}.days.sun", "SCH-1") in found
    assert len(err.value.violations) >= 9
    assert err.value.data == {"violations": err.value.violations}


def test_invalid_document_changes_nothing() -> None:
    """IM-4: all-or-nothing, the live data is not touched by a failing plan."""
    current = _store()
    before = copy.deepcopy(current)
    doc = _export(current)
    next(iter(doc["rooms"].values()))["name"] = ""
    with pytest.raises(ImportInvalidError):
        _plan(doc, current)
    assert current == before


@pytest.mark.parametrize(
    ("mutate", "path", "rule"),
    [
        (lambda d: d.pop("rooms"), "rooms", "missing"),
        (lambda d: d.pop("schedules"), "schedules", "missing"),
        (lambda d: d.pop("settings"), "settings", "missing"),
        (lambda d: d.__setitem__("rooms", []), "rooms", "type"),
        (lambda d: d["settings"].__setitem__("general", 5), "settings.general", "type"),
    ],
)
def test_sections_are_required_objects(mutate: Any, path: str, rule: str) -> None:
    """The three parts of the export must be present and be objects."""
    current = _store()
    doc = _export(current)
    mutate(doc)
    with pytest.raises(ImportInvalidError) as err:
        _plan(doc, current)
    assert (path, rule) in _violations(err)


def test_room_id_must_match_its_key_and_be_a_uuid() -> None:
    """Identity is the UUID v4 key (ADR-005)."""
    current = _store()
    doc = _export(current)
    rid = next(iter(doc["rooms"]))
    doc["rooms"]["not-a-uuid"] = {**doc["rooms"].pop(rid), "id": "not-a-uuid"}
    with pytest.raises(ImportInvalidError) as err:
        _plan(doc, current)
    assert ("rooms.not-a-uuid.id", "id") in _violations(err)


def test_unknown_mode_is_invalid() -> None:
    """Only replace, merge and copy exist (04 import params)."""
    with pytest.raises(ImportInvalidError):
        _plan(_export(_store()), _store(), "overwrite")


def test_lease_interval_rule_is_tolerated_like_the_store_load() -> None:
    """04 Repairs: the interval/timer rule raises ``lease_config_invalid`` instead."""
    doc = _export(_store())
    doc["settings"]["lease"]["interval_min"] = 110  # > timer_min (120) - 20
    plan = _plan(doc, seed_data())  # type: ignore[arg-type]
    assert plan.settings is not None and plan.settings["lease"]["interval_min"] == 110


def test_document_may_carry_fewer_settings_than_the_store() -> None:
    """A setting added in a later minor version keeps its default (IM-3, 10 Notes)."""
    document = json.loads((FIXTURES / "export_v1_example.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    current["settings"]["detection"]["settle_s"] = 30
    merged = _plan(document, current, "merge")
    assert merged.settings is None  # the document changes nothing; settle_s stays
    replaced = _plan(document, current)
    assert replaced.settings is not None
    assert replaced.settings["detection"] == default_settings()["detection"]
    assert replaced.settings["writes"] == default_settings()["writes"]


# --- Ignored fields, secrets (IM-3, IM-7, IM-9, FR-803) ----------------------------------------


def test_never_imported_and_unknown_fields_are_ignored_with_warnings() -> None:
    """IM-3/IM-9/FR-803: excluded keys and unknown fields are ignored with a warning."""
    document = json.loads((FIXTURES / "export_v1_hand_edited.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(
        document,
        current,
        entity_map={
            "climate.old_study_trv": "climate.study",
            "sensor.old_study_temperature": None,
            "binary_sensor.old_study_window": None,
        },
    )
    ignored = {
        w.removeprefix("ignored field: ") for w in plan.warnings if "ignored" in w
    }
    assert {"devices", "mirror", "global", "future_section"} <= ignored
    assert "settings.devices.allow_user_pairing" in ignored
    assert "settings.future_group.x" in ignored
    assert "settings.general.future_setting" in ignored
    rid = "5e1c7a3a-2b8d-4c19-8f40-a6d3b9e2c701"
    assert f"rooms.{rid}.webhook_id" in ignored
    assert f"rooms.{rid}.revision" in ignored
    assert plan.summary["fields_ignored"] == len(ignored)
    # Nothing of it reached the new state.
    text = json.dumps([plan.settings, plan.rooms, plan.schedules])
    for secret in ("SECRET", "SOME-HA-USER-ID", "future", "allow_user_pairing"):
        assert secret not in text
    room = plan.rooms[rid]
    assert room["revision"] == 1  # regenerated, the file's 41 is ignored
    assert room["created_at"] == NOW
    assert room["area_id"] is None or room["area_id"] == "area_that_does_not_exist"
    schedule = next(iter(plan.schedules.values()))
    assert schedule["updated_by_user_id"] == "importer"  # not the file's user id
    assert schedule["revision"] == 1
    assert plan.settings is not None and plan.settings["general"]["temp_max"] == 24.0


def test_copy_shorthand_in_a_hand_edited_file_is_expanded() -> None:
    """10 Notes: importers accept ``"copy:<day>"``; schedules are stored expanded."""
    document = json.loads((FIXTURES / "export_v1_hand_edited.json").read_text())
    current: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(
        document,
        current,
        entity_map={
            "climate.old_study_trv": "climate.study",
            "sensor.old_study_temperature": None,
            "binary_sensor.old_study_window": None,
        },
    )
    schedule = next(iter(plan.schedules.values()))
    assert schedule["days"]["sun"] == schedule["days"]["mon"]
    assert all(isinstance(blocks, list) for blocks in schedule["days"].values())
    assert schedule["days"]["mon"][1] == {"start": "07:00", "target": 20.0}


def test_copy_shorthand_to_unknown_day_is_invalid() -> None:
    """A ``copy:`` reference that does not resolve is an SCH-1 violation."""
    current = _store()
    doc = _export(current)
    schedule = next(iter(doc["schedules"].values()))
    schedule["days"]["tue"] = "copy:xyz"
    with pytest.raises(ImportInvalidError) as err:
        _plan(doc, current)
    assert (f"schedules.{schedule['id']}.days.tue", "SCH-1") in _violations(err)


def test_null_room_policy_round_trips_through_export_and_import() -> None:
    """FR-218/FR-802: a room inheriting the household default stays null."""
    source = _store()
    for room in source["rooms"].values():
        room["override_policy"] = None
    doc = _export(source)
    assert all(r["override_policy"] is None for r in doc["rooms"].values())
    target: dict[str, Any] = seed_data()  # type: ignore[assignment]
    plan = _plan(doc, target)
    assert all(r["override_policy"] is None for r in plan.rooms.values())
