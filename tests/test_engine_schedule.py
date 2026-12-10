"""Schedule lookup (09 § Schedule model, § Scheduled target lookup, § Time zone and DST).

Requirements: FR-201 (weekly schedule), FR-203 (Off blocks), FR-204 (local starts, DST),
FR-205 (copy days), FR-206 (expected revision), FR-212 (next target-changing boundary),
FR-224/FR-226 (fallback schedule lookup for the TF recognizer).
"""

from __future__ import annotations

import copy
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from custom_components.heatwise.const import (
    OFF,
    WEEKDAYS,
    LeaseMode,
    OffStrategy,
    ScheduleKind,
    ZoneProfile,
)
from custom_components.heatwise.engine.schedule import (
    ScheduleBook,
    copied_schedule,
    copy_days,
    next_local_midnight,
    off_uses_frost_setpoint,
    resolve_local,
    revision_matches,
    same_target,
)
from custom_components.heatwise.engine.types import ScheduledChange, ScheduleLookup
from custom_components.heatwise.validation import validate_schedule
from tests.harness import FakeClock, add_room, default_days, make_schedule, seed_data

AMS = ZoneInfo("Europe/Amsterdam")


def utc(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=UTC)


def week(**days: list[tuple[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Return a valid week: every day = night/day/night, with per-day overrides."""
    result = default_days()
    for day, blocks in days.items():
        result[day] = [{"start": s, "target": t} for s, t in blocks]  # type: ignore[index]
    return result  # type: ignore[return-value]


def build(
    days: dict[str, Any] | None = None,
    *,
    fallback: dict[str, Any] | None = None,
    time_zone: str = "Europe/Amsterdam",
) -> tuple[ScheduleBook, str, Any]:
    """Return ``(book, room_id, data)`` for a room with the given schedule(s)."""
    data = seed_data()
    room = add_room(data, "Living", ["climate.living"], days=days)
    if fallback is not None:
        fb = make_schedule(room["id"], kind="fallback", days=fallback)  # type: ignore[arg-type]
        data["schedules"][fb["id"]] = fb
        room["fallback_schedule_id"] = fb["id"]
    book = ScheduleBook.from_data(data, FakeClock(time_zone=time_zone))
    return book, room["id"], data


# --- conformance -----------------------------------------------------------------------


def test_conforms_to_schedule_lookup_protocol():
    book, _, _ = build()
    assert isinstance(book, ScheduleLookup)


# --- lookup (FR-201) -------------------------------------------------------------------


def test_scheduled_target_uses_local_time_and_last_block_start_le_t():
    """FR-201/FR-204: Sunday 2026-11-22, Amsterdam = UTC+1; 06:30 is inclusive."""
    book, room, _ = build()
    assert book.scheduled_target(room, utc(2026, 11, 22, 4, 0)) == 17.0  # 05:00 local
    assert book.scheduled_target(room, utc(2026, 11, 22, 5, 29, 59)) == 17.0  # 06:29:59
    assert book.scheduled_target(room, utc(2026, 11, 22, 5, 30)) == 20.0  # 06:30:00
    assert book.scheduled_target(room, utc(2026, 11, 22, 12, 0)) == 20.0
    assert book.scheduled_target(room, utc(2026, 11, 22, 21, 30)) == 17.0  # 22:30 local


def test_scheduled_target_picks_the_weekday_of_the_local_date():
    """FR-204: 23:30 UTC on Saturday is already Sunday 00:30 in Amsterdam."""
    days = week(sat=[("00:00", 15.0)], sun=[("00:00", 21.0)])
    book, room, _ = build(days)
    assert book.scheduled_target(room, utc(2026, 11, 21, 22, 59)) == 15.0  # Sat 23:59
    assert book.scheduled_target(room, utc(2026, 11, 21, 23, 0)) == 21.0  # Sun 00:00


def test_unknown_or_archived_room_has_no_schedule():
    book, room, data = build()
    assert book.scheduled_target("nope", utc(2026, 11, 22, 12)) is None
    data["rooms"][room]["deleted_at"] = "2026-11-22T10:00:00Z"
    assert book.scheduled_target(room, utc(2026, 11, 22, 12)) is None
    assert book.next_target_change(room, utc(2026, 11, 22, 12)) is None
    assert not book.boundary_within(room, utc(2026, 11, 22, 5, 30), 60)


def test_follows_a_replaced_store_object():
    """``from_runtime`` style: a callable data source is read on every call."""
    book, room, data = build()
    holder = {"data": data}
    live = ScheduleBook(lambda: holder["data"], FakeClock())
    assert live.scheduled_target(room, utc(2026, 11, 22, 12)) == 20.0
    other = seed_data()
    holder["data"] = other
    assert live.scheduled_target(room, utc(2026, 11, 22, 12)) is None
    assert book.scheduled_target(room, utc(2026, 11, 22, 12)) == 20.0


# --- midnight wrap and next change (FR-212) --------------------------------------------


def test_midnight_boundary_counts_only_when_the_target_changes():
    """09: a block transition at midnight happens only if the next day's first target differs."""
    # Sunday ends at 17 (default) and Monday starts at 17: no change at midnight.
    book, room, _ = build()
    change = book.next_target_change(room, utc(2026, 11, 22, 22, 30))  # Sun 23:30
    assert change == ScheduledChange(
        at=utc(2026, 11, 23, 5, 30), target=20.0
    )  # Mon 06:30

    # Monday starts at 19 instead: the midnight boundary changes the target.
    days = week(mon=[("00:00", 19.0), ("06:30", 20.0)])
    book, room, _ = build(days)
    change = book.next_target_change(room, utc(2026, 11, 22, 22, 30))
    assert change == ScheduledChange(at=utc(2026, 11, 22, 23, 0), target=19.0)


def test_next_target_change_merges_adjacent_equal_blocks_sch7():
    days = week(sun=[("00:00", 17.0), ("03:00", 17.0), ("06:30", 20.0)])
    book, room, _ = build(days)
    change = book.next_target_change(room, utc(2026, 11, 21, 23, 30))  # Sun 00:30
    assert change == ScheduledChange(at=utc(2026, 11, 22, 5, 30), target=20.0)


def test_next_target_change_is_strictly_after_t_and_none_for_constant_week():
    book, room, _ = build()
    boundary = utc(2026, 11, 22, 5, 30)  # Sun 06:30 local
    change = book.next_target_change(room, boundary)
    assert change is not None
    assert change.at == utc(2026, 11, 22, 21, 30)  # 22:30 local
    const = {d: [{"start": "00:00", "target": 18.0}] for d in WEEKDAYS}
    book, room, _ = build(const)
    assert book.next_target_change(room, boundary) is None


def test_next_target_change_looks_up_to_seven_days_ahead():
    """Only Saturday differs: found from Sunday, since it lies within 7 days."""
    const = {d: [{"start": "00:00", "target": 18.0}] for d in WEEKDAYS}
    const["sat"] = [
        {"start": "00:00", "target": 18.0},
        {"start": "10:00", "target": 21.0},
    ]
    book, room, _ = build(const)
    change = book.next_target_change(room, utc(2026, 11, 22, 12))  # Sun
    assert change == ScheduledChange(at=utc(2026, 11, 28, 9, 0), target=21.0)


# --- Off blocks (FR-203) ---------------------------------------------------------------


def test_off_blocks_are_returned_as_off_and_change_detection_handles_them():
    days = week(sun=[("00:00", OFF), ("07:00", 20.0), ("22:00", OFF)])
    book, room, _ = build(days)
    assert book.scheduled_target(room, utc(2026, 11, 22, 1)) == OFF  # 02:00
    assert book.scheduled_target(room, utc(2026, 11, 22, 8)) == 20.0
    change = book.next_target_change(room, utc(2026, 11, 22, 1))
    assert change == ScheduledChange(at=utc(2026, 11, 22, 6), target=20.0)
    change = book.next_target_change(room, utc(2026, 11, 22, 8))
    assert change == ScheduledChange(at=utc(2026, 11, 22, 21), target=OFF)


def test_same_target_helper():
    assert same_target(OFF, OFF)
    assert same_target(20, 20.0)
    assert not same_target(OFF, 20.0)
    assert not same_target(None, 20.0)
    assert same_target(None, None)


@pytest.mark.parametrize(
    ("general", "lease", "profile", "expected"),
    [
        (
            {"off_strategy": OffStrategy.HVAC_OFF},
            LeaseMode.RENEW_SAME,
            ZoneProfile.TADO_HOMEKIT,
            False,
        ),
        (
            {"off_strategy": OffStrategy.FROST_SETPOINT},
            LeaseMode.RENEW_SAME,
            ZoneProfile.GENERIC,
            True,
        ),
        (
            {"off_strategy": OffStrategy.HVAC_OFF},
            LeaseMode.RENEW_NUDGE,
            ZoneProfile.TADO_HOMEKIT,
            True,
        ),
        (
            {"off_strategy": OffStrategy.HVAC_OFF},
            LeaseMode.RENEW_NUDGE,
            ZoneProfile.GENERIC,
            False,
        ),
    ],
)
def test_off_representation_follows_09_terms(general, lease, profile, expected):
    """FR-203/FR-241: frost setpoint by strategy, or for nudged Tado zones."""
    settings = {
        "general": {k: v.value for k, v in general.items()},
        "lease": {"mode": lease.value},
    }
    assert off_uses_frost_setpoint(settings, profile) is expected


# --- DST (FR-204) ----------------------------------------------------------------------


def test_spring_forward_boundary_in_gap_takes_effect_at_first_valid_instant():
    """2026-03-29: 02:00-03:00 does not exist. A 02:30 block starts at 03:00 CEST."""
    days = week(sun=[("00:00", 16.0), ("02:30", 21.0), ("04:00", 18.0)])
    book, room, _ = build(days)
    gap_end = utc(2026, 3, 29, 1, 0)  # 03:00 CEST
    assert book.scheduled_target(room, gap_end - timedelta(seconds=1)) == 16.0
    assert book.scheduled_target(room, gap_end) == 21.0
    change = book.next_target_change(room, utc(2026, 3, 29, 0, 30))
    assert change == ScheduledChange(at=gap_end, target=21.0)


def test_spring_forward_only_the_last_boundary_in_the_gap_applies():
    days = week(
        sun=[("00:00", 16.0), ("02:00", 19.0), ("02:15", 20.0), ("02:45", 22.0)]
    )
    book, room, _ = build(days)
    gap_end = utc(2026, 3, 29, 1, 0)
    assert book.scheduled_target(room, gap_end - timedelta(seconds=1)) == 16.0
    assert book.scheduled_target(room, gap_end) == 22.0
    # 19 and 20 never apply: the next change from before the gap is straight to 22.
    assert book.next_target_change(room, utc(2026, 3, 29, 0, 30)) == ScheduledChange(
        at=gap_end, target=22.0
    )


def test_spring_forward_block_at_03_00_wins_over_gap_blocks():
    days = week(sun=[("00:00", 16.0), ("02:30", 21.0), ("03:00", 23.0)])
    book, room, _ = build(days)
    assert book.scheduled_target(room, utc(2026, 3, 29, 1, 0)) == 23.0


def test_fall_back_boundary_in_repeated_hour_fires_once_at_first_occurrence():
    """2026-10-25: 02:00-03:00 occurs twice; 02:30 starts at its first occurrence."""
    days = week(sun=[("00:00", 16.0), ("02:30", 21.0), ("04:00", 18.0)])
    book, room, _ = build(days)
    first = utc(2026, 10, 25, 0, 30)  # 02:30 CEST (+2)
    second = utc(2026, 10, 25, 1, 30)  # 02:30 CET (+1)
    assert book.scheduled_target(room, first - timedelta(seconds=1)) == 16.0
    assert book.scheduled_target(room, first) == 21.0
    assert book.scheduled_target(room, second) == 21.0
    # Only one change between the two occurrences: next from `first` is 04:00 CET.
    assert book.next_target_change(room, first) == ScheduledChange(
        at=utc(2026, 10, 25, 3, 0), target=18.0
    )
    assert book.boundary_within(room, first, 1)
    assert not book.boundary_within(room, second, 1)


def test_fall_back_block_before_and_in_repeated_hour_keeps_order():
    days = week(
        sun=[("00:00", 16.0), ("02:00", 19.0), ("02:45", 20.0), ("03:00", 22.0)]
    )
    book, room, _ = build(days)
    assert book.scheduled_target(room, utc(2026, 10, 25, 0, 0)) == 19.0  # 02:00 CEST
    assert book.scheduled_target(room, utc(2026, 10, 25, 0, 45)) == 20.0  # 02:45 CEST
    # 03:00 CET is 02:00Z; the repeated 02:30 CET (01:30Z) shows no extra change.
    assert book.scheduled_target(room, utc(2026, 10, 25, 1, 59)) == 20.0
    assert book.scheduled_target(room, utc(2026, 10, 25, 2, 0)) == 22.0


def test_gap_at_midnight_first_block_starts_at_gap_end():
    """Asia/Beirut 2026-03-29: 00:00 does not exist; the first block starts at 01:00."""
    days = week(sun=[("00:00", 16.0), ("06:00", 20.0)], sat=[("00:00", 14.0)])
    book, room, _ = build(days, time_zone="Asia/Beirut")
    gap_end = utc(2026, 3, 28, 22, 0)  # 01:00 EEST
    assert book.scheduled_target(room, gap_end - timedelta(seconds=1)) == 14.0
    assert book.scheduled_target(room, gap_end) == 16.0


def test_resolve_local_and_next_local_midnight_across_dst():
    assert resolve_local(datetime(2026, 3, 29, 2, 30), AMS) == utc(2026, 3, 29, 1, 0)
    assert resolve_local(datetime(2026, 3, 29, 1, 59), AMS) == utc(2026, 3, 29, 0, 59)
    assert resolve_local(datetime(2026, 10, 25, 2, 30), AMS) == utc(2026, 10, 25, 0, 30)
    assert resolve_local(datetime(2026, 11, 22, 12, 0), AMS) == utc(2026, 11, 22, 11, 0)
    # Midnight after Saturday evening before spring forward: 00:00 CET = 23:00Z.
    assert next_local_midnight(utc(2026, 3, 28, 22, 0), AMS) == utc(2026, 3, 28, 23, 0)
    # Midnight at the end of the 25 h fall-back day = 23:00Z the same day.
    assert next_local_midnight(utc(2026, 10, 25, 12, 0), AMS) == utc(
        2026, 10, 25, 23, 0
    )


# --- boundary_within (TF-2 timing) -----------------------------------------------------


def test_boundary_within_tolerance_both_sides_and_midnight():
    book, room, _ = build()
    boundary = utc(2026, 11, 22, 5, 30)  # 06:30 local
    assert book.boundary_within(room, boundary, 0)
    assert book.boundary_within(room, boundary + timedelta(seconds=300), 300)
    assert book.boundary_within(room, boundary - timedelta(seconds=300), 300)
    assert not book.boundary_within(room, boundary + timedelta(seconds=301), 300)
    # Midnight (first block of Monday) counts although the target does not change.
    assert book.boundary_within(room, utc(2026, 11, 22, 23, 2), 300)
    assert not book.boundary_within(room, utc(2026, 11, 22, 13), 300)


def test_boundary_within_counts_every_block_start_even_without_target_change():
    days = week(sun=[("00:00", 17.0), ("12:00", 17.0), ("18:00", 20.0)])
    book, room, _ = build(days)
    assert book.boundary_within(room, utc(2026, 11, 22, 11, 0), 60)  # 12:00 local


# --- fallback kind (FR-226, FR-224) ----------------------------------------------------


def test_fallback_kind_lookup_is_independent_of_the_room_schedule():
    fallback = {
        d: [{"start": "00:00", "target": 10.0}, {"start": "07:00", "target": 19.0}]
        for d in WEEKDAYS
    }
    book, room, _ = build(fallback=fallback)
    at = utc(2026, 11, 22, 8, 0)  # 09:00 local
    assert book.scheduled_target(room, at, ScheduleKind.FALLBACK) == 19.0
    assert book.scheduled_target(room, at, ScheduleKind.ROOM) == 20.0
    change = book.next_target_change(room, at, ScheduleKind.FALLBACK)
    assert change is not None
    assert change.target == 10.0
    assert change.at == utc(2026, 11, 22, 23, 0)  # Monday 00:00 local
    assert book.boundary_within(
        room, utc(2026, 11, 22, 6, 0), 60, ScheduleKind.FALLBACK
    )  # 07:00 local
    assert not book.boundary_within(
        room, utc(2026, 11, 22, 6, 0), 60, ScheduleKind.ROOM
    )


def test_unset_fallback_returns_none():
    book, room, _ = build()
    at = utc(2026, 11, 22, 8, 0)
    assert book.scheduled_target(room, at, ScheduleKind.FALLBACK) is None
    assert book.next_target_change(room, at, ScheduleKind.FALLBACK) is None
    assert not book.boundary_within(room, at, 1e6, ScheduleKind.FALLBACK)
    assert book.next_boundary(room, at, ScheduleKind.FALLBACK) is None


def test_archived_fallback_schedule_is_ignored():
    fallback = {d: [{"start": "00:00", "target": 10.0}] for d in WEEKDAYS}
    book, room, data = build(fallback=fallback)
    fb_id = data["rooms"][room]["fallback_schedule_id"]
    data["schedules"][fb_id]["deleted_at"] = "2026-11-22T10:00:00Z"
    assert (
        book.scheduled_target(room, utc(2026, 11, 22, 8), ScheduleKind.FALLBACK) is None
    )


# --- extras ----------------------------------------------------------------------------


def test_next_boundary_and_block_start_and_midnight_helpers():
    days = week(sun=[("00:00", 17.0), ("12:00", 17.0), ("18:00", 20.0)])
    book, room, _ = build(days)
    at = utc(2026, 11, 22, 10, 30)  # 11:30 local
    assert book.next_boundary(room, at) == utc(2026, 11, 22, 11, 0)  # same-target block
    assert book.block_start(room, at) == utc(2026, 11, 21, 23, 0)  # 00:00 local
    assert book.next_midnight(at) == utc(2026, 11, 22, 23, 0)


# --- copy days (FR-205, FR-206) --------------------------------------------------------


def test_copy_days_replaces_target_days_exactly_and_leaves_input_unchanged():
    days = week(mon=[("00:00", 15.0), ("08:00", 21.0)])
    original = copy.deepcopy(days)
    result = copy_days(days, "mon", ["tue", "wed"])
    assert result["tue"] == days["mon"] == result["wed"]
    assert result["tue"] is not days["mon"]
    assert result["thu"] == days["thu"]
    assert days == original  # input untouched
    result["tue"][0]["target"] = 99.0
    assert result["wed"][0]["target"] == 15.0  # copies are independent
    assert validate_schedule(copy_days(days, "mon", ["tue"])) == []


def test_copy_days_is_atomic_and_rejects_unknown_days():
    days = week()
    with pytest.raises(ValueError):
        copy_days(days, "mon", ["tue", "funday"])
    with pytest.raises(ValueError):
        copy_days(days, "someday", ["tue"])
    assert copy_days(days, "mon", ["mon"]) == days  # onto itself: no-op


def test_copied_schedule_bumps_revision_once_and_records_audit():
    sched = make_schedule(
        "room-1", days=week(mon=[("00:00", 15.0), ("08:00", 21.0)]), revision=4
    )
    updated = copied_schedule(
        sched,
        "mon",
        ["tue", "wed", "thu"],
        updated_at="2026-11-22T12:00:00Z",
        updated_by_user_id="u1",
    )
    assert updated["revision"] == 5
    assert updated["updated_at"] == "2026-11-22T12:00:00Z"
    assert updated["updated_by_user_id"] == "u1"
    assert all(
        updated["days"][d] == sched["days"]["mon"] for d in ("tue", "wed", "thu")
    )
    assert sched["revision"] == 4  # original untouched
    with pytest.raises(ValueError):
        copied_schedule(sched, "mon", ["xxx"], updated_at="2026-11-22T12:00:00Z")


def test_revision_matches_optional_expected_revision():
    assert revision_matches(3, None)
    assert revision_matches(3, 3)
    assert not revision_matches(3, 2)


def test_fake_clock_default_zone_is_amsterdam():
    assert FakeClock().time_zone == AMS


# --- respect_presence (SCH-8) ----------------------------------------------------------


def _flagged_week() -> dict[str, Any]:
    days = week(sun=[("00:00", 17.0), ("06:30", 20.0), ("22:30", 20.0)])
    days["sun"][1]["respect_presence"] = False
    days["sun"][2]["respect_presence"] = True
    return days


def test_respects_presence_lookup_reads_the_active_block():
    book, room, _ = build(_flagged_week())
    assert book.respects_presence(room, utc(2026, 11, 22, 2, 0)) is True  # missing
    assert book.respects_presence(room, utc(2026, 11, 22, 12, 0)) is False
    assert book.respects_presence(room, utc(2026, 11, 22, 22, 0)) is True  # 23:00 true
    assert book.scheduled_block(room, utc(2026, 11, 22, 12, 0)) == (20.0, False)
    assert book.scheduled_target(room, utc(2026, 11, 22, 12, 0)) == 20.0


def test_respects_presence_defaults_true_without_a_schedule():
    book, room, _ = build()
    assert book.respects_presence("nope", utc(2026, 11, 22, 12, 0)) is True
    assert book.respects_presence(room, utc(2026, 11, 22, 12, 0)) is True


def test_flag_only_boundary_is_a_change_when_presence_aware():
    book, room, _ = build(_flagged_week())
    at = utc(2026, 11, 22, 12, 0)  # Sun 13:00, block 06:30 (20.0, False)
    # Target-only semantics (overrides, SCH-7): the 22:30 split is invisible.
    plain = book.next_target_change(room, at)
    assert plain is not None and plain.at != utc(2026, 11, 22, 21, 30)
    aware = book.next_target_change(room, at, presence_aware=True)
    assert aware == ScheduledChange(at=utc(2026, 11, 22, 21, 30), target=20.0)
