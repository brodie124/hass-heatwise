"""Override lifecycle (09 § Override semantics, § Override policies, § Global mode transitions).

Requirements: FR-210/FR-211 (always created, replaces), FR-212 (absolute ends),
FR-213 (persistence, discard on restore), FR-214 (resume, resume all), FR-215 (boost),
FR-217 (mode-change clearing), FR-218 (room policy), FR-240 (per-change end),
FR-207 (recompute after schedule edit).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from custom_components.heatwise.const import (
    OFF,
    GlobalMode,
    OverrideLabelKey,
    OverridePolicyType,
    OverrideSource,
    OverrideSubSource,
    Reason,
    WriteReason,
)
from custom_components.heatwise.engine.overrides import (
    InvalidEndError,
    InvalidTargetError,
    OverrideChange,
    OverrideChangeKind,
    OverrideManager,
    RoomDisabledError,
    RoomNotFoundError,
    is_valid_target,
    override_info,
    override_label_key,
    override_reason,
    resolve_end_spec,
)
from custom_components.heatwise.engine.schedule import ScheduleBook
from custom_components.heatwise.engine.types import (
    OverrideApi,
    OverrideEndSpec,
    OverrideRequest,
)
from custom_components.heatwise.store import from_utc_iso, to_utc_iso
from tests.harness import FakeClock, add_room, seed_data

# Sunday 2026-11-22 12:00 UTC = 13:00 Amsterdam; default schedule: 17 / 06:30 20 / 22:30 17.
# Next target-changing boundary from now: 22:30 local = 21:30Z.
T0 = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)
NEXT_BLOCK = datetime(2026, 11, 22, 21, 30, tzinfo=UTC)

UNTIL_NEXT = {"type": "until_next_block", "duration_min": None}
FIXED_90 = {"type": "fixed_duration", "duration_min": 90}
UNTIL_RESUMED = {"type": "until_resumed", "duration_min": None}


class Env:
    """A room, a manager and a recording listener."""

    def __init__(self, policy: dict[str, Any] | None = None, **room: Any) -> None:
        self.data = seed_data()
        if policy is not None:
            room["override_policy"] = policy
        self.room = add_room(self.data, "Living", ["climate.living"], **room)
        self.rid = self.room["id"]
        self.clock = FakeClock(T0)
        self.schedules = ScheduleBook.from_data(self.data, self.clock)
        self.saves = 0
        self.mgr = OverrideManager.from_data(
            self.data, self.clock, self.schedules, save=self._save
        )
        self.changes: list[OverrideChange] = []
        self.mgr.add_listener(self.changes.append)

    def _save(self) -> None:
        self.saves += 1

    def add_room(self, name: str = "Other", **room: Any) -> str:
        return add_room(self.data, name, [f"climate.{name.lower()}"], **room)["id"]

    def create(
        self, source: OverrideSource = OverrideSource.APP, target: Any = 22.0, **kw: Any
    ):
        return self.mgr.create(
            OverrideRequest(
                room_id=kw.pop("room_id", self.rid), source=source, target=target, **kw
            )
        )


def ends_at(ov: dict[str, Any]) -> datetime | None:
    raw = ov["end"]["ends_at"]
    return from_utc_iso(raw) if raw else None


def test_conforms_to_override_api_protocol():
    assert isinstance(Env().mgr, OverrideApi)


# --- creation: sources, policy resolution, ends (FR-211, FR-212, FR-218, FR-240) --------


@pytest.mark.parametrize(
    ("source", "sub", "label", "reason"),
    [
        (OverrideSource.APP, None, OverrideLabelKey.MANUAL, Reason.OVERRIDE),
        (OverrideSource.ENTITY, None, OverrideLabelKey.MANUAL_IN_HA, Reason.OVERRIDE),
        (OverrideSource.BOOST, None, OverrideLabelKey.BOOST, Reason.BOOST),
        (
            OverrideSource.EXTERNAL,
            OverrideSubSource.DEVICE,
            OverrideLabelKey.MANUAL_ON_DEVICE,
            Reason.MANUAL_ON_DEVICE,
        ),
        (
            OverrideSource.EXTERNAL,
            OverrideSubSource.HA_USER,
            OverrideLabelKey.MANUAL_IN_HA,
            Reason.OVERRIDE,
        ),
        (
            OverrideSource.EXTERNAL,
            OverrideSubSource.HA_AUTOMATION,
            OverrideLabelKey.MANUAL_IN_HA,
            Reason.OVERRIDE,
        ),
        (
            OverrideSource.RECONCILED,
            OverrideSubSource.STARTUP,
            OverrideLabelKey.MANUAL_FOUND_ON_DEVICE,
            Reason.MANUAL_ON_DEVICE,
        ),
    ],
)
def test_labels_and_reasons_by_source(source, sub, label, reason):
    """09 § Sources and labels / § Reason codes."""
    assert override_label_key(source, sub) is label
    assert override_reason(source, sub) is reason


def test_external_without_sub_source_is_a_device_change():
    assert (
        override_label_key(OverrideSource.EXTERNAL) is OverrideLabelKey.MANUAL_ON_DEVICE
    )
    assert override_reason(OverrideSource.EXTERNAL) is Reason.MANUAL_ON_DEVICE


@pytest.mark.parametrize(
    ("policy", "end_type", "expected_end"),
    [
        (UNTIL_NEXT, "until_next_block", NEXT_BLOCK),
        (FIXED_90, "fixed_duration", T0 + timedelta(minutes=90)),
        (UNTIL_RESUMED, "until_resumed", None),
    ],
)
@pytest.mark.parametrize(
    "source",
    [OverrideSource.APP, OverrideSource.ENTITY, OverrideSource.EXTERNAL],
)
def test_room_policy_decides_app_entity_and_external_ends(
    source, policy, end_type, expected_end
):
    """FR-218: the room policy is the default end for app, entity and external."""
    env = Env(policy)
    ov = env.create(source, 21.0)
    assert ov["end"]["type"] == end_type
    assert ends_at(ov) == expected_end


@pytest.mark.parametrize("policy", [UNTIL_NEXT, FIXED_90, UNTIL_RESUMED])
def test_reconciled_is_always_until_next_block(policy):
    """09 Sources: reconciled overrides always end at the next block, any room policy."""
    env = Env(policy)
    ov = env.create(
        OverrideSource.RECONCILED, 21.34, sub_source=OverrideSubSource.STARTUP
    )
    assert ov["end"]["type"] == "until_next_block"
    assert ends_at(ov) == NEXT_BLOCK


@pytest.mark.parametrize("policy", [UNTIL_NEXT, FIXED_90, UNTIL_RESUMED])
def test_boost_uses_boost_duration_whatever_the_room_policy(policy):
    """FR-215: boost is fixed_duration with general.boost_duration_min (default 30)."""
    env = Env(policy)
    ov = env.mgr.start_boost(env.rid)
    assert ov["source"] == "boost"
    assert ov["target"] == 25.0  # general.boost_temp default
    assert ov["end"]["type"] == "fixed_duration"
    assert ends_at(ov) == T0 + timedelta(minutes=30)
    env.data["settings"]["general"]["boost_duration_min"] = 45
    ov = env.create(OverrideSource.BOOST, 24.0)
    assert ends_at(ov) == T0 + timedelta(minutes=45)


@pytest.mark.parametrize("policy", [UNTIL_NEXT, FIXED_90, UNTIL_RESUMED])
@pytest.mark.parametrize(
    ("end", "end_type", "expected_end"),
    [
        (
            OverrideEndSpec(OverridePolicyType.UNTIL_NEXT_BLOCK),
            "until_next_block",
            NEXT_BLOCK,
        ),
        (
            OverrideEndSpec(OverridePolicyType.FIXED_DURATION, 15),
            "fixed_duration",
            T0 + timedelta(minutes=15),
        ),
        (
            OverrideEndSpec(OverridePolicyType.FIXED_DURATION, 720),
            "fixed_duration",
            T0 + timedelta(minutes=720),
        ),
        (OverrideEndSpec(OverridePolicyType.UNTIL_RESUMED), "until_resumed", None),
    ],
)
def test_app_per_change_end_replaces_the_room_policy(
    policy, end, end_type, expected_end
):
    """FR-240: the per-change ``end`` wins over every room policy."""
    env = Env(policy)
    ov = env.create(OverrideSource.APP, 21.0, end=end)
    assert ov["end"]["type"] == end_type
    assert ends_at(ov) == expected_end


@pytest.mark.parametrize("duration", [4, 721, 0, -5, None, 30.5, True])
def test_per_change_fixed_duration_bounds(duration):
    """FR-240: duration_min must be 5-720 and is required for fixed_duration."""
    env = Env()
    with pytest.raises(InvalidEndError) as err:
        env.create(
            OverrideSource.APP,
            21.0,
            end=OverrideEndSpec(OverridePolicyType.FIXED_DURATION, duration),
        )
    assert err.value.code == "invalid_format"
    assert env.data["overrides"] == {}


def test_per_change_fixed_duration_accepts_the_5_and_720_minute_bounds():
    """FR-240: the duration slider's shortest stop (5 min) and longest (720 min) are valid."""
    for minutes in (5, 720):
        env = Env()
        env.create(
            OverrideSource.APP,
            21.0,
            end=OverrideEndSpec(OverridePolicyType.FIXED_DURATION, minutes),
        )
        assert len(env.data["overrides"]) == 1


