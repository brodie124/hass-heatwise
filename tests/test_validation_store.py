"""Whole-Store validation, used as the last step of every migration (04 Store versioning
rule 7; 11 Migration policy rule 9).

Requirements: FR-821 (invalid migrated data must fail setup, never be saved), NFR-802
(unknown fields preserved), NFR-801 (every released Store version stays loadable),
FR-103 / FR-104 (identity and zone uniqueness in stored rooms), FR-213 (persisted
overrides).
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from custom_components.heatwise.validation import validate_store_data
from tests.harness import add_room, make_schedule, seed_data

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "store_1_2.json").read_text(encoding="utf-8")
)["data"]
ROOM_ID = "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"
SCHEDULE_ID = "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65"
FALLBACK_ID = "c1a2b3d4-1111-4222-8333-444455556666"


def _paths(data: Any, **kwargs: Any) -> set[tuple[str, str]]:
    return {(v["path"], v["rule"]) for v in validate_store_data(data, **kwargs)}


def _fixture() -> dict[str, Any]:
    return copy.deepcopy(FIXTURE)


def test_seed_and_fixture_are_valid():
    assert validate_store_data(seed_data()) == []
    assert validate_store_data(_fixture()) == []


def test_seed_with_rooms_is_valid():
    data = seed_data()
    add_room(data, "Living room", ["climate.a", "climate.b"], profile="tado_homekit")
    add_room(data, "Bedroom", ["climate.c"])
    assert validate_store_data(data) == []


def test_non_mapping_and_missing_top_level_keys():
    assert _paths(None) == {("data", "type")}
    data = seed_data()
    del data["rooms"]
    del data["mirror"]
    assert _paths(data) == {("data.rooms", "missing"), ("data.mirror", "missing")}


def test_unknown_top_level_keys_and_mirror_content_are_tolerated():
    data = seed_data()
    data["heating_model"] = {"x": 1}  # later-phase key written by a newer minor
    data["mirror"] = {"enabled": True}
    assert validate_store_data(data) == []


# --- meta / global ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("mutate", "expected"),
    [
        (lambda d: d["meta"].update(instance_id="abc"), ("meta.instance_id", "id")),
        (lambda d: d["meta"].update(created_at="x"), ("meta.created_at", "timestamp")),
        (
            lambda d: d["meta"].update(created_by_version=1),
            ("meta.created_by_version", "type"),
        ),
        (
            lambda d: d["meta"].update(data_reset={"at": "x", "reason": "corrupt"}),
            ("meta.data_reset.at", "timestamp"),
        ),
        (
            lambda d: d["meta"].update(
                data_reset={"at": "2026-11-22T10:00:00Z", "reason": "bad"}
            ),
            ("meta.data_reset.reason", "choice"),
        ),
        (
            lambda d: d["meta"].update(acknowledged_notices={"data_reset": "x"}),
            ("meta.acknowledged_notices.data_reset", "timestamp"),
        ),
        (
            lambda d: d["meta"].update(config_revision=-1),
            ("meta.config_revision", "type"),
        ),
        (
            lambda d: d["meta"].pop("config_revision"),
            ("meta.config_revision", "missing"),
        ),
        (lambda d: d["global"].update(mode="sideways"), ("global.mode", "choice")),
        (
            lambda d: d["global"].update(mode_source="phone"),
            ("global.mode_source", "choice"),
        ),
        (
            lambda d: d["global"].update(changed_at=5),
            ("global.changed_at", "timestamp"),
        ),
        (
            lambda d: d["global"].update(changed_by_user_id=5),
            ("global.changed_by_user_id", "type"),
        ),
    ],
)
def test_meta_and_global_violations(mutate, expected):
    data = seed_data()
    mutate(data)
    assert expected in _paths(data)


@pytest.mark.parametrize("mode", ["home", "off", "away"])
def test_all_global_modes_are_valid_in_the_schema(mode: str):
    """``away`` is part of 04's schema (P2); the MVP command handler answers phase_disabled."""
    data = seed_data()
    data["global"]["mode"] = mode
    assert validate_store_data(data) == []


def test_data_reset_with_valid_content():
    data = seed_data()
    data["meta"]["data_reset"] = {"at": "2026-11-22T10:00:00Z", "reason": "corrupt"}
    assert validate_store_data(data) == []


def test_settings_problems_are_reported_under_settings_path():
    data = seed_data()
    data["settings"]["writes"]["retries"] = 99
    data["settings"]["detection"].pop("debounce_s")
    assert _paths(data) == {
        ("settings.writes.retries", "range"),
        ("settings.detection.debounce_s", "missing"),
    }


