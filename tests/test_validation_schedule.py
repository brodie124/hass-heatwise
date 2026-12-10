"""Schedule validation SCH-1..SCH-7 (09 Schedule model; 04 ``invalid_schedule`` with
``data.violations[] = {day, index, rule}``).

Requirements: FR-201 (weekly blocks covering 00:00-24:00), FR-202 (reject with
``invalid_schedule`` unless SCH-1..SCH-7 hold), FR-203 (Off targets), FR-226 (a fallback
schedule never contains Off).
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from custom_components.heatwise.validation import (
    expand_week,
    is_on_step,
    parse_hhmm,
    validate_schedule,
)
from tests.harness import default_days

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


def _week(day_blocks: list[dict[str, Any]] | None = None, **per_day) -> dict[str, Any]:
    week = default_days()
    if day_blocks is not None:
        week["mon"] = day_blocks
    week.update(per_day)
    return week


def test_valid_default_week():
    assert validate_schedule(default_days()) == []


def test_valid_week_with_off_blocks_and_single_block_days():
    week = _week(
        [{"start": "00:00", "target": "off"}, {"start": "23:45", "target": 21.5}],
        tue=[{"start": "00:00", "target": 17.0}],
    )
    assert validate_schedule(week) == []


# --- SCH-1 -------------------------------------------------------------------------------------


@pytest.mark.parametrize("missing", DAYS)
def test_sch1_every_day_must_be_present(missing: str):
    week = default_days()
    del week[missing]
    assert validate_schedule(week) == [{"day": missing, "index": None, "rule": "SCH-1"}]


def test_sch1_empty_day_and_non_list_day():
    assert validate_schedule(_week([])) == [
        {"day": "mon", "index": None, "rule": "SCH-1"}
    ]
    assert validate_schedule(_week(tue="x"))[0] == {
        "day": "tue",
        "index": None,
        "rule": "SCH-1",
    }
    assert validate_schedule(_week(wed=None))[0]["rule"] == "SCH-1"


def test_sch1_at_most_24_blocks_per_day():
    def blocks(n: int) -> list[dict[str, Any]]:
        return [{"start": f"{i:02d}:00", "target": 17.0 + (i % 2)} for i in range(n)]

    assert validate_schedule(_week(blocks(24))) == []
    assert validate_schedule(
        _week([*blocks(24), {"start": "23:15", "target": 18.0}])
    ) == [{"day": "mon", "index": None, "rule": "SCH-1"}]


def test_sch1_unknown_day_key_and_non_mapping():
    week = default_days()
    week["funday"] = week["mon"]
    assert validate_schedule(week) == [
        {"day": "funday", "index": None, "rule": "SCH-1"}
    ]
    assert validate_schedule(None) == [{"day": "*", "index": None, "rule": "SCH-1"}]
    assert validate_schedule([]) == [{"day": "*", "index": None, "rule": "SCH-1"}]


# --- SCH-2 -------------------------------------------------------------------------------------


@pytest.mark.parametrize("first", ["00:15", "06:30", "23:45"])
def test_sch2_first_block_must_start_at_midnight(first: str):
    week = _week([{"start": first, "target": 17.0}])
    assert validate_schedule(week) == [{"day": "mon", "index": 0, "rule": "SCH-2"}]


# --- SCH-3 -------------------------------------------------------------------------------------


def test_sch3_starts_strictly_increasing():
    equal = _week(
        [
            {"start": "00:00", "target": 17.0},
            {"start": "06:00", "target": 20.0},
            {"start": "06:00", "target": 21.0},
        ]
    )
    assert validate_schedule(equal) == [{"day": "mon", "index": 2, "rule": "SCH-3"}]
    decreasing = _week(
        [
            {"start": "00:00", "target": 17.0},
            {"start": "07:00", "target": 20.0},
            {"start": "06:45", "target": 21.0},
        ]
    )
    assert validate_schedule(decreasing) == [
        {"day": "mon", "index": 2, "rule": "SCH-3"}
    ]
    duplicate_midnight = _week(
        [{"start": "00:00", "target": 17.0}, {"start": "00:00", "target": 18.0}]
    )
    assert validate_schedule(duplicate_midnight) == [
        {"day": "mon", "index": 1, "rule": "SCH-3"}
    ]


# --- SCH-4 -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "start",
    [
        "06:10",
        "06:01",
        "06:59",
        "6:30",
        "0630",
        "24:00",
        "07:60",
        "",
        "ab:cd",
        None,
        630,
        "06:30:00",
    ],
)
def test_sch4_start_must_be_hhmm_on_the_15_minute_grid(start: Any):
    week = _week([{"start": "00:00", "target": 17.0}, {"start": start, "target": 20.0}])
    assert validate_schedule(week) == [{"day": "mon", "index": 1, "rule": "SCH-4"}]


@pytest.mark.parametrize("start", ["00:15", "06:30", "12:45", "23:45", "01:00"])
def test_sch4_grid_starts_are_accepted(start: str):
    week = _week([{"start": "00:00", "target": 17.0}, {"start": start, "target": 20.0}])
    assert validate_schedule(week) == []


def test_sch4_missing_start_key_and_non_mapping_block():
    assert validate_schedule(_week([{"target": 17.0}]))[0] == {
        "day": "mon",
        "index": 0,
        "rule": "SCH-4",
    }
    assert {"day": "mon", "index": 0, "rule": "SCH-4"} in validate_schedule(
        _week(["x"])
    )


# --- SCH-5 / SCH-6 ---------------------------------------------------------------------------------


@pytest.mark.parametrize("target", [5.0, 5.5, 17.0, 24.5, 25.0])
def test_sch5_targets_on_the_half_degree_step_in_range(target: float):
    assert validate_schedule(_week([{"start": "00:00", "target": target}])) == []


@pytest.mark.parametrize("target", [4.5, 25.5, 17.3, 17.25, 20.1, -1.0, 100.0])
def test_sch5_off_step_or_out_of_range(target: float):
    week = _week([{"start": "00:00", "target": target}])
    assert validate_schedule(week, temp_min=5.0, temp_max=25.0) == [
        {"day": "mon", "index": 0, "rule": "SCH-5"}
    ]


def test_sch5_range_follows_temp_min_and_max():
    week = _week([{"start": "00:00", "target": 22.5}])
    assert validate_schedule(week, temp_min=5.0, temp_max=22.0)[0]["rule"] == "SCH-5"
    assert validate_schedule(week, temp_min=5.0, temp_max=22.5) == []
    low = _week([{"start": "00:00", "target": 8.0}])
    assert validate_schedule(low, temp_min=10.0, temp_max=25.0)[0]["rule"] == "SCH-5"


@pytest.mark.parametrize(
    "target", ["on", "OFF", "Off", "", "17", None, True, [17.0], {"t": 1}, float("nan")]
)
def test_sch6_target_is_numeric_or_the_string_off(target: Any):
    assert validate_schedule(_week([{"start": "00:00", "target": target}])) == [
        {"day": "mon", "index": 0, "rule": "SCH-6"}
    ]


def test_sch6_missing_target_key():
    assert validate_schedule(_week([{"start": "00:00"}])) == [
        {"day": "mon", "index": 0, "rule": "SCH-6"}
    ]


# --- SCH-7 -------------------------------------------------------------------------------------


def test_sch7_adjacent_equal_targets_are_allowed_and_kept_as_given():
    week = _week(
        [
            {"start": "00:00", "target": 17.0},
            {"start": "06:00", "target": 17.0},
            {"start": "06:15", "target": "off"},
            {"start": "06:30", "target": "off"},
        ]
    )
    before = copy.deepcopy(week)
    assert validate_schedule(week) == []
    assert week == before  # validation never rewrites or merges blocks


# --- several violations at once -----------------------------------------------------------------


def test_all_violations_are_reported_in_day_then_index_order():
    week = default_days()
    week["mon"] = [
        {"start": "00:15", "target": 17.3},
        {"start": "06:10", "target": "x"},
    ]
    del week["sun"]
    assert validate_schedule(week) == [
        {"day": "mon", "index": 0, "rule": "SCH-2"},
        {"day": "mon", "index": 0, "rule": "SCH-5"},
        {"day": "mon", "index": 1, "rule": "SCH-4"},
        {"day": "mon", "index": 1, "rule": "SCH-6"},
        {"day": "sun", "index": None, "rule": "SCH-1"},
    ]


# --- fallback schedules (04 schedules map) ----------------------------------------------------------


def test_fallback_schedule_rejects_off_targets():
    week = _week(
        [{"start": "00:00", "target": "off"}, {"start": "07:00", "target": 19.0}]
    )
    assert validate_schedule(week) == []  # fine for a room schedule
    assert validate_schedule(week, kind="fallback") == [
        {"day": "mon", "index": 0, "rule": "SCH-6"}
    ]
    numeric = _week(
        [{"start": "00:00", "target": 10.0}, {"start": "07:00", "target": 19.0}]
    )
    assert validate_schedule(numeric, kind="fallback") == []


# --- copy shorthand ----------------------------------------------------------------------------------


def test_copy_shorthand_expands_when_allowed():
    week = {
        "mon": [{"start": "00:00", "target": 17.0}, {"start": "07:00", "target": 20.0}]
    }
    for day in DAYS[1:]:
        week[day] = "copy:mon"
    expanded, violations = expand_week(week)
    assert violations == []
    assert all(expanded[d] == week["mon"] for d in DAYS)
    assert expanded["tue"] is not expanded["mon"]  # independent copies
    assert validate_schedule(week, allow_copy=True) == []
    # stored schedules are fully expanded: the shorthand is not valid there
    assert validate_schedule(week) != []


def test_copy_shorthand_unresolvable_references():
    week = default_days()
    week["tue"] = "copy:funday"
    week["wed"] = "copy:thu"
    week["thu"] = "copy:fri"  # copy of a copy is not resolved
    week["fri"] = "copy:mon"
    expanded, violations = expand_week(week)
    assert {v["day"] for v in violations} == {"tue", "wed", "thu"}
    assert all(v["rule"] == "SCH-1" and v["index"] is None for v in violations)
    assert validate_schedule(week, allow_copy=True) == violations
    assert expanded["fri"] == week["mon"]


def test_expand_week_on_garbage():
    assert expand_week(None) == ({}, [{"day": "*", "index": None, "rule": "SCH-1"}])


# --- helpers ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "minutes"),
    [
        ("00:00", 0),
        ("06:30", 390),
        ("23:59", 1439),
        ("24:00", None),
        ("1:00", None),
        (None, None),
    ],
)
def test_parse_hhmm(text: Any, minutes: int | None):
    assert parse_hhmm(text) == minutes


@pytest.mark.parametrize(
    ("value", "ok"),
    [
        (17.0, True),
        (17.5, True),
        (17.25, False),
        (20.1, False),
        (0.1 + 0.4, True),
        (5, True),
    ],
)
def test_is_on_step(value: float, ok: bool):
    assert is_on_step(value) is ok


# --- SCH-8: respect_presence ---------------------------------------------------------


@pytest.mark.parametrize("flag", [True, False])
def test_sch8_respect_presence_bool_is_accepted(flag: bool):
    blocks = [
        {"start": "00:00", "target": 17.0, "respect_presence": flag},
        {"start": "06:00", "target": "off", "respect_presence": flag},
    ]
    assert validate_schedule(_week(blocks)) == []


def test_sch8_missing_respect_presence_is_accepted():
    assert validate_schedule(_week([{"start": "00:00", "target": 17.0}])) == []


@pytest.mark.parametrize("flag", [None, 0, 1, "false", "true", 1.0, [], {}])
def test_sch8_non_bool_respect_presence_is_rejected(flag: Any):
    blocks = [
        {"start": "00:00", "target": 17.0},
        {"start": "06:00", "target": 20.0, "respect_presence": flag},
    ]
    assert validate_schedule(_week(blocks)) == [
        {"day": "mon", "index": 1, "rule": "SCH-8"}
    ]