def test_per_change_end_is_ignored_for_entity_external_and_boost():
    """FR-240: entity service calls always use the room policy; only app may send ``end``."""
    env = Env(FIXED_90)
    end = OverrideEndSpec(OverridePolicyType.UNTIL_RESUMED)
    assert (
        env.create(OverrideSource.ENTITY, 21.0, end=end)["end"]["type"]
        == "fixed_duration"
    )
    assert (
        env.create(OverrideSource.EXTERNAL, 21.0, end=end)["end"]["type"]
        == "fixed_duration"
    )
    assert (
        env.create(OverrideSource.BOOST, 24.0, end=end)["end"]["type"]
        == "fixed_duration"
    )


def test_fixed_duration_room_policy_without_duration_uses_120():
    env = Env({"type": "fixed_duration", "duration_min": None})
    assert ends_at(env.create()) == T0 + timedelta(minutes=120)


def test_resolve_end_spec_directly():
    general = seed_data()["settings"]["general"]
    spec = resolve_end_spec(None, general, OverrideSource.APP)
    assert spec.type is OverridePolicyType.UNTIL_NEXT_BLOCK  # general default policy


def test_until_next_block_caps_at_next_local_midnight_when_schedule_is_constant():
    """FR-212: constant schedule for 7 days -> next local midnight."""
    const = {
        d: [{"start": "00:00", "target": 18.0}]
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }
    env = Env(days=const)
    ov = env.create()
    assert ends_at(ov) == datetime(2026, 11, 22, 23, 0, tzinfo=UTC)  # Mon 00:00 local


