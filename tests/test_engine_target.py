"""Effective target computation (09 § Effective target computation, Precedence rows 0-6).

Requirements: FR-209 (precedence, frost floor, reason codes), FR-210 (an override beats
global Off), FR-105 (one value for the whole room: the engine has no per-zone input),
FR-241 (frost floor), FR-231/FR-232 (E0 variant, ``exclude_rules``).
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from custom_components.heatwise.const import (
    OFF,
    GlobalMode,
    OverrideSource,
    OverrideSubSource,
    Reason,
)
from custom_components.heatwise.engine.overrides import OverrideManager
from custom_components.heatwise.engine.schedule import ScheduleBook
from custom_components.heatwise.engine.target import (
    EffectiveTargetEngine,
    apply_frost_floor,
)
from custom_components.heatwise.engine.types import (
    EffectiveTarget,
    OverrideRequest,
    TargetEngine,
    TargetRule,
)
from tests.harness import FakeClock, add_room, seed_data

T0 = datetime(
    2026, 11, 22, 12, 0, tzinfo=UTC
)  # Sunday 13:00 local; schedule target 20.0
NIGHT = datetime(2026, 11, 22, 4, 0, tzinfo=UTC)  # 05:00 local; schedule target 17.0


class Env:
    def __init__(self, **room) -> None:
        self.data = seed_data()
        self.room = add_room(self.data, "Living", ["climate.living"], **room)
        self.rid = self.room["id"]
        self.clock = FakeClock(T0)
        self.schedules = ScheduleBook.from_data(self.data, self.clock)
        self.overrides = OverrideManager.from_data(
            self.data, self.clock, self.schedules
        )
        self.lift = False
        self.engine = EffectiveTargetEngine.from_data(
            self.data,
            self.clock,
            self.schedules,
            self.overrides,
            lambda: self.lift,
        )

    def override(self, source=OverrideSource.APP, target=22.0, **kw):
        return self.overrides.create(
            OverrideRequest(room_id=self.rid, source=source, target=target, **kw)
        )

    def set_mode(self, mode: GlobalMode) -> None:
        self.data["global"]["mode"] = mode.value

    def e(self, at=None, **kw) -> EffectiveTarget:
        return self.engine.effective_target(self.rid, at, **kw)


def test_conforms_to_target_engine_protocol():
    assert isinstance(Env().engine, TargetEngine)


# --- row 6: schedule --------------------------------------------------------------------


def test_row6_schedule_target_with_schedule_reason_and_default_now():
    env = Env()
    assert env.e() == EffectiveTarget(
        20.0, Reason.SCHEDULE
    )  # default instant = clock.now()
    assert env.e(NIGHT) == EffectiveTarget(17.0, Reason.SCHEDULE)


def test_row6_off_block_is_off_with_schedule_reason():
    days = {
        d: [{"start": "00:00", "target": OFF}]
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }
    env = Env(days=days)
    result = env.e()
    assert result == EffectiveTarget(OFF, Reason.SCHEDULE)
    assert result.is_off


# --- row 0: disabled ---------------------------------------------------------------------


def test_row0_disabled_room_has_no_target_and_beats_everything():
    env = Env(enabled=False)
    env.data["overrides"][env.rid] = {  # a stale override left in the Store
        "room_id": env.rid,
        "source": "app",
        "sub_source": None,
        "target": 25.0,
        "end": {"type": "until_resumed", "ends_at": None},
        "created_at": "2026-11-22T11:00:00Z",
        "created_by_user_id": None,
        "context_id": None,
        "origin_zone": None,
        "suppresses_window_episode": False,
    }
    env.set_mode(GlobalMode.OFF)
    assert env.e() == EffectiveTarget(None, Reason.DISABLED)


def test_row0_cannot_be_excluded():
    env = Env(enabled=False)
    result = env.e(exclude_rules={TargetRule.DISABLED, TargetRule.WINDOW})
    assert result == EffectiveTarget(None, Reason.DISABLED)


def test_unknown_or_archived_room_is_treated_as_disabled():
    env = Env()
    assert env.engine.effective_target("nope") == EffectiveTarget(None, Reason.DISABLED)
    env.room["deleted_at"] = "2026-11-22T10:00:00Z"
    assert env.e() == EffectiveTarget(None, Reason.DISABLED)


# --- row 2: override, reason by source ------------------------------------------------------


@pytest.mark.parametrize(
    ("source", "sub", "reason"),
    [
        (OverrideSource.APP, None, Reason.OVERRIDE),
        (OverrideSource.ENTITY, None, Reason.OVERRIDE),
        (OverrideSource.EXTERNAL, OverrideSubSource.DEVICE, Reason.MANUAL_ON_DEVICE),
        (OverrideSource.EXTERNAL, OverrideSubSource.HA_USER, Reason.OVERRIDE),
        (OverrideSource.EXTERNAL, OverrideSubSource.HA_AUTOMATION, Reason.OVERRIDE),
        (OverrideSource.RECONCILED, OverrideSubSource.STARTUP, Reason.MANUAL_ON_DEVICE),
        (OverrideSource.BOOST, None, Reason.BOOST),
    ],
)
def test_row2_override_target_and_reason_by_source(source, sub, reason):
    env = Env()
    env.override(
        source, 24.0 if source == OverrideSource.BOOST else 22.5, sub_source=sub
    )
    result = env.e()
    assert result.target == (24.0 if source == OverrideSource.BOOST else 22.5)
    assert result.reason is reason


def test_row2_off_override_gives_off_with_override_reason():
    env = Env()
    env.override(target=OFF)
    assert env.e() == EffectiveTarget(OFF, Reason.OVERRIDE)


def test_row2_override_equal_to_schedule_still_reports_override_ov1():
    env = Env()
    env.override(target=20.0)
    assert env.e() == EffectiveTarget(20.0, Reason.OVERRIDE)


def test_row2_expired_override_is_ignored_but_not_removed():
    env = Env()
    env.override(OverrideSource.ENTITY, 23.0)  # until next block: 21:30Z
    assert env.e(datetime(2026, 11, 22, 21, 29, tzinfo=UTC)).reason is Reason.OVERRIDE
    after = datetime(2026, 11, 22, 21, 30, tzinfo=UTC)
    assert env.e(after) == EffectiveTarget(17.0, Reason.SCHEDULE)
    assert env.rid in env.data["overrides"]  # removing is the override API's job


def test_row2_exclude_override_rule():
    env = Env()
    env.override()
    assert env.e(exclude_rules={TargetRule.OVERRIDE}) == EffectiveTarget(
        20.0, Reason.SCHEDULE
    )


# --- row 3: global Off (and D1: override beats it) ---------------------------------------------


def test_row3_global_off_gives_off_with_global_off_reason():
    env = Env()
    env.set_mode(GlobalMode.OFF)
    result = env.e()
    assert result == EffectiveTarget(OFF, Reason.GLOBAL_OFF)
    assert result.is_off and not result.is_numeric


def test_row3_override_made_during_global_off_wins_d1_fr210():
    env = Env()
    env.set_mode(GlobalMode.OFF)
    env.override(target=21.0)
    assert env.e() == EffectiveTarget(21.0, Reason.OVERRIDE)


def test_row3_exclude_global_off_rule():
    env = Env()
    env.set_mode(GlobalMode.OFF)
    assert env.e(exclude_rules={TargetRule.GLOBAL_OFF}) == EffectiveTarget(
        20.0, Reason.SCHEDULE
    )


def test_home_mode_does_not_change_the_schedule_target():
    env = Env()
    env.set_mode(GlobalMode.HOME)
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)


# --- rows 1, 5: P3 stubs never apply; row 4 Away (P2) -----------------------------------------


def test_p3_rows_never_apply():
    """Window and preheat (P3) are never-applicable stubs."""
    env = Env(window_enabled=True, preheat_enabled=True)
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)
    assert env.e(exclude_rules={TargetRule.WINDOW, TargetRule.PREHEAT}) == (
        EffectiveTarget(20.0, Reason.SCHEDULE)
    )


def test_fr209_row4_away_is_min_of_schedule_and_room_away_temp():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.AWAY)
    assert env.e() == EffectiveTarget(15.0, Reason.AWAY)


def test_fr209_row4_away_never_raises_a_lower_schedule_d3():
    env = Env(away_temp=19.0)
    env.set_mode(GlobalMode.AWAY)
    assert env.e(NIGHT) == EffectiveTarget(17.0, Reason.AWAY)


def test_fr209_row4_away_default_temp_when_room_has_none():
    env = Env(away_temp=None)
    env.set_mode(GlobalMode.AWAY)
    env.data["settings"]["general"]["away_temp_default"] = 14.0
    assert env.e() == EffectiveTarget(14.0, Reason.AWAY)


def test_fr209_row4_away_fallback_16_when_setting_absent():
    env = Env(away_temp=None)
    env.set_mode(GlobalMode.AWAY)
    env.data["settings"]["general"].pop("away_temp_default", None)
    assert env.e() == EffectiveTarget(16.0, Reason.AWAY)


def test_fr209_row4_scheduled_off_stays_off_under_away():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.AWAY)
    env.schedules.scheduled_target = lambda *a, **k: OFF
    assert env.e() == EffectiveTarget(OFF, Reason.AWAY)


def _flag_days(flag, target=20.0):
    block = {"start": "00:00", "target": target}
    if flag is not None:
        block["respect_presence"] = flag
    return {d: [dict(block)] for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")}


def test_row4_block_ignoring_presence_keeps_its_scheduled_target():
    env = Env(away_temp=15.0, days=_flag_days(False))
    env.set_mode(GlobalMode.AWAY)
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)


@pytest.mark.parametrize("flag", [True, None])
def test_row4_block_respecting_or_missing_flag_is_still_capped(flag):
    env = Env(away_temp=15.0, days=_flag_days(flag))
    env.set_mode(GlobalMode.AWAY)
    assert env.e() == EffectiveTarget(15.0, Reason.AWAY)


def test_row4_off_block_ignoring_presence_stays_off_with_schedule_reason():
    env = Env(away_temp=15.0, days=_flag_days(False, target=OFF))
    env.set_mode(GlobalMode.AWAY)
    assert env.e() == EffectiveTarget(OFF, Reason.SCHEDULE)


def test_row4_flag_is_per_active_block():
    days = _flag_days(None)
    for blocks in days.values():
        blocks.append({"start": "12:00", "target": 21.0, "respect_presence": False})
    env = Env(away_temp=15.0, days=days)
    env.set_mode(GlobalMode.AWAY)
    assert env.e(datetime(2026, 11, 22, 12, 0, tzinfo=UTC)) == EffectiveTarget(
        21.0, Reason.SCHEDULE
    )  # 13:00 local: second block
    assert env.e(datetime(2026, 11, 22, 4, 0, tzinfo=UTC)) == EffectiveTarget(
        15.0, Reason.AWAY
    )  # 05:00 local: first block


def test_row4_flag_does_not_change_override_or_global_off():
    env = Env(away_temp=15.0, days=_flag_days(False))
    env.set_mode(GlobalMode.OFF)
    assert env.e() == EffectiveTarget(OFF, Reason.GLOBAL_OFF)


def test_fr241_row4_away_temp_below_frost_floor_is_raised():
    env = Env(away_temp=6.0)
    env.set_mode(GlobalMode.AWAY)
    frost = env.data["settings"]["general"]["frost_protection_temp"]
    assert env.e() == EffectiveTarget(frost, Reason.FROST_FLOOR)


def test_fr209_row4_presence_disabled_room_ignores_away():
    env = Env(away_temp=15.0, presence_enabled=False)
    env.set_mode(GlobalMode.AWAY)
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)


def test_fr210_override_beats_away():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.AWAY)
    env.override(target=22.0)
    assert env.e() == EffectiveTarget(22.0, Reason.OVERRIDE)


def test_fr210_global_off_row3_wins_over_row4():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.OFF)
    assert env.e() == EffectiveTarget(OFF, Reason.GLOBAL_OFF)


def test_fr312_arrival_lift_returns_to_schedule_with_arriving_reason_d4():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.AWAY)
    env.lift = True
    assert env.e() == EffectiveTarget(20.0, Reason.ARRIVING)


def test_fr312_arrival_lift_ignored_outside_away():
    env = Env(away_temp=15.0)
    env.lift = True
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)


def test_row4_can_be_excluded():
    env = Env(away_temp=15.0)
    env.set_mode(GlobalMode.AWAY)
    assert env.e(exclude_rules={TargetRule.AWAY}) == (
        EffectiveTarget(20.0, Reason.SCHEDULE)
    )


def test_e0_excluding_window_equals_e_when_no_window_rule_exists():
    """FR-231: E0 = effective_target(room, now, exclude_rules={WINDOW}) keeps a restored override."""
    env = Env()
    env.override(OverrideSource.EXTERNAL, 21.0, sub_source=OverrideSubSource.DEVICE)
    e0 = env.e(exclude_rules={TargetRule.WINDOW})
    assert e0 == EffectiveTarget(21.0, Reason.MANUAL_ON_DEVICE)
    assert e0 == env.e()


def test_schedule_rule_cannot_be_excluded():
    env = Env()
    # Excluding every other row still leaves the schedule.
    assert env.e(
        exclude_rules=set(TargetRule) - {TargetRule.SCHEDULE}
    ) == EffectiveTarget(20.0, Reason.SCHEDULE)
    assert env.e(exclude_rules=set(TargetRule)) == EffectiveTarget(
        20.0, Reason.SCHEDULE
    )


def test_engine_modules_are_pure_no_services_timers_or_listeners():
    """Pure engine: nothing calls a service, plans a timer or registers an HA listener."""
    from pathlib import Path

    import custom_components.heatwise.engine as engine_pkg

    forbidden = (
        "async_call",
        "async_track",
        "async_listen",
        "async_dispatcher",
        "hass.services",
        "async_create_task",
    )
    for name in ("schedule.py", "target.py", "overrides.py"):
        source = (Path(engine_pkg.__file__).parent / name).read_text(encoding="utf-8")
        for token in forbidden:
            assert token not in source, (name, token)


# --- frost floor (FR-241) -----------------------------------------------------------------------


def test_frost_floor_raises_a_low_scheduled_target_and_sets_the_reason():
    days = {
        d: [{"start": "00:00", "target": 7.5}]
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }
    env = Env(days=days)
    assert env.e() == EffectiveTarget(10.0, Reason.FROST_FLOOR)  # default frost 10 °C


def test_frost_floor_uses_the_configured_setting():
    env = Env()
    env.data["settings"]["general"]["frost_protection_temp"] = 12.0
    env.override(target=11.0)
    assert env.e() == EffectiveTarget(12.0, Reason.FROST_FLOOR)


def test_frost_floor_applies_to_external_overrides_and_not_to_values_at_the_floor():
    env = Env()
    env.override(OverrideSource.EXTERNAL, 9.5, sub_source=OverrideSubSource.DEVICE)
    assert env.e() == EffectiveTarget(10.0, Reason.FROST_FLOOR)
    env.override(OverrideSource.EXTERNAL, 10.0, sub_source=OverrideSubSource.DEVICE)
    assert env.e() == EffectiveTarget(10.0, Reason.MANUAL_ON_DEVICE)


def test_off_is_never_raised_by_the_frost_floor():
    env = Env()
    env.override(target=OFF)
    assert env.e().target == OFF
    assert apply_frost_floor(OFF, Reason.SCHEDULE, 10.0) == EffectiveTarget(
        OFF, Reason.SCHEDULE
    )
    assert apply_frost_floor(21, Reason.SCHEDULE, 10.0) == EffectiveTarget(
        21.0, Reason.SCHEDULE
    )


def test_every_zone_gets_the_same_value_engine_has_no_zone_input_fr105():
    """FR-105: E is a function of room and instant only (clamping happens at write time)."""
    env = Env()
    env.data["rooms"][env.rid]["zones"].append(
        {"entity_id": "climate.b", "profile": "generic"}
    )
    assert env.e() == EffectiveTarget(20.0, Reason.SCHEDULE)


def test_precedence_order_disabled_over_override_over_global_off_over_schedule():
    env = Env()
    env.set_mode(GlobalMode.OFF)
    assert env.e().reason is Reason.GLOBAL_OFF
    env.override(target=22.0)
    assert env.e().reason is Reason.OVERRIDE
    env.room["enabled"] = False
    assert env.e().reason is Reason.DISABLED


def test_missing_schedule_falls_back_to_frost_protection_safely():
    env = Env()
    env.data["schedules"].clear()
    assert env.e() == EffectiveTarget(10.0, Reason.FROST_FLOOR)
