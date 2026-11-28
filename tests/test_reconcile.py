"""Reconciliation: compare before write (09 § Reconciliation, ADR-017).

Covers FR-231 (wait for zones + settle, compare), FR-232 (mismatch -> reconciled
override, no writes), FR-233 (no write before reconciliation), FR-234 (room created /
import / reconnect triggers, dirty zone written), FR-235 (RM-1 / RM-2), FR-239.
Hardware assumptions: reconnect bogus values HV-11, HA down / Tado fallback HV-12.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir

from custom_components.heatwise.const import (
    DOMAIN,
    HvacCmdMode,
    NoticeCode,
    OverrideSource,
    OverrideSubSource,
    ScheduleKind,
    WriteReason,
    ZoneProfile,
)
from custom_components.heatwise.engine.types import (
    LastCommand,
    ReconcileTrigger,
    TargetRule,
    ZoneCommand,
)
from tests.harness import SimHeating, SimZone, add_room
from tests.harness.write_path import (
    WriteEnv,
    async_advance,
    async_flush,
    async_make_write_env,
)

HEAT = HvacCmdMode.HEAT
SETTLE = 10


async def _env(
    hass: HomeAssistant,
    sim: SimHeating,
    *,
    zone_target: float = 20.0,
    target: float = 20.0,
    settings: dict[str, dict[str, Any]] | None = None,
    **kwargs: Any,
) -> WriteEnv:
    """Env with pending zones holding ``zone_target`` and the room E = ``target``."""
    detection = {"settle_s": SETTLE, "reconcile_timeout_s": 60}
    detection.update((settings or {}).get("detection", {}))
    merged = {**(settings or {}), "detection": detection}
    zone_options = {"initial_target": zone_target, **kwargs.pop("zone_options", {})}
    env = await async_make_write_env(
        hass,
        sim,
        settings=merged,
        target=target,
        reconciled=False,
        zone_options=zone_options,
        **kwargs,
    )
    await env.reconciler.async_start()
    return env


def _record_fallback(env: WriteEnv, value: float = 10.0) -> None:
    env.room["fallback_schedule_id"] = next(
        s["id"]
        for s in env.data["schedules"].values()
        if s["kind"] == ScheduleKind.FALLBACK.value
    )
    env.schedules.fallback_targets[env.room_id] = value


def _persist_last(
    env: WriteEnv,
    zone: SimZone,
    target: float,
    *,
    ok_ago: timedelta | None = timedelta(minutes=10),
) -> None:
    """Pre-load a persisted ``last_cmd`` / ``last_write_ok_at`` (as after a restart)."""
    zs = env.zs(zone)
    now = env.clock.now()
    zs.last_cmd = LastCommand(
        HEAT, target, now - timedelta(hours=1), WriteReason.TRANSITION
    )
    zs.last_write_ok_at = None if ok_ago is None else now - ok_ago


async def _startup(env: WriteEnv, freezer: Any, hass: HomeAssistant) -> None:
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.STARTUP)
    await async_flush(hass)
    await async_advance(hass, freezer, seconds=SETTLE + 1)
    await env.writer.async_wait_idle()


# --- startup procedure --------------------------------------------------------------------


async def test_startup_waits_for_the_settle_window_and_writes_nothing_before(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-231/FR-233: nothing is compared or written while the zones settle."""
    env = await _env(hass, sim, zone_target=22.0)
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.STARTUP)
    env.request(WriteReason.OVERRIDE, user_initiated=True)  # stored command (FR-233)
    await async_advance(hass, freezer, seconds=SETTLE - 2)
    assert env.zone.calls == []
    assert env.zs().reconcile_pending
    assert not env.reconciler.is_reconciled(env.room_id)
    await async_advance(hass, freezer, seconds=3)
    assert env.reconciler.is_reconciled(env.room_id)
    await env.async_stop()