def test_fixed_duration_is_real_elapsed_time_across_dst():
    """09 Time zone and DST: a 2 h override across the fall-back lasts 2 real hours."""
    env = Env(FIXED_90)
    env.clock.set(
        datetime(2026, 10, 25, 0, 30, tzinfo=UTC)
    )  # 02:30 CEST, before fall back
    ov = env.create(end=OverrideEndSpec(OverridePolicyType.FIXED_DURATION, 120))
    assert ends_at(ov) == datetime(2026, 10, 25, 2, 30, tzinfo=UTC)  # 03:30 CET


def test_stored_override_has_the_04_shape_and_persists():
    env = Env()
    ov = env.create(
        created_by_user_id="user-1", context_id="01HCTX", suppresses_window_episode=True
    )
    assert env.data["overrides"][env.rid] is ov
    assert ov == {
        "room_id": env.rid,
        "source": "app",
        "sub_source": None,
        "target": 22.0,
        "end": {"type": "until_next_block", "ends_at": to_utc_iso(NEXT_BLOCK)},
        "created_at": to_utc_iso(T0),
        "created_by_user_id": "user-1",
        "context_id": "01HCTX",
        "origin_zone": None,
        "suppresses_window_episode": True,
    }
    assert env.saves == 1  # delayed save requested, nothing saved directly