def test_lease_interval_rule_tolerated_by_default_but_enforceable():
    data = seed_data()
    data["settings"]["lease"]["interval_min"] = 115
    assert validate_store_data(data) == []
    assert ("settings.lease.interval_min", "lease_interval_vs_timer") in _paths(
        data, tolerate_lease_config=False
    )


# --- rooms and schedules ------------------------------------------------------------------------------------


def test_room_key_must_match_its_id_and_room_fields_are_validated():
    data = _fixture()
    data["rooms"]["not-the-id"] = data["rooms"].pop(ROOM_ID)
    paths = _paths(data)
    assert ("rooms.not-the-id.id", "id") in paths


def test_room_validation_errors_surface_with_room_path():
    data = _fixture()
    data["rooms"][ROOM_ID]["zones"] = []
    assert (f"rooms.{ROOM_ID}.zones", "zones_count") in _paths(data)


def test_room_must_reference_an_existing_room_schedule():
    data = _fixture()
    del data["schedules"][SCHEDULE_ID]
    paths = _paths(data)
    assert (f"rooms.{ROOM_ID}.schedule_id", "schedule_ref") in paths
    assert (f"schedules.{SCHEDULE_ID}.room_id", "room_ref") not in paths


def test_room_schedule_must_be_of_kind_room_and_belong_to_the_room():
    data = _fixture()
    data["schedules"][SCHEDULE_ID]["kind"] = "fallback"
    assert (f"rooms.{ROOM_ID}.schedule_id", "schedule_ref") in _paths(data)
    data = _fixture()
    data["schedules"][SCHEDULE_ID]["room_id"] = "00000000-0000-4000-8000-000000000000"
    paths = _paths(data)
    assert (f"rooms.{ROOM_ID}.schedule_id", "schedule_ref") in paths
    assert (f"schedules.{SCHEDULE_ID}.room_id", "room_ref") in paths


def test_fallback_schedule_reference_must_be_kind_fallback():
    data = _fixture()
    data["rooms"][ROOM_ID]["fallback_schedule_id"] = SCHEDULE_ID  # a room schedule
    assert (f"rooms.{ROOM_ID}.fallback_schedule_id", "schedule_ref") in _paths(data)
    data["rooms"][ROOM_ID]["fallback_schedule_id"] = None
    assert (
        validate_store_data(data) == []
    )  # a dangling fallback schedule record is harmless


def test_schedule_days_are_validated_with_sch_rules_and_path():
    data = _fixture()
    data["schedules"][SCHEDULE_ID]["days"]["tue"][1]["start"] = "06:10"
    del data["schedules"][SCHEDULE_ID]["days"]["sun"]
    paths = _paths(data)
    assert (f"schedules.{SCHEDULE_ID}.days.tue.1", "SCH-4") in paths
    assert (f"schedules.{SCHEDULE_ID}.days.sun", "SCH-1") in paths


def test_stored_schedules_may_not_use_copy_shorthand():
    data = _fixture()
    data["schedules"][SCHEDULE_ID]["days"]["tue"] = "copy:mon"
    assert (f"schedules.{SCHEDULE_ID}.days.tue", "SCH-1") in _paths(data)


def test_fallback_schedule_with_off_is_invalid_in_the_store():
    data = _fixture()
    data["schedules"][FALLBACK_ID]["days"]["mon"][0]["target"] = "off"
    assert (f"schedules.{FALLBACK_ID}.days.mon.0", "SCH-6") in _paths(data)


def test_stored_schedules_are_checked_against_hard_bounds_not_current_range():
    """Narrowing temp_max in settings must not make existing schedules unloadable."""
    data = _fixture()
    data["settings"]["general"]["temp_max"] = 20.0  # schedule has 21.0 blocks
    data["settings"]["general"]["boost_temp"] = 20.0
    assert validate_store_data(data) == []
    data["schedules"][SCHEDULE_ID]["days"]["mon"][1]["target"] = 31.0
    assert (f"schedules.{SCHEDULE_ID}.days.mon.1", "SCH-5") in _paths(data)


def test_schedule_fields_and_kind():
    data = _fixture()
    sched = data["schedules"][SCHEDULE_ID]
    sched["kind"] = "weekly"
    sched["revision"] = -2
    sched["updated_at"] = "x"
    sched["deleted_at"] = "x"
    sched["updated_by_user_id"] = 5
    paths = _paths(data)
    for rule_path in (
        (f"schedules.{SCHEDULE_ID}.kind", "choice"),
        (f"schedules.{SCHEDULE_ID}.revision", "type"),
        (f"schedules.{SCHEDULE_ID}.updated_at", "timestamp"),
        (f"schedules.{SCHEDULE_ID}.deleted_at", "timestamp"),
        (f"schedules.{SCHEDULE_ID}.updated_by_user_id", "type"),
    ):
        assert rule_path in paths