async def test_startup_in_sync_adopts_and_renews_the_lease_when_unknown(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 in_sync: adopt (no override); unknown last_write_ok_at -> same-value renewal."""
    env = await _env(hass, sim)
    await _startup(env, freezer, hass)
    await async_flush(hass)
    await env.writer.async_wait_idle()
    zs = env.zs()
    assert not zs.reconcile_pending
    assert env.overrides.created == []
    assert zs.last_cmd is not None and zs.last_cmd.target == 20.0
    assert zs.accepted == ZoneCommand(HEAT, 20.0)
    # the only write is the same-value renewal ("compare before write" allows it)
    assert [c.data for c in env.zone.calls] == [
        {"hvac_mode": "heat"},
        {"temperature": 20.0},
    ]
    assert zs.last_cmd.reason is WriteReason.LEASE
    await env.async_stop()


async def test_startup_in_sync_with_a_fresh_lease_makes_no_write(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 in_sync: the lease continues from the persisted time; no write."""
    env = await _env(hass, sim)
    _persist_last(env, env.zone, 20.0, ok_ago=timedelta(minutes=10))
    await _startup(env, freezer, hass)
    assert env.zone.calls == []
    assert env.lease.next_due(env.zone.entity_id) is not None
    await env.async_stop()


async def test_startup_generic_zone_in_sync_makes_no_write(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """Generic zones are never renewed: an in-sync zone is simply adopted."""
    env = await _env(hass, sim, profile=ZoneProfile.GENERIC.value)
    await _startup(env, freezer, hass)
    assert env.zone.calls == []
    assert not env.zs().reconcile_pending
    await env.async_stop()


async def test_startup_mismatch_becomes_a_reconciled_override_and_writes_nothing(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-232: differing zone -> one reconciled override (target = actual), no writes."""
    env = await _env(hass, sim, zones=2)
    env.zones[0].external_change(
        target=22.0
    )  # somebody turned the dial while HA was down
    await _startup(env, freezer, hass)
    await async_flush(hass)
    assert len(env.overrides.created) == 1
    request = env.overrides.created[0]
    assert request.source is OverrideSource.RECONCILED
    assert request.sub_source is OverrideSubSource.STARTUP
    assert request.target == 22.0
    assert request.origin_zone == env.zones[0].entity_id
    assert sim.calls == []  # NO writes to the room, not even to the matching sibling
    assert NoticeCode.RECONCILED_OVERRIDE in env.notice_codes()
    assert not env.zs(env.zones[0]).reconcile_pending
    assert not env.zs(env.zones[1]).reconcile_pending
    # even the overdue lease renewal is not sent right away
    await async_advance(hass, freezer, minutes=30)
    assert sim.calls == []
    await env.async_stop()


async def test_startup_uses_e0_ignoring_the_window_rule(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 / WIN-8: comparison uses E0 (window rule excluded), not E."""
    env = await _env(hass, sim, zone_target=20.0, profile="generic")
    env.engine.set(env.room_id, "off", e0=20.0)  # window open: E = Off, E0 = 20
    await _startup(env, freezer, hass)
    assert (env.room_id, frozenset({TargetRule.WINDOW})) in env.engine.calls
    assert env.overrides.created == []  # zone matches E0: in sync
    await async_flush(hass)
    # stored/E-differs-from-E0: the room is then written to E (Off) after reconciliation
    assert env.zone.hvac_mode == "off"
    await env.async_stop()


async def test_rm1_missed_transition_is_written_not_overridden(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-235 / RM-1: the zone still holds its last command -> write E0 (reconcile_write)."""
    env = await _env(hass, sim, zone_target=21.0, target=17.0, profile="generic")
    _persist_last(env, env.zone, 21.0)
    await _startup(env, freezer, hass)
    await async_flush(hass)
    assert env.overrides.created == []
    assert env.zone.target == 17.0
    assert env.zs().last_cmd.reason is WriteReason.RECONCILE_WRITE
    await env.async_stop()


async def test_rm1_disabled_restores_the_literal_rule(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """detection.reconcile_missed_transitions = false: the mismatch is an override."""
    env = await _env(
        hass,
        sim,
        zone_target=21.0,
        target=17.0,
        profile="generic",
        settings={"detection": {"reconcile_missed_transitions": False}},
    )
    _persist_last(env, env.zone, 21.0)
    await _startup(env, freezer, hass)
    assert [r.target for r in env.overrides.created] == [21.0]
    assert env.zone.calls == []
    await env.async_stop()


async def test_rm2_tado_fallback_after_a_long_outage_is_written(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-235 / RM-2: tado zone, lease lapsed, value = recorded fallback target -> write."""
    env = await _env(hass, sim, zone_target=10.0, target=20.0)
    _record_fallback(env, 10.0)
    _persist_last(env, env.zone, 21.0, ok_ago=timedelta(hours=3))
    await _startup(env, freezer, hass)
    await async_flush(hass)
    assert env.overrides.created == []
    assert env.zone.target == 20.0
    await env.async_stop()


async def test_rm2_does_not_apply_without_fallback_or_while_the_lease_runs(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """RM-2 needs a recorded fallback schedule AND an outage longer than the lease timer."""
    no_fallback = await _env(hass, sim, zone_target=10.0, target=20.0)
    _persist_last(no_fallback, no_fallback.zone, 21.0, ok_ago=timedelta(hours=3))
    await _startup(no_fallback, freezer, hass)
    assert [r.target for r in no_fallback.overrides.created] == [10.0]
    await no_fallback.async_stop()

    running = await _env(hass, sim, zone_target=10.0, target=20.0)
    _record_fallback(running, 10.0)
    _persist_last(running, running.zone, 21.0, ok_ago=timedelta(minutes=30))
    await _startup(running, freezer, hass)
    assert [r.target for r in running.overrides.created] == [10.0]
    await running.async_stop()


async def test_rm_never_overwrites_a_value_that_differs_from_both(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09: a value equal to neither the last command nor the fallback target is manual."""
    env = await _env(hass, sim, zone_target=15.0, target=20.0)
    _record_fallback(env, 10.0)
    _persist_last(env, env.zone, 21.0, ok_ago=timedelta(hours=3))
    await _startup(env, freezer, hass)
    assert [r.target for r in env.overrides.created] == [15.0]
    assert env.zone.calls == []
    await env.async_stop()


async def test_genuine_mismatch_blocks_the_missed_transition_write_in_the_room(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09: if the room also has a genuine mismatch, its override governs - nothing written."""
    env = await _env(
        hass, sim, zones=2, zone_target=21.0, target=17.0, profile="generic"
    )
    _persist_last(env, env.zones[0], 21.0)  # RM-1 zone
    env.zones[1].external_change(target=23.0)  # genuine mismatch
    await _startup(env, freezer, hass)
    assert [r.target for r in env.overrides.created] == [23.0]
    assert sim.calls == []
    await env.async_stop()


async def test_commands_stored_during_reconciliation_apply_afterwards(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-233: writes requested before the room is reconciled happen after it (E != E0)."""
    env = await _env(hass, sim, profile="generic")
    env.engine.set(
        env.room_id, 18.0, e0=20.0
    )  # E (e.g. stored override) differs from E0
    env.request(WriteReason.OVERRIDE, user_initiated=True)
    await async_flush(hass)
    assert env.zone.calls == []
    await _startup(env, freezer, hass)
    await async_flush(hass)
    assert env.zone.target == 18.0
    await env.async_stop()


# --- unavailable zones --------------------------------------------------------------------------


async def test_zone_unavailable_at_timeout_stays_locked_and_is_compared_later(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-231/FR-233: timeout -> reconcile_pending (NOT dirty), never written; compared later."""
    env = await _env(hass, sim, zones=2, profile="generic")
    gone, ok = env.zones
    gone.set_available(False)
    env.reconciler.zone_availability_changed(gone.entity_id, False)
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.STARTUP)
    await async_advance(hass, freezer, seconds=30)
    assert not env.reconciler.is_reconciled(env.room_id)  # still waiting for `gone`
    await async_advance(hass, freezer, seconds=31)  # reconcile_timeout_s = 60
    assert env.reconciler.is_reconciled(env.room_id)
    assert env.zs(ok).reconcile_pending is False
    state = env.zs(gone)
    assert state.reconcile_pending and not state.dirty
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert gone.calls == []  # never written without a comparison
    assert not state.dirty

    # it returns holding a different value: single-zone startup comparison -> override
    gone.set_available(True)
    gone.external_change(target=23.0)
    env.reconciler.zone_availability_changed(gone.entity_id, True)
    await async_advance(hass, freezer, seconds=SETTLE - 1)
    assert state.reconcile_pending  # inside the settle window
    await async_advance(hass, freezer, seconds=2)
    assert not state.reconcile_pending
    assert env.overrides.created[-1].sub_source is OverrideSubSource.STARTUP
    assert env.overrides.created[-1].target == 23.0
    await env.async_stop()


async def test_late_zone_matching_the_expected_state_joins_normal_rules(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """A late zone that matches E0 is adopted and then follows the normal write rules."""
    env = await _env(hass, sim, zones=2, profile="generic")
    gone = env.zones[1]
    gone.set_available(False)
    env.reconciler.zone_availability_changed(gone.entity_id, False)
    await _startup(env, freezer, hass)
    await async_advance(hass, freezer, seconds=61)
    assert env.zs(gone).reconcile_pending
    gone.set_available(True)
    env.reconciler.zone_availability_changed(gone.entity_id, True)
    await async_advance(hass, freezer, seconds=SETTLE + 1)
    assert not env.zs(gone).reconcile_pending
    assert env.overrides.created == []
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert gone.target == 21.0
    await env.async_stop()


async def test_unavailable_zone_during_the_settle_window_restarts_it(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """P14: a zone flapping back to unavailable cancels the settle wait."""
    env = await _env(hass, sim, profile="generic")
    zone = env.zone
    env.zs().reconcile_pending = False
    env.zs().available = True
    zone.set_available(False)
    env.reconciler.zone_availability_changed(zone.entity_id, False)
    zone.set_available(True)
    env.reconciler.zone_availability_changed(zone.entity_id, True)
    await async_advance(hass, freezer, seconds=5)
    zone.set_available(False)
    env.reconciler.zone_availability_changed(zone.entity_id, False)
    await async_advance(hass, freezer, seconds=20)
    assert env.zs().available is False  # the first settle timer was cancelled
    await env.async_stop()


# --- reconnect (runtime) --------------------------------------------------------------------------


async def _running_zone_env(
    hass: HomeAssistant, sim: SimHeating, freezer: Any, **kwargs: Any
) -> WriteEnv:
    """A reconciled, steady room whose zone then drops out and comes back."""
    env = await _env(hass, sim, **kwargs)
    await _startup(env, freezer, hass)
    await async_flush(hass)
    await env.writer.async_wait_idle()
    sim.clear_calls()
    return env


async def _reconnect(
    env: WriteEnv,
    freezer: Any,
    hass: HomeAssistant,
    *,
    target: float | None = None,
) -> None:
    zone = env.zone
    zone.set_available(False)
    env.reconciler.zone_availability_changed(zone.entity_id, False)
    await async_advance(hass, freezer, seconds=5)
    zone.set_available(True)
    if target is not None:
        zone.external_change(target=target)
    env.reconciler.zone_availability_changed(zone.entity_id, True)
    await async_advance(hass, freezer, seconds=SETTLE - 1)
    sim = env.sim
    assert sim.calls == [] or target is None  # no comparison inside the settle window
    await async_advance(hass, freezer, seconds=2)
    await env.writer.async_wait_idle()
    await async_flush(env.hass)


async def test_reconnect_matching_zone_needs_no_write(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Reconnect 1: match with E -> no correction."""
    env = await _running_zone_env(hass, sim, freezer, profile="generic")
    await _reconnect(env, freezer, hass)
    assert sim.calls == []
    assert env.overrides.created == []
    assert env.zs().available
    await env.async_stop()


async def test_reconnect_dirty_matching_zone_gets_a_same_value_renewal(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Reconnect 1: a dirty zone that matches E gets a renewal now (restarts the lease)."""
    env = await _running_zone_env(hass, sim, freezer)
    env.reconciler.mark_dirty(env.zone.entity_id)
    assert env.data["zone_state"][env.zone.entity_id]["dirty"] is True
    await _reconnect(env, freezer, hass)
    assert [c.data for c in env.zone.calls][-1] == {"temperature": 20.0}
    assert env.zs().last_cmd.reason is WriteReason.LEASE
    assert not env.zs().dirty
    await env.async_stop()


async def test_reconnect_dirty_zone_holding_its_old_value_is_written(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Reconnect 2: dirty + value = accepted-before-unavailable -> write E (pending write)."""
    env = await _running_zone_env(hass, sim, freezer, profile="generic")
    env.zone.set_available(False)
    env.reconciler.zone_availability_changed(env.zone.entity_id, False)
    env.engine.set(env.room_id, 22.0)  # a transition while the zone was away
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == [] and env.zs().dirty
    env.zone.set_available(True)
    env.reconciler.zone_availability_changed(env.zone.entity_id, True)
    await async_advance(hass, freezer, seconds=SETTLE + 1)
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert env.zone.target == 22.0
    assert env.overrides.created == []
    assert env.zs().last_cmd.reason is WriteReason.RECONCILE_WRITE
    await env.async_stop()


async def test_reconnect_other_mismatch_becomes_a_reconnect_override(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Reconnect 3: any other mismatch -> reconciled override (reconnect), no write."""
    env = await _running_zone_env(hass, sim, freezer, profile="generic")
    await _reconnect(env, freezer, hass, target=23.0)
    assert env.zone.calls == []
    request = env.overrides.created[-1]
    assert request.source is OverrideSource.RECONCILED
    assert request.sub_source is OverrideSubSource.RECONNECT
    assert request.target == 23.0
    await env.async_stop()


async def test_reconnect_tado_fallback_is_reasserted(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Reconnect 3 / TF: a recognised Tado fallback is re-asserted, not held."""
    env = await _running_zone_env(hass, sim, freezer)
    _record_fallback(env, 10.0)
    env.schedules.fallback_boundaries[env.room_id] = [
        env.clock.now() + timedelta(minutes=1)
    ]
    await _reconnect(env, freezer, hass, target=10.0)
    await async_flush(hass)
    assert env.overrides.created == []
    assert NoticeCode.TADO_FALLBACK_REASSERTED in env.notice_codes()
    assert env.zone.target == 20.0
    await env.async_stop()


# --- other triggers ---------------------------------------------------------------------------------


async def test_room_created_scopes_to_the_added_zones(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-234: ROOM_CREATED with zone ids compares only those zones; sub-source room_created."""
    env = await _env(hass, sim, zones=2, profile="generic")
    await _startup(env, freezer, hass)
    env.zs(env.zones[0]).available = True
    env.zones[1].external_change(target=22.0)
    env.reconciler.reconcile_room(
        env.room_id,
        ReconcileTrigger.ROOM_CREATED,
        zone_entity_ids=[env.zones[1].entity_id],
    )
    # the zones were available and settled long ago, so the comparison runs at once
    assert not env.zs(env.zones[1]).reconcile_pending
    assert not env.zs(env.zones[0]).reconcile_pending  # not part of the scope
    await async_advance(hass, freezer, seconds=1)
    assert env.overrides.created[-1].sub_source is OverrideSubSource.ROOM_CREATED
    assert env.overrides.created[-1].target == 22.0
    await env.async_stop()


async def test_import_trigger_uses_the_import_sub_source(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-234: a JSON import reconciles the imported rooms (sub-source import)."""
    env = await _env(hass, sim, zone_target=22.0, profile="generic")
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.IMPORT)
    await async_advance(hass, freezer, seconds=SETTLE + 1)
    assert env.overrides.created[0].sub_source is OverrideSubSource.IMPORT
    assert env.reconciler.is_reconciled(env.room_id)
    await env.async_stop()


async def test_burst_trigger_compares_immediately(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """BURST: affected zones are compared at once against E; mismatch -> burst override."""
    env = await _env(hass, sim, zone_target=22.0, profile="generic")
    env.zs().reconcile_pending = False
    env.zs().available = True
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.BURST)
    assert env.overrides.created[0].sub_source is OverrideSubSource.BURST
    await env.async_stop()


async def test_disabled_room_is_reconciled_without_any_comparison(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """A disabled room has no target: it counts as reconciled and nothing is written."""
    env = await _env(hass, sim, zone_target=22.0)
    env.room["enabled"] = False
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.STARTUP)
    await env.reconciler.async_wait_reconciled(env.room_id)
    assert env.zone.calls == [] and env.overrides.created == []
    await env.async_stop()


async def test_wait_reconciled_resolves_when_all_requested_rooms_are_done(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """``async_wait_reconciled`` for tests/unload."""
    env = await _env(hass, sim, profile="generic")
    env.reconciler.reconcile_room(env.room_id, ReconcileTrigger.STARTUP)
    await async_flush(hass)
    waiter = asyncio.create_task(env.reconciler.async_wait_reconciled())  # untracked
    await async_flush(hass)
    assert not waiter.done()
    await async_advance(hass, freezer, seconds=SETTLE + 1)
    await waiter
    await env.async_stop()


# --- Repairs: unavailable zones ------------------------------------------------------------------------


async def test_zones_unavailable_issues(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-806 / 04 Repairs: per-room issue, replaced by all_zones_unavailable when every zone is down."""
    env = await _env(
        hass, sim, settings={"detection": {"zones_unavailable_issue_min": 5}}
    )
    other_zone = await sim.async_add_zone("Other TRV")
    other = add_room(env.data, "Bedroom", [other_zone.entity_id])
    env.writer.sync_zones()
    registry = ir.async_get(hass)
    per_room = f"zones_unavailable_{env.room_id}"

    env.zone.set_available(False)
    env.reconciler.zone_availability_changed(env.zone.entity_id, False)
    await async_advance(hass, freezer, minutes=4)
    assert registry.async_get_issue(DOMAIN, per_room) is None  # not yet
    await async_advance(hass, freezer, minutes=2)
    assert registry.async_get_issue(DOMAIN, per_room) is not None
    assert registry.async_get_issue(DOMAIN, "all_zones_unavailable") is None

    other_zone.set_available(False)
    env.reconciler.zone_availability_changed(other_zone.entity_id, False)
    await async_advance(hass, freezer, minutes=6)
    assert registry.async_get_issue(DOMAIN, "all_zones_unavailable") is not None
    assert registry.async_get_issue(DOMAIN, per_room) is None  # replaced while active

    other_zone.set_available(True)
    env.reconciler.zone_availability_changed(other_zone.entity_id, True)
    assert registry.async_get_issue(DOMAIN, "all_zones_unavailable") is None
    assert registry.async_get_issue(DOMAIN, per_room) is not None
    env.zone.set_available(True)
    env.reconciler.zone_availability_changed(env.zone.entity_id, True)
    assert registry.async_get_issue(DOMAIN, per_room) is None
    assert other["id"] in env.data["rooms"]
    await env.async_stop()