def test_external_override_stores_observed_value_rounded_to_a_tenth():
    """OV-3: external values are stored as observed, rounded to 0.1 °C."""
    env = Env()
    ov = env.create(
        OverrideSource.EXTERNAL,
        21.26,
        sub_source=OverrideSubSource.DEVICE,
        origin_zone="climate.living",
    )
    assert ov["target"] == 21.3
    assert ov["sub_source"] == "device"
    assert ov["origin_zone"] == "climate.living"
    assert env.create(OverrideSource.EXTERNAL, OFF)["target"] == OFF


def test_external_and_reconciled_sub_sources_are_validated():
    env = Env()
    with pytest.raises(InvalidEndError):
        env.create(OverrideSource.EXTERNAL, 21.0, sub_source=OverrideSubSource.STARTUP)
    with pytest.raises(InvalidEndError):
        env.create(OverrideSource.RECONCILED, 21.0)
    with pytest.raises(InvalidEndError):
        env.create(OverrideSource.RECONCILED, 21.0, sub_source=OverrideSubSource.DEVICE)
    # app/entity/boost never carry a sub_source
    assert (
        env.create(OverrideSource.APP, 21.0, sub_source=OverrideSubSource.DEVICE)[
            "sub_source"
        ]
        is None
    )


# --- OV-1 / OV-3 / errors ----------------------------------------------------------------


def test_ov1_app_override_is_created_even_when_equal_to_the_scheduled_target():
    """OV-1 / FR-211: 'hold this temperature' creates an override."""
    env = Env()
    assert env.schedules.scheduled_target(env.rid, T0) == 20.0
    ov = env.create(target=20.0)
    assert ov["target"] == 20.0
    assert env.mgr.get_active(env.rid) is ov


@pytest.mark.parametrize("target", [OFF, 5.0, 25.0, 21.5, 21, 12.0])
def test_ov3_valid_targets(target):
    env = Env()
    assert env.create(target=target)["target"] == (
        OFF if target == OFF else float(target)
    )


@pytest.mark.parametrize(
    "target", [21.3, 4.5, 25.5, "hot", None, True, 30.0, float("nan")]
)
def test_ov3_invalid_targets_rejected_for_app_entity_boost(target):
    env = Env()
    for source in (OverrideSource.APP, OverrideSource.ENTITY, OverrideSource.BOOST):
        with pytest.raises(InvalidTargetError) as err:
            env.create(source, target)
        assert err.value.code == "invalid_target"
    assert env.data["overrides"] == {}


def test_target_range_follows_settings_and_room_range_provider():
    env = Env()
    env.data["settings"]["general"]["temp_max"] = 22.0
    with pytest.raises(InvalidTargetError):
        env.create(target=22.5)
    narrow = OverrideManager.from_data(
        env.data, env.clock, env.schedules, range_provider=lambda _r: (7.0, 21.0)
    )
    with pytest.raises(InvalidTargetError):
        narrow.create(OverrideRequest(env.rid, OverrideSource.APP, 21.5))
    narrow.create(OverrideRequest(env.rid, OverrideSource.APP, 21.0))
    assert is_valid_target(OFF, 5, 25)