def test_schedule_key_must_match_id_and_required_fields():
    data = _fixture()
    data["schedules"]["other"] = copy.deepcopy(data["schedules"][FALLBACK_ID])
    assert ("schedules.other.id", "id") in _paths(data)
    del data["schedules"][FALLBACK_ID]["deleted_at"]
    assert (f"schedules.{FALLBACK_ID}.deleted_at", "missing") in _paths(data)


def test_entity_may_belong_to_one_active_room_only():
    data = seed_data()
    add_room(data, "A", ["climate.shared"])
    add_room(data, "B", ["climate.shared"])
    assert any(rule == "zone_in_use" for _, rule in _paths(data))


def test_archived_room_may_keep_zones_used_elsewhere():
    data = seed_data()
    add_room(data, "A", ["climate.shared"], deleted_at="2026-11-22T12:00:00Z")
    add_room(data, "B", ["climate.shared"])
    assert validate_store_data(data) == []


def test_two_rooms_with_the_same_name_are_invalid_but_archived_duplicates_are_fine():
    data = seed_data()
    add_room(data, "Same", ["climate.a"])
    add_room(data, "same", ["climate.b"])
    assert any(rule == "name_conflict" for _, rule in _paths(data))
    data = seed_data()
    add_room(data, "Same", ["climate.a"], deleted_at="2026-11-22T12:00:00Z")
    add_room(data, "Same", ["climate.b"])
    assert validate_store_data(data) == []


# --- overrides -----------------------------------------------------------------------------------------------


def test_override_must_belong_to_an_existing_room():
    data = _fixture()
    data["overrides"]["00000000-0000-4000-8000-000000000000"] = data["overrides"].pop(
        ROOM_ID
    )
    paths = _paths(data)
    assert any(p.endswith(".room_id") and r == "room_ref" for p, r in paths)


@pytest.mark.parametrize(
    ("source", "sub_source", "ok"),
    [
        ("app", None, True),
        ("entity", None, True),
        ("boost", None, True),
        ("app", "device", False),
        ("external", "device", True),
        ("external", "ha_user", True),
        ("external", "ha_automation", True),
        ("external", None, False),
        ("external", "startup", False),
        ("reconciled", "startup", True),
        ("reconciled", "reconnect", True),
        ("reconciled", "room_created", True),
        ("reconciled", "import", True),
        ("reconciled", "burst", True),
        ("reconciled", "device", False),
        ("reconciled", None, False),
        ("magic", None, False),
    ],
)
def test_override_source_and_sub_source_pairing(source: str, sub_source: Any, ok: bool):
    data = _fixture()
    data["overrides"][ROOM_ID]["source"] = source
    data["overrides"][ROOM_ID]["sub_source"] = sub_source
    assert (validate_store_data(data) == []) is ok


@pytest.mark.parametrize(
    ("target", "ok"),
    [
        (23.0, True),
        (23, True),
        ("off", True),
        ("on", False),
        (None, False),
        (True, False),
    ],
)
def test_override_target(target: Any, ok: bool):
    data = _fixture()
    data["overrides"][ROOM_ID]["target"] = target
    assert (validate_store_data(data) == []) is ok


@pytest.mark.parametrize(
    ("end", "ok"),
    [
        ({"type": "until_next_block", "ends_at": "2026-11-21T21:30:00Z"}, True),
        ({"type": "fixed_duration", "ends_at": "2026-11-21T21:30:00Z"}, True),
        ({"type": "until_resumed", "ends_at": None}, True),
        ({"type": "until_resumed", "ends_at": "2026-11-21T21:30:00Z"}, False),
        ({"type": "until_next_block", "ends_at": None}, False),
        ({"type": "always_revert", "ends_at": None}, False),
        ({"type": "fixed_duration"}, False),
    ],
)
def test_override_end(end: Any, ok: bool):
    data = _fixture()
    data["overrides"][ROOM_ID]["end"] = end
    assert (validate_store_data(data) == []) is ok


def test_override_misc_fields():
    data = _fixture()
    ov = data["overrides"][ROOM_ID]
    ov["suppresses_window_episode"] = "no"
    ov["created_at"] = "x"
    ov["context_id"] = 7
    paths = _paths(data)
    assert (f"overrides.{ROOM_ID}.suppresses_window_episode", "type") in paths
    assert (f"overrides.{ROOM_ID}.created_at", "timestamp") in paths
    assert (f"overrides.{ROOM_ID}.context_id", "type") in paths


