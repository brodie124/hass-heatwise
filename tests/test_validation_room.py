"""Room validation (04 rooms map; error codes zone_in_use / entity_not_eligible /
name_conflict).

Requirements: FR-103 (UUID identity; name 1-50 characters, unique among active rooms),
FR-104 (1-8 zones, one active room per entity), FR-106 (``primary`` write mode), FR-107
(zone hardware profile), FR-218 (room override policy), FR-110/FR-111 (archived rooms
hold no zones).
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from custom_components.heatwise.validation import (
    is_utc_timestamp,
    is_uuid4,
    validate_room,
)
from tests.harness import make_room, new_uuid


def _room(**overrides: Any) -> dict[str, Any]:
    room = make_room("Living room", ["climate.a", "climate.b"])
    room.update(overrides)
    return room


def _fields(violations) -> set[tuple[str, str]]:
    return {(v["field"], v["rule"]) for v in violations}


def test_valid_room():
    assert validate_room(_room()) == []


def test_valid_room_with_everything_filled_in():
    room = _room(
        area_id="living_room",
        sensors={
            "temperature": "sensor.t",
            "humidity": "sensor.h",
            "window_contacts": ["binary_sensor.w1", "binary_sensor.w2"],
        },
        away_temp=16.5,
        override_policy={"type": "fixed_duration", "duration_min": 90},
        zone_write_mode="primary",
        primary_zone="climate.b",
        fallback_schedule_id=new_uuid(),
        preheat_level="eco",
        preheat_enabled=True,
    )
    assert validate_room(room) == []


def test_non_mapping_and_missing_fields():
    assert validate_room(None) == [
        {"field": "", "rule": "type", "code": "invalid_format"}
    ]
    room = _room()
    del room["zones"]
    del room["sensors"]
    assert _fields(validate_room(room)) == {
        ("zones", "missing"),
        ("sensors", "missing"),
    }


# --- name ----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "ok"),
    [
        ("A", True),
        ("x" * 50, True),
        ("x" * 51, False),
        ("", False),
        ("   ", False),
        ("  A  ", True),
        (" " + "x" * 50 + " ", True),
        (5, False),
        (None, False),
    ],
)
def test_name_length_is_1_to_50_after_trimming(name: Any, ok: bool):
    violations = validate_room(_room(name=name))
    assert (violations == []) is ok
    if not ok:
        assert ("name", "name_length") in _fields(violations)


def test_name_unique_case_insensitively_among_active_rooms():
    other = make_room("Living Room", ["climate.x"])
    violations = validate_room(_room(), other_rooms=[other])
    assert violations == [
        {"field": "name", "rule": "name_conflict", "code": "name_conflict"}
    ]
    assert (
        validate_room(_room(name="  living ROOM "), other_rooms=[other])[0]["code"]
        == "name_conflict"
    )


def test_name_conflict_ignores_archived_and_self():
    archived = make_room(
        "Living room", ["climate.x"], deleted_at="2026-11-22T12:00:00Z"
    )
    me = _room()
    assert validate_room(me, other_rooms=[archived]) == []
    assert (
        validate_room(me, other_rooms=[me]) == []
    )  # a room does not conflict with itself
    # an archived room itself never conflicts
    other = make_room("Living room", ["climate.y"])
    assert (
        validate_room(_room(deleted_at="2026-11-22T12:00:00Z"), other_rooms=[other])
        == []
    )


# --- zones ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("count", [1, 2, 8])
def test_enabled_room_accepts_1_to_8_zones(count: int):
    room = make_room("R", [f"climate.z{i}" for i in range(count)])
    assert validate_room(room) == []


@pytest.mark.parametrize("count", [0, 9, 12])
def test_enabled_room_rejects_0_or_more_than_8_zones(count: int):
    room = make_room("R", [f"climate.z{i}" for i in range(count)])
    assert validate_room(room) == [
        {"field": "zones", "rule": "zones_count", "code": "invalid_format"}
    ]


def test_disabled_or_archived_room_may_have_no_zones_but_not_more_than_8():
    assert validate_room(make_room("R", [], enabled=False)) == []
    assert validate_room(make_room("R", [], deleted_at="2026-11-22T12:00:00Z")) == []
    assert ("zones", "zones_count") in _fields(
        validate_room(
            make_room("R", [f"climate.z{i}" for i in range(9)], enabled=False)
        )
    )


@pytest.mark.parametrize("entity", ["sensor.x", "light.x", "climate", "", None, 5])
def test_zone_entity_must_be_a_climate_entity(entity: Any):
    room = _room()
    room["zones"][0]["entity_id"] = entity
    violations = validate_room(room)
    assert violations == [
        {"field": "zones", "rule": "zone_entity", "code": "entity_not_eligible"}
    ]


def test_zone_owned_by_heatwise_is_not_eligible():
    violations = validate_room(_room(), owned_entity_ids=["climate.a"])
    assert violations == [
        {"field": "zones", "rule": "zone_entity", "code": "entity_not_eligible"}
    ]


def test_zone_listed_twice_in_one_room():
    room = make_room("R", ["climate.a", "climate.a"])
    assert ("zones", "zone_duplicate") in _fields(validate_room(room))


def test_zone_may_belong_to_only_one_active_room():
    other = make_room("Other", ["climate.b", "climate.q"])
    violations = validate_room(_room(), other_rooms=[other])
    assert violations == [
        {"field": "zones", "rule": "zone_in_use", "code": "zone_in_use"}
    ]
    # an archived room does not hold its zones
    archived = make_room("Other", ["climate.b"], deleted_at="2026-11-22T12:00:00Z")
    assert validate_room(_room(), other_rooms=[archived]) == []


def test_zone_profile_must_be_known():
    room = _room()
    room["zones"][1]["profile"] = "zigbee"
    assert _fields(validate_room(room)) == {("zones", "zone_profile")}
    room["zones"][1]["profile"] = "tado_homekit"
    assert validate_room(room) == []


def test_zones_must_be_a_list_of_mappings():
    room = _room()
    room["zones"] = "climate.a"
    assert _fields(validate_room(room)) == {("zones", "type")}
    room["zones"] = ["climate.a"]
    assert ("zones", "type") in _fields(validate_room(room))


# --- write mode / primary zone -------------------------------------------------------------------------


def test_primary_write_mode_requires_a_primary_zone_among_the_zones():
    assert (
        validate_room(_room(zone_write_mode="primary", primary_zone="climate.a")) == []
    )
    for primary in (None, "climate.zzz", 5):
        violations = validate_room(
            _room(zone_write_mode="primary", primary_zone=primary)
        )
        assert ("primary_zone", "primary_zone") in _fields(violations)


def test_all_write_mode_ignores_a_null_primary_zone_and_unknown_modes_fail():
    assert validate_room(_room(zone_write_mode="all", primary_zone=None)) == []
    assert ("zone_write_mode", "choice") in _fields(
        validate_room(_room(zone_write_mode="some"))
    )


# --- sensors -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("sensors", "ok"),
    [
        ({"temperature": None, "humidity": None, "window_contacts": []}, True),
        (
            {
                "temperature": "sensor.t",
                "humidity": "sensor.h",
                "window_contacts": ["binary_sensor.w"],
            },
            True,
        ),
        ({"temperature": "climate.t", "humidity": None, "window_contacts": []}, False),
        (
            {"temperature": None, "humidity": "binary_sensor.h", "window_contacts": []},
            False,
        ),
        (
            {"temperature": None, "humidity": None, "window_contacts": ["sensor.w"]},
            False,
        ),
        (
            {
                "temperature": None,
                "humidity": None,
                "window_contacts": ["binary_sensor.w", "binary_sensor.w"],
            },
            False,
        ),
        (
            {
                "temperature": None,
                "humidity": None,
                "window_contacts": [f"binary_sensor.w{i}" for i in range(10)],
            },
            True,
        ),
        (
            {
                "temperature": None,
                "humidity": None,
                "window_contacts": [f"binary_sensor.w{i}" for i in range(11)],
            },
            False,
        ),
        ({"temperature": None, "humidity": None}, False),
        (None, False),
    ],
)
def test_sensors(sensors: Any, ok: bool):
    assert (validate_room(_room(sensors=sensors)) == []) is ok


# --- policy, away, flags, bookkeeping ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("policy", "ok"),
    [
        ({"type": "until_next_block", "duration_min": None}, True),
        ({"type": "fixed_duration", "duration_min": 15}, True),
        ({"type": "fixed_duration", "duration_min": None}, False),
        ({"type": "until_resumed", "duration_min": None}, True),
        ({"type": "always_revert", "duration_min": None}, False),
        (None, True),  # FR-218: null = use household default
    ],
)
def test_room_override_policy(policy: Any, ok: bool):
    assert (validate_room(_room(override_policy=policy)) == []) is ok


@pytest.mark.parametrize(
    ("away", "ok"),
    [
        (None, True),
        (16.0, True),
        (5.0, True),
        (25.0, True),
        (16.3, False),
        (4.5, False),
        (25.5, False),
        ("16", False),
    ],
)
def test_away_temp(away: Any, ok: bool):
    room = _room(away_temp=away)
    assert (validate_room(room, temp_min=5.0, temp_max=25.0) == []) is ok


def test_away_temp_uses_given_range():
    assert (
        validate_room(_room(away_temp=23.0), temp_min=5.0, temp_max=22.0)[0]["field"]
        == "away_temp"
    )


@pytest.mark.parametrize(
    "field", ["presence_enabled", "window_enabled", "preheat_enabled", "enabled"]
)
def test_booleans(field: str):
    assert (field, "type") in _fields(validate_room(_room(**{field: "yes"})))


def test_preheat_level_enum():
    for level in ("eco", "balance", "comfort"):
        assert validate_room(_room(preheat_level=level)) == []
    assert ("preheat_level", "choice") in _fields(
        validate_room(_room(preheat_level="max"))
    )


def test_identity_and_bookkeeping_fields():
    assert ("id", "id") in _fields(
        validate_room(_room(room_id="not-a-uuid", id="not-a-uuid"))
    )
    assert ("schedule_id", "schedule_id") in _fields(
        validate_room(_room(schedule_id="x"))
    )
    assert ("fallback_schedule_id", "schedule_id") in _fields(
        validate_room(_room(fallback_schedule_id="x"))
    )
    assert ("revision", "type") in _fields(validate_room(_room(revision=-1)))
    assert ("sort_order", "type") in _fields(validate_room(_room(sort_order="0")))
    assert ("created_at", "timestamp") in _fields(
        validate_room(_room(created_at="2026-11-22"))
    )
    assert ("deleted_at", "timestamp") in _fields(
        validate_room(_room(deleted_at="yesterday"))
    )
    assert ("area_id", "type") in _fields(validate_room(_room(area_id=7)))


def test_validate_room_does_not_mutate_input():
    room = _room()
    before = copy.deepcopy(room)
    validate_room(room, other_rooms=[make_room("X", ["climate.a"])])
    assert room == before


def test_uuid_and_timestamp_helpers():
    assert is_uuid4(new_uuid())
    assert not is_uuid4(new_uuid().upper())
    assert not is_uuid4("3b0f6c1e-5a2d-1f7e-9c11-8d2b7a4e6f10")  # version 1
    assert not is_uuid4(None)
    assert is_utc_timestamp("2026-11-21T09:00:00Z")
    assert is_utc_timestamp("2026-11-21T09:00:00.123Z")
    assert not is_utc_timestamp("2026-11-21T09:00:00+00:00")
    assert not is_utc_timestamp(None)