def test_boost_above_the_zone_maximum_is_valid_and_stores_the_boost_temp():
    """FR-215 / 09 § Boost: the zone clamp lowers the boost at write time (p5).

    The room range from ``range_provider`` narrows app/entity overrides (OV-3) but is
    not applied to a boost: boost_temp 25 on zones that max out at 21 succeeds and the
    stored target stays 25 (clamping happens in the writer).
    """
    env = Env()
    mgr = OverrideManager.from_data(
        env.data, env.clock, env.schedules, range_provider=lambda _r: (7.0, 21.0)
    )
    assert env.data["settings"]["general"]["boost_temp"] == 25.0
    boost = mgr.start_boost(env.rid)
    assert boost["target"] == 25.0
    assert env.data["overrides"][env.rid]["target"] == 25.0
    # The same target as a plain app override is still refused by the room range.
    with pytest.raises(InvalidTargetError):
        mgr.create(OverrideRequest(env.rid, OverrideSource.APP, 25.0))
    # Boost keeps the basic sanity bounds (step and settings range).
    with pytest.raises(InvalidTargetError):
        mgr.create(OverrideRequest(env.rid, OverrideSource.BOOST, 25.3))
    with pytest.raises(InvalidTargetError):
        mgr.create(OverrideRequest(env.rid, OverrideSource.BOOST, 26.0))


def test_unknown_archived_and_disabled_rooms_are_refused():
    env = Env()
    with pytest.raises(RoomNotFoundError) as err:
        env.create(room_id="missing")
    assert err.value.code == "room_not_found"
    env.room["deleted_at"] = "2026-11-22T10:00:00Z"
    with pytest.raises(RoomNotFoundError):
        env.create()
    env.room["deleted_at"] = None
    env.room["enabled"] = False
    with pytest.raises(RoomDisabledError) as err:
        env.create()
    assert err.value.code == "room_disabled"


# --- replacement, boost interplay -------------------------------------------------------


def test_a_new_override_replaces_the_old_one_including_boost():
    """09: at most one override per room; external change replaces a boost."""
    env = Env()
    env.mgr.start_boost(env.rid)
    ov = env.create(OverrideSource.EXTERNAL, 19.0, sub_source=OverrideSubSource.DEVICE)
    assert env.data["overrides"] == {env.rid: ov}
    assert [c.kind for c in env.changes] == [
        OverrideChangeKind.CREATED,
        OverrideChangeKind.REPLACED,
    ]
    assert env.changes[1].previous["source"] == "boost"


def test_boost_replaces_an_override_and_the_replaced_one_does_not_come_back():
    """FR-215 / 09 Boost."""
    env = Env(UNTIL_RESUMED)
    env.create(target=18.0)
    boost = env.mgr.start_boost(env.rid)
    assert env.mgr.get_active(env.rid) is boost
    env.clock.advance(minutes=31)
    assert env.mgr.expire_due() == [env.rid]
    assert env.mgr.get_active(env.rid) is None


def test_boost_restarted_restarts_the_duration():
    env = Env()
    env.mgr.start_boost(env.rid)
    env.clock.advance(minutes=20)
    again = env.mgr.start_boost(env.rid)
    assert ends_at(again) == env.clock.now() + timedelta(minutes=30)


# --- change notifications (write requests) ------------------------------------------------


@pytest.mark.parametrize(
    ("source", "sub", "write_reason", "user_initiated"),
    [
        (OverrideSource.APP, None, WriteReason.OVERRIDE, True),
        (OverrideSource.ENTITY, None, WriteReason.OVERRIDE, True),
        (OverrideSource.BOOST, None, WriteReason.OVERRIDE, True),
        (
            OverrideSource.EXTERNAL,
            OverrideSubSource.DEVICE,
            WriteReason.OVERRIDE_PROPAGATE,
            False,
        ),
        (OverrideSource.RECONCILED, OverrideSubSource.BURST, None, False),
    ],
)
def test_create_notifies_the_write_reason(source, sub, write_reason, user_initiated):
    """OV-5/09 decision: external -> propagate to siblings; reconciled -> no write."""
    env = Env()
    env.create(
        source,
        22.0 if source != OverrideSource.BOOST else 25.0,
        sub_source=sub,
        origin_zone="climate.a",
        context_id="c1",
    )
    change = env.changes[-1]
    assert change.write_reason is write_reason
    assert change.user_initiated is user_initiated
    assert change.room_id == env.rid
    assert change.context_id == "c1"
    assert change.exclude_zone == (
        "climate.a" if source == OverrideSource.EXTERNAL else None
    )