# --- zone_state ----------------------------------------------------------------------------------------------------


def test_zone_state_last_cmd_validation():
    data = _fixture()
    entity = "climate.tado_smart_radiator_thermostat_va1234567890"
    zs = data["zone_state"][entity]
    zs["last_cmd"] = {
        "hvac_mode": "cool",
        "target": "hot",
        "at": "x",
        "reason": "because",
    }
    zs["dirty"] = "no"
    zs["consecutive_failures"] = -1
    zs["lease_due_at"] = "soon"
    paths = _paths(data)
    for expected in (
        (f"zone_state.{entity}.last_cmd.hvac_mode", "choice"),
        (f"zone_state.{entity}.last_cmd.target", "type"),
        (f"zone_state.{entity}.last_cmd.at", "timestamp"),
        (f"zone_state.{entity}.last_cmd.reason", "choice"),
        (f"zone_state.{entity}.dirty", "type"),
        (f"zone_state.{entity}.consecutive_failures", "type"),
        (f"zone_state.{entity}.lease_due_at", "timestamp"),
    ):
        assert expected in paths


@pytest.mark.parametrize(
    "reason",
    [
        "transition",
        "override",
        "override_propagate",
        "resume",
        "mode_change",
        "window",
        "lease",
        "lease_nudge",
        "reconcile_write",
        "verify_retry",
        "tado_fallback_reassert",
        "deferred",
    ],
)
def test_every_documented_write_reason_is_accepted(reason: str):
    data = _fixture()
    entity = "climate.tado_smart_radiator_thermostat_va1234567890"
    data["zone_state"][entity]["last_cmd"]["reason"] = reason
    assert validate_store_data(data) == []


def test_zone_state_may_have_null_last_cmd_and_off_command():
    data = _fixture()
    entity = "climate.tado_smart_radiator_thermostat_va1234567890"
    data["zone_state"][entity]["last_cmd"] = None
    assert validate_store_data(data) == []
    data["zone_state"][entity]["last_cmd"] = {
        "hvac_mode": "off",
        "target": None,
        "at": "2026-11-21T18:02:52Z",
        "reason": "transition",
    }
    assert validate_store_data(data) == []


# --- suggestions -----------------------------------------------------------------------------------------------------


def test_suggestions_validation():
    data = _fixture()
    pending = data["suggestions"]["pending"]
    pending[1]["kind"] = "add_to_room"  # area_id null => must be new_room
    pending.append(copy.deepcopy(pending[0]))  # duplicate entity
    data["suggestions"]["ignored"][0]["reason"] = "forever"
    paths = _paths(data)
    assert ("suggestions.pending.1.kind", "choice") in paths
    assert ("suggestions.pending.2.entity_id", "type") in paths
    assert ("suggestions.ignored.0.reason", "choice") in paths


def test_pending_suggestions_are_bounded_to_100():
    data = seed_data()
    data["suggestions"]["pending"] = [
        {
            "id": f"s{i}",
            "entity_id": f"climate.c{i}",
            "area_id": "a",
            "target_room_id": None,
            "kind": "new_room",
            "detected_at": "2026-11-22T10:00:00Z",
            "issue_id": None,
        }
        for i in range(100)
    ]
    assert validate_store_data(data) == []
    data["suggestions"]["pending"].append(
        copy.deepcopy(data["suggestions"]["pending"][0])
    )
    assert ("suggestions.pending", "type") in _paths(data)


def test_validator_never_raises_on_garbage():
    for garbage in (
        {},
        {
            "meta": 1,
            "settings": 2,
            "global": 3,
            "rooms": 4,
            "schedules": 5,
            "overrides": 6,
            "zone_state": 7,
            "suggestions": 8,
            "mirror": None,
        },
        {
            "meta": {},
            "settings": {},
            "global": {},
            "rooms": {"x": 1},
            "schedules": {"y": None},
            "overrides": {"z": []},
            "zone_state": {"q": 3},
            "suggestions": {"pending": [1], "ignored": [None]},
            "mirror": None,
        },
    ):
        assert validate_store_data(garbage)  # a non-empty violation list, no exception
    # and valid-looking data with wrong container types
    data = seed_data()
    data["rooms"] = []
    data["suggestions"] = {"pending": "x", "ignored": "y"}
    assert validate_store_data(data)

    # make_schedule is a valid schedule on its own
    assert validate_store_data(seed_data()) == []
    assert make_schedule("r")["kind"] == "room"
