"""Engine interface types (definitions only; 09 Effective target computation, Override
semantics, Write rules, Reconciliation). Wave-2 packages implement the Protocols.

Requirements: FR-209 (effective target precedence), FR-212/FR-213 (override ends,
persistence), FR-214 (Resume), FR-231..FR-234 (reconciliation and its triggers), FR-109 /
FR-110 (runtime room add/remove), FR-239 (dirty zones).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from custom_components.heatwise.const import (
    OFF,
    RECONCILED_SUB_SOURCES,
    GlobalMode,
    HvacCmdMode,
    OverridePolicyType,
    OverrideSource,
    Reason,
    ScheduleKind,
    WriteReason,
    ZoneProfile,
    ZoneWriteState,
)
from custom_components.heatwise.engine.types import (
    Clock,
    EffectiveTarget,
    LastCommand,
    OverrideApi,
    OverrideEndSpec,
    OverrideRequest,
    Reconciler,
    ReconcileTrigger,
    RoomLifecycle,
    ScheduledChange,
    ScheduleLookup,
    TargetEngine,
    TargetRule,
    ZoneCommand,
    ZoneRuntimeState,
    ZoneWriter,
)
from tests.harness import FakeClock

T0 = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)


def test_effective_target_off_numeric_and_none():
    assert EffectiveTarget(OFF, Reason.GLOBAL_OFF).is_off
    assert not EffectiveTarget(OFF, Reason.GLOBAL_OFF).is_numeric
    numeric = EffectiveTarget(21.5, Reason.SCHEDULE)
    assert numeric.is_numeric and not numeric.is_off
    none = EffectiveTarget(None, Reason.DISABLED)
    assert not none.is_numeric and not none.is_off
    with pytest.raises(AttributeError):
        numeric.target = 1  # frozen


def test_target_rules_follow_09_precedence_rows():
    assert [r.value for r in TargetRule] == [
        "disabled",
        "window",
        "override",
        "global_off",
        "away",
        "preheat",
        "schedule",
    ]


def test_fake_clock_satisfies_clock_protocol():
    assert isinstance(FakeClock(), Clock)
    assert not isinstance(object(), Clock)


def test_protocols_are_structural_and_cover_the_documented_methods():
    class FakeSchedules:
        def scheduled_target(self, room_id, at, kind=ScheduleKind.ROOM):
            return 20.0

        def respects_presence(self, room_id, at, kind=ScheduleKind.ROOM):
            return True

        def next_target_change(self, room_id, at, kind=ScheduleKind.ROOM):
            return ScheduledChange(at + timedelta(hours=1), 17.0)

        def boundary_within(self, room_id, at, tolerance_s, kind=ScheduleKind.ROOM):
            return False

    class FakeTargets:
        def effective_target(self, room_id, at=None, *, exclude_rules=()):
            return EffectiveTarget(20.0, Reason.SCHEDULE)

    class FakeOverrides:
        def get_active(self, room_id, at=None): ...
        def create(self, request): ...
        def resume(self, room_id): ...
        def resume_all(self): ...
        def clear_for_mode_change(self, old, new): ...
        def recompute_ends(self, room_id): ...
        def restore_persisted(self): ...

    class FakeWriter:
        def request_write(
            self,
            room_id,
            reason,
            *,
            zone_entity_ids=None,
            user_initiated=False,
            context=None,
        ): ...
        def zone_state(self, entity_id): ...
        def has_pending_write(self, entity_id): ...
        def room_write_state(self, room_id): ...
        def is_own_context(self, entity_id, context_id): ...
        async def async_wait_idle(self, room_id=None): ...

    assert isinstance(FakeSchedules(), ScheduleLookup)
    assert isinstance(FakeTargets(), TargetEngine)
    assert isinstance(FakeOverrides(), OverrideApi)
    assert isinstance(FakeWriter(), ZoneWriter)
    # an object missing methods is not accepted
    assert not isinstance(FakeTargets(), ScheduleLookup)
    assert not isinstance(FakeSchedules(), ZoneWriter)

    change = FakeSchedules().next_target_change("r", T0)
    assert change.at == T0 + timedelta(hours=1) and change.target == 17.0
    assert (
        FakeTargets()
        .effective_target("r", exclude_rules={TargetRule.WINDOW})
        .is_numeric
    )


def test_reconcile_triggers_match_09_and_reconciled_sub_sources():
    """09 § Reconciliation, Triggers: startup, room_created, import, reconnect, burst."""
    assert [t.value for t in ReconcileTrigger] == [
        "startup",
        "room_created",
        "import",
        "reconnect",
        "burst",
    ]
    for trigger in ReconcileTrigger:
        sub_source = trigger.sub_source
        assert sub_source in RECONCILED_SUB_SOURCES
        assert sub_source.value == trigger.value
    assert {t.sub_source for t in ReconcileTrigger} == RECONCILED_SUB_SOURCES


def test_room_lifecycle_and_reconciler_protocols():
    class FakeLifecycle:
        def add_room(self, room_id): ...
        def update_room(self, room_id): ...
        def remove_room(self, room_id): ...

    class FakeReconciler:
        def reconcile_room(self, room_id, trigger, *, zone_entity_ids=None): ...
        def is_reconciled(self, room_id):
            return True

        async def async_wait_reconciled(self, room_id=None): ...
        def mark_dirty(self, entity_id): ...
        def zone_availability_changed(self, entity_id, available): ...

    assert isinstance(FakeLifecycle(), RoomLifecycle)
    assert isinstance(FakeReconciler(), Reconciler)
    assert not isinstance(FakeLifecycle(), Reconciler)
    assert not isinstance(FakeReconciler(), RoomLifecycle)
    FakeReconciler().reconcile_room(
        "r", ReconcileTrigger.ROOM_CREATED, zone_entity_ids={"climate.a"}
    )


def test_override_request_defaults_and_end_spec():
    request = OverrideRequest("room-1", OverrideSource.APP, 21.0)
    assert request.end is None and request.sub_source is None
    assert not request.suppresses_window_episode
    end = OverrideEndSpec(OverridePolicyType.FIXED_DURATION, 90)
    assert (end.type, end.duration_min) == (OverridePolicyType.FIXED_DURATION, 90)
    assert OverrideRequest("r", OverrideSource.APP, OFF, end=end).end is end
    assert GlobalMode.OFF.value == "off"


def test_last_command_round_trips_the_store_shape():
    cmd = LastCommand(HvacCmdMode.HEAT, 23.0, T0, WriteReason.OVERRIDE_PROPAGATE)
    stored = cmd.to_store()
    assert stored == {
        "hvac_mode": "heat",
        "target": 23.0,
        "at": "2026-11-22T12:00:00Z",
        "reason": "override_propagate",
    }
    assert LastCommand.from_store(stored) == cmd
    off = LastCommand(HvacCmdMode.OFF, None, T0, WriteReason.TRANSITION)
    assert LastCommand.from_store(off.to_store()) == off


def test_zone_runtime_state_matches_04_zone_state_and_resets_runtime_flags():
    persisted: dict[str, Any] = {
        "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
        "last_cmd": {
            "hvac_mode": "heat",
            "target": 23.0,
            "at": "2026-11-21T18:02:52Z",
            "reason": "override_propagate",
        },
        "last_write_ok_at": "2026-11-21T18:02:52Z",
        "last_verified_at": "2026-11-21T18:03:07Z",
        "lease_due_at": "2026-11-21T19:29:30Z",
        "dirty": True,
        "consecutive_failures": 2,
    }
    zone = ZoneRuntimeState.from_store("climate.x", persisted, ZoneProfile.TADO_HOMEKIT)

    assert zone.entity_id == "climate.x" and zone.profile is ZoneProfile.TADO_HOMEKIT
    assert zone.dirty and zone.consecutive_failures == 2
    assert zone.last_cmd.target == 23.0
    assert zone.lease_due_at == datetime(2026, 11, 21, 19, 29, 30, tzinfo=UTC)
    # runtime-only flags start fresh: every zone is reconcile_pending at start (04)
    assert zone.reconcile_pending is True
    assert zone.write_state is ZoneWriteState.OK and not zone.in_flight
    assert (
        zone.own_context_ids == {} and zone.accepted is None and zone.pre_write is None
    )
    assert zone.to_store() == persisted
    # runtime-only fields are not persisted
    zone.reconcile_pending = False
    zone.in_flight = True
    zone.own_context_ids["abc"] = T0
    zone.accepted = ZoneCommand(HvacCmdMode.HEAT, 23.0)
    assert zone.to_store() == persisted


def test_zone_runtime_state_with_nothing_written_yet():
    zone = ZoneRuntimeState(entity_id="climate.y", room_id="r")
    stored = zone.to_store()
    assert stored == {
        "room_id": "r",
        "last_cmd": None,
        "last_write_ok_at": None,
        "last_verified_at": None,
        "lease_due_at": None,
        "dirty": False,
        "consecutive_failures": 0,
    }
    assert ZoneRuntimeState.from_store("climate.y", stored).last_cmd is None