def test_failing_listener_does_not_break_the_mutation():
    env = Env()

    def boom(_change: OverrideChange) -> None:
        raise RuntimeError("listener bug")

    env.mgr.add_listener(boom)
    ov = env.create()
    assert env.mgr.get_active(env.rid) is ov
    assert len(env.changes) == 1  # the other listener still ran


def test_listener_can_be_removed():
    env = Env()
    extra: list[OverrideChange] = []
    remove = env.mgr.add_listener(extra.append)
    remove()
    remove()  # idempotent
    env.create()
    assert len(env.changes) == 1
    assert extra == []


# --- get_active / expiry ---------------------------------------------------------------


def test_get_active_ignores_an_expired_override_until_expire_due_removes_it():
    env = Env(FIXED_90)
    env.create()
    env.clock.advance(minutes=89)
    assert env.mgr.get_active(env.rid) is not None
    env.clock.advance(minutes=1)  # exactly ends_at: ended
    assert env.mgr.get_active(env.rid) is None
    assert env.rid in env.data["overrides"]  # not removed by the query
    assert (
        env.mgr.get_active(env.rid, T0) is not None
    )  # evaluated at an earlier instant
    assert env.mgr.expire_due() == [env.rid]
    assert env.data["overrides"] == {}
    change = env.changes[-1]
    assert change.kind is OverrideChangeKind.EXPIRED
    assert change.write_reason is WriteReason.TRANSITION


def test_expire_due_only_removes_due_overrides_and_until_resumed_never_expires():
    env = Env(FIXED_90)
    other = env.add_room("Bedroom", override_policy=UNTIL_RESUMED)
    third = env.add_room("Kitchen", override_policy=FIXED_90)
    env.create()
    env.create(room_id=other)
    env.clock.advance(minutes=60)
    env.create(room_id=third)
    env.clock.advance(minutes=31)  # living due (90 min), kitchen not yet (150 min)
    assert env.mgr.expire_due() == [env.rid]
    assert set(env.data["overrides"]) == {other, third}
    assert env.mgr.next_expiry() == env.clock.now() + timedelta(minutes=59)
    env.clock.advance(days=30)
    assert env.mgr.expire_due() == [third]
    assert set(env.data["overrides"]) == {other}
    assert env.mgr.next_expiry() is None


def test_active_overrides_excludes_expired():
    env = Env(FIXED_90)
    other = env.add_room("Bedroom", override_policy=UNTIL_RESUMED)
    env.create()
    env.create(room_id=other)
    env.clock.advance(minutes=100)
    assert set(env.mgr.active_overrides()) == {other}


# --- resume (FR-214) ---------------------------------------------------------------------


def test_resume_deletes_override_and_asks_for_a_resume_write():
    env = Env(UNTIL_RESUMED)
    env.create()
    assert env.mgr.resume(env.rid) is True
    assert env.data["overrides"] == {}
    change = env.changes[-1]
    assert change.kind is OverrideChangeKind.RESUMED
    assert change.write_reason is WriteReason.RESUME
    assert change.user_initiated is True


def test_resume_without_override_is_a_successful_noop():
    env = Env()
    assert env.mgr.resume(env.rid) is False
    assert env.changes == []
    assert env.saves == 0


def test_resume_ends_every_override_type_and_boost():
    for policy in (UNTIL_NEXT, FIXED_90, UNTIL_RESUMED):
        env = Env(policy)
        env.create()
        assert env.mgr.resume(env.rid)
    env.mgr.start_boost(env.rid)
    assert env.mgr.resume(env.rid)


def test_resume_all_resumes_only_rooms_with_overrides():
    env = Env(UNTIL_RESUMED)
    r2 = env.add_room("Bedroom")
    r3 = env.add_room("Kitchen")
    env.create()
    env.create(room_id=r3)
    assert sorted(env.mgr.resume_all()) == sorted([env.rid, r3])
    assert env.data["overrides"] == {}
    assert r2 not in env.data["overrides"]
    assert env.mgr.resume_all() == []


# --- global mode transitions (FR-217, 09 table) ---------------------------------------------


def _mode_env() -> tuple[Env, dict[str, str]]:
    """One room per override kind: next-block, fixed, resumed, boost."""
    env = Env(UNTIL_NEXT)
    rooms = {
        "next": env.rid,
        "fixed": env.add_room("Fixed", override_policy=FIXED_90),
        "resumed": env.add_room("Resumed", override_policy=UNTIL_RESUMED),
        "boost": env.add_room("Boost"),
    }
    for key in ("next", "fixed", "resumed"):
        env.create(room_id=rooms[key])
    env.mgr.start_boost(rooms["boost"])
    return env, rooms


def test_any_to_off_clears_all_overrides_including_until_resumed_and_boost():
    for old in (GlobalMode.HOME, GlobalMode.AWAY):
        env, rooms = _mode_env()
        cleared = env.mgr.clear_for_mode_change(old, GlobalMode.OFF)
        assert sorted(cleared) == sorted(rooms.values())
        assert env.data["overrides"] == {}
        assert all(
            c.write_reason is WriteReason.MODE_CHANGE
            for c in env.changes
            if c.kind is OverrideChangeKind.CLEARED
        )


def test_home_to_away_clears_next_block_fixed_and_boost_but_keeps_until_resumed():
    env, rooms = _mode_env()
    cleared = env.mgr.clear_for_mode_change(GlobalMode.HOME, GlobalMode.AWAY)
    assert sorted(cleared) == sorted([rooms["next"], rooms["fixed"], rooms["boost"]])
    assert set(env.data["overrides"]) == {rooms["resumed"]}


@pytest.mark.parametrize(
    ("old", "new"),
    [
        (GlobalMode.AWAY, GlobalMode.HOME),
        (GlobalMode.OFF, GlobalMode.HOME),
        (GlobalMode.OFF, GlobalMode.AWAY),
        (GlobalMode.HOME, GlobalMode.HOME),
        (GlobalMode.OFF, GlobalMode.OFF),
    ],
)
def test_other_transitions_keep_all_overrides(old, new):
    env, _rooms = _mode_env()
    before = dict(env.data["overrides"])
    assert env.mgr.clear_for_mode_change(old, new) == []
    assert env.data["overrides"] == before


def test_override_made_during_off_survives_off_to_home():
    """D1/FR-210: overrides made while Off are kept when leaving Off."""
    env = Env()
    env.create()
    assert env.mgr.clear_for_mode_change(GlobalMode.OFF, GlobalMode.HOME) == []
    assert env.rid in env.data["overrides"]


# --- recompute after a schedule edit (FR-207) -------------------------------------------------


def test_recompute_ends_follows_the_edited_schedule():
    env = Env(UNTIL_NEXT)
    ov = env.create()
    assert ends_at(ov) == NEXT_BLOCK
    # Edit: evening block now starts at 18:00 local (17:00Z).
    sched = env.data["schedules"][env.room["schedule_id"]]
    for day in sched["days"].values():
        day[2] = {"start": "18:00", "target": 17.0}
    updated = env.mgr.recompute_ends(env.rid)
    assert updated is not None
    assert ends_at(updated) == datetime(2026, 11, 22, 17, 0, tzinfo=UTC)
    assert env.data["overrides"][env.rid] is updated
    assert env.changes[-1].kind is OverrideChangeKind.RECOMPUTED
    assert env.changes[-1].write_reason is None
    assert updated["target"] == ov["target"]


def test_recompute_ends_clamps_a_boundary_closer_than_one_minute():
    env = Env(UNTIL_NEXT)
    env.create()
    env.clock.set(
        datetime(2026, 11, 22, 21, 29, 40, tzinfo=UTC)
    )  # 20 s before 22:30 local
    updated = env.mgr.recompute_ends(env.rid)
    assert ends_at(updated) == env.clock.now() + timedelta(minutes=1)


def test_recompute_ends_only_affects_until_next_block_overrides():
    env = Env(FIXED_90)
    assert env.mgr.recompute_ends(env.rid) is None  # none at all
    env.create()
    assert env.mgr.recompute_ends(env.rid) is None  # fixed_duration
    env.create(end=OverrideEndSpec(OverridePolicyType.UNTIL_RESUMED))
    assert env.mgr.recompute_ends(env.rid) is None
    env.create(OverrideSource.RECONCILED, 21.0, sub_source=OverrideSubSource.RECONNECT)
    assert env.mgr.recompute_ends(env.rid) is not None  # reconciled ends at next block


# --- restore (FR-213) ------------------------------------------------------------------------


def test_restore_persisted_discards_expired_overrides_and_keeps_the_rest():
    env = Env(FIXED_90)
    resumed = env.add_room("Bedroom", override_policy=UNTIL_RESUMED)
    later = env.add_room("Kitchen", override_policy=UNTIL_NEXT)
    env.create()
    env.create(room_id=resumed)
    env.create(room_id=later)
    saved = {r: dict(o) for r, o in env.data["overrides"].items()}
    # HA was down for 3 h: the fixed override (90 min) expired, the next-block one
    # (21:30Z) has not, until_resumed never does.
    env.clock.advance(hours=3)
    env.changes.clear()
    assert env.mgr.restore_persisted() == [env.rid]
    assert set(env.data["overrides"]) == {resumed, later}
    # kept overrides are restored with their absolute ends_at, unchanged
    assert env.data["overrides"][later]["end"] == saved[later]["end"]
    assert env.mgr.get_active(later) is not None
    assert env.changes[-1].kind is OverrideChangeKind.DISCARDED
    assert env.changes[-1].write_reason is None  # reconciliation decides, no write


def test_restore_persisted_discards_everything_expired_after_a_long_outage():
    env = Env(UNTIL_NEXT)
    env.create()
    env.clock.advance(days=2)
    assert env.mgr.restore_persisted() == [env.rid]
    assert env.data["overrides"] == {}
    assert env.mgr.restore_persisted() == []


def test_discard_for_room_drops_without_write():
    env = Env(UNTIL_RESUMED)
    env.create()
    assert env.mgr.discard_for_room(env.rid) is True
    assert env.mgr.discard_for_room(env.rid) is False
    assert env.changes[-1].write_reason is None


# --- state payload -----------------------------------------------------------------------------


def test_override_info_builds_the_room_state_payload():
    env = Env()
    ov = env.create(OverrideSource.EXTERNAL, 21.5, sub_source=OverrideSubSource.HA_USER)
    assert override_info(ov) == {
        "source": "external",
        "sub_source": "ha_user",
        "label_key": "manual_in_ha",
        "target": 21.5,
        "end_type": "until_next_block",
        "ends_at": to_utc_iso(NEXT_BLOCK),
    }


def test_null_room_policy_follows_the_current_household_default():
    """FR-218: a room with no policy resolves to the household default at runtime."""
    env = Env(override_policy=None)
    assert env.room["override_policy"] is None
    assert env.create()["end"]["type"] == "until_next_block"
    other = Env(override_policy=None)
    other.data["settings"]["general"]["default_override_policy"] = {
        "type": "fixed_duration",
        "duration_min": 45,
    }
    general = other.data["settings"]["general"]
    spec = resolve_end_spec(other.room["override_policy"], general, OverrideSource.APP)
    assert spec.type is OverridePolicyType.FIXED_DURATION and spec.duration_min == 45
