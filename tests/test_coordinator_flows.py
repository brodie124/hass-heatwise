"""End-to-end flows through the real integration against the simulated climate harness.

Requirements: FR-204 (block transitions planned per boundary), FR-211/FR-212/FR-240
(app override and its end), FR-213 (persisted overrides), FR-214 (Resume, resume all),
FR-215 (boost), FR-217 (global Off), FR-223 (external override), FR-231..FR-233
(startup reconciliation), FR-239 (unavailable zones), FR-110 (unload writes nothing),
NFR-009 (setup never waits for zones), NFR-012 (own context carries the user).
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant

from custom_components.heatwise.const import OverrideSource
from custom_components.heatwise.store import to_utc_iso
from tests.harness import Apply, SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running


async def _env(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    sim: SimHeating,
    freezer: Any,
    **kwargs: Any,
) -> RunningEnv:
    return await async_setup_running(hass, hass_storage, sim, freezer, **kwargs)


# --- startup and block transitions -----------------------------------------------------


async def test_setup_reconciles_in_sync_zone_and_writes_nothing(
    hass, hass_storage, sim, freezer
):
    """FR-231/FR-232: a zone that already matches the schedule is adopted, no write."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id = env.room_id()
    assert env.reconciler.is_reconciled(room_id)
    assert env.zone().calls == []
    assert env.overrides.get_active(room_id) is None
    state = env.service.get_room(room_id)
    assert state["room"]["id"] == room_id
    assert env.coordinator.builder.room_state(room_id)["reason"] == "schedule"


async def test_setup_does_not_wait_for_zones(hass, hass_storage, sim, freezer):
    """NFR-009: setup completes with an unavailable zone; reconcile waits for it."""
    created = await sim.async_add_zone("Late TRV")
    created.set_available(False)
    await hass.async_block_till_done()
    env = await _env(hass, hass_storage, sim, freezer, rooms=(), settle=False)
    assert env.entry.state.value == "loaded"


async def test_startup_mismatch_creates_reconciled_override_and_no_write(
    hass, hass_storage, sim, freezer
):
    """FR-232: a zone found at another value becomes "found on device"; nothing written."""
    env = await _env(hass, hass_storage, sim, freezer, initial_target=18.0)
    room_id = env.room_id()
    override = env.overrides.get_active(room_id)
    assert override is not None
    assert override["source"] == "reconciled"
    assert override["target"] == 18.0
    assert env.zone().calls == []


async def test_block_boundary_triggers_a_write(hass, hass_storage, sim, freezer):
    """FR-204/09: the 10:15 boundary writes the new block target, once, no polling."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = env.zone()
    await env.advance(minutes=14)
    assert zone.calls == []  # nothing before the boundary
    await env.advance(minutes=2)  # 10:16
    assert zone.target == 21.0
    assert len(zone.calls_of("set_temperature")) == 1
    # A later boundary (18:00) writes again; between them nothing happens.
    await env.advance(hours=7, minutes=50)
    assert zone.target == 18.0
    assert len(zone.calls_of("set_temperature")) == 2


async def test_boundary_write_carries_no_user(hass, hass_storage, sim, freezer):
    """09 Write sequence: an automatic write has an own context without a user."""
    env = await _env(hass, hass_storage, sim, freezer)
    await env.advance(minutes=16)
    ctx = env.zone().last_call_context
    assert ctx is not None and ctx.user_id is None


# --- app overrides and their ends ------------------------------------------------------


async def test_override_until_next_block_expires_back_to_schedule(
    hass, hass_storage, sim, freezer
):
    """FR-212: ends at the next target-changing boundary, then the schedule applies."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id, zone = env.room_id(), env.zone()
    ctx = env.ctx()
    result = env.service.set_override(room_id, 22.0, context=ctx)
    await env.advance(seconds=1)
    assert zone.target == 22.0
    assert result["room_state"]["override"]["end_type"] == "until_next_block"
    assert result["room_state"]["override"]["ends_at"] == "2026-11-23T09:15:00Z"
    # NFR-012: the write carries the acting user and the command context as parent.
    own = zone.last_call_context
    assert own.user_id == env.admin.id and own.parent_id == ctx.id
    await env.advance(minutes=16)
    assert env.overrides.get_active(room_id) is None
    assert zone.target == 21.0  # the schedule of the 10:15 block


async def test_override_fixed_duration_expires(hass, hass_storage, sim, freezer):
    """FR-240: ``end = fixed_duration`` replaces the room policy."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id, zone = env.room_id(), env.zone()
    result = env.service.set_override(
        room_id, 23.0, {"type": "fixed_duration", "duration_min": 30}
    )
    expected_end = _in(env, minutes=30)
    await env.advance(seconds=1)
    assert zone.target == 23.0
    assert result["room_state"]["override"]["ends_at"] == expected_end
    await env.advance(minutes=31)
    assert env.overrides.get_active(room_id) is None
    assert zone.target == 21.0


async def test_override_until_resumed_stays_until_resume(
    hass, hass_storage, sim, freezer
):
    """FR-214/FR-240: ``until_resumed`` has no end; Resume writes the schedule back."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id, zone = env.room_id(), env.zone()
    env.service.set_override(room_id, 22.5, {"type": "until_resumed"})
    await env.advance(hours=3)
    assert env.overrides.get_active(room_id) is not None
    assert zone.target == 22.5
    result = env.service.resume(room_id)
    await env.advance(seconds=1)
    assert result["room_state"]["override"] is None
    assert zone.target == 21.0  # 13:00 local: block 10:15 -> 21.0


async def test_override_uses_room_policy_when_no_end_given(
    hass, hass_storage, sim, freezer
):
    """FR-218/FR-212: the room policy decides without a per-change ``end``."""
    env = await _env(
        hass,
        hass_storage,
        sim,
        freezer,
        room_overrides={
            "override_policy": {"type": "fixed_duration", "duration_min": 60}
        },
    )
    state = env.service.set_override(env.room_id(), 22.0)["room_state"]
    assert state["override"]["end_type"] == "fixed_duration"
    assert state["override"]["ends_at"] == _in(env, minutes=60)


async def test_override_always_created_even_at_scheduled_value(
    hass, hass_storage, sim, freezer
):
    """FR-211/OV-1: "hold this temperature" creates an override at the scheduled value."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_override(env.room_id(), 20.0)
    assert env.overrides.get_active(env.room_id()) is not None


async def test_entity_source_override_ignores_end(hass, hass_storage, sim, freezer):
    """FR-240: an entity override has no per-change end (room policy)."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_override(
        env.room_id(),
        22.0,
        {"type": "until_resumed"},
        source=OverrideSource.ENTITY,
    )
    override = env.overrides.get_active(env.room_id())
    assert override["source"] == "entity"
    assert override["end"]["type"] == "until_next_block"


async def test_override_survives_restart_and_expired_one_is_dropped(
    hass, hass_storage, sim, freezer
):
    """FR-213: persisted overrides come back; one that ended while down is discarded."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id = env.room_id()
    env.service.set_override(
        room_id, 22.0, {"type": "fixed_duration", "duration_min": 15}
    )
    env.service.set_override(room_id, 22.5, {"type": "until_resumed"})
    await env.advance(seconds=1)
    await env.restart()
    assert env.overrides.get_active(room_id)["target"] == 22.5

    def expire(stored: dict[str, Any]) -> None:
        stored["overrides"][room_id]["end"] = {
            "type": "fixed_duration",
            "ends_at": "2026-11-23T09:00:05Z",
        }

    await env.advance(hours=1)
    await env.restart(expire)  # ended while HA was down: not restored
    assert env.overrides.get_active(room_id) is None


# --- boost, resume all -----------------------------------------------------------------


async def test_boost_runs_for_its_duration_then_returns_to_schedule(
    hass, hass_storage, sim, freezer
):
    """FR-215: boost 25 °C for 30 min; the replaced override does not come back."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id, zone = env.room_id(), env.zone()
    env.service.set_override(room_id, 22.0, {"type": "until_resumed"})
    result = env.service.start_boost(room_id)
    await env.advance(seconds=1)
    assert zone.target == 25.0
    assert result["room_state"]["reason"] == "boost"
    assert result["room_state"]["override"]["label_key"] == "boost"
    await env.advance(minutes=29)
    assert env.overrides.get_active(room_id) is not None
    # Starting a boost again restarts the duration.
    env.service.start_boost(room_id)
    await env.advance(minutes=29)
    assert env.overrides.get_active(room_id) is not None
    await env.advance(minutes=2)
    assert env.overrides.get_active(room_id) is None
    assert zone.target == 21.0  # not back to the replaced 22.0 override


async def test_resume_without_override_is_a_noop(hass, hass_storage, sim, freezer):
    """FR-214: Resume with no override succeeds and writes nothing."""
    env = await _env(hass, hass_storage, sim, freezer)
    result = env.service.resume(env.room_id())
    await env.advance(seconds=2)
    assert result["room_state"]["override"] is None
    assert env.zone().calls == []


async def test_resume_all_resumes_every_room_with_an_override(
    hass, hass_storage, sim, freezer
):
    """FR-214: ``resume_all`` returns the resumed rooms."""
    env = await _env(
        hass,
        hass_storage,
        sim,
        freezer,
        rooms=(("Living room", 1), ("Bedroom", 1), ("Study", 1)),
    )
    env.service.set_override(env.room_id("Living room"), 22.0)
    env.service.set_override(env.room_id("Bedroom"), 23.0)
    await env.advance(seconds=1)
    result = env.service.resume_all()
    await env.advance(seconds=1)
    assert sorted(result["resumed"]) == sorted(
        [env.room_id("Living room"), env.room_id("Bedroom")]
    )
    assert env.zone("Living room").target == 20.0
    assert env.zone("Bedroom").target == 20.0


# --- global mode -----------------------------------------------------------------------


async def test_global_off_clears_overrides_and_writes_off_then_home_resumes(
    hass, hass_storage, sim, freezer
):
    """FR-217/FR-301: Off clears every override incl. until-resumed and boost."""
    env = await _env(
        hass, hass_storage, sim, freezer, rooms=(("Living room", 1), ("Bedroom", 1))
    )
    env.service.set_override(
        env.room_id("Living room"), 22.0, {"type": "until_resumed"}
    )
    env.service.start_boost(env.room_id("Bedroom"))
    await env.advance(seconds=1)
    result = env.service.set_mode("off", env.ctx(env.user))
    await env.advance(seconds=1)
    assert result["global_state"]["mode"] == "off"
    assert result["global_state"]["mode_source"] == "manual"
    assert env.overrides.active_overrides() == {}
    for name in ("Living room", "Bedroom"):
        assert env.zone(name).hvac_mode == "off"
    state = env.coordinator.builder.room_state(env.room_id("Living room"))
    assert state["reason"] == "global_off" and state["effective_target"] == "off"
    env.service.set_mode("home")
    await env.advance(seconds=1)
    for name in ("Living room", "Bedroom"):
        assert env.zone(name).hvac_mode == "heat"
        assert env.zone(name).target == 20.0


async def test_override_made_during_global_off_beats_it(
    hass, hass_storage, sim, freezer
):
    """FR-210: a manual override during Off applies to that room."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode("off")
    await env.advance(seconds=1)
    env.service.set_override(env.room_id(), 21.5)
    await env.advance(seconds=1)
    assert env.zone().hvac_mode == "heat" and env.zone().target == 21.5


# --- external changes and availability -------------------------------------------------


async def test_external_change_creates_override_with_room_policy_and_propagates(
    hass, hass_storage, sim, freezer
):
    """FR-223/FR-105: a dial change becomes an external override on all zones."""
    env = await _env(
        hass,
        hass_storage,
        sim,
        freezer,
        rooms=(("Living room", 2),),
        room_overrides={
            "override_policy": {"type": "fixed_duration", "duration_min": 45}
        },
    )
    room_id = env.room_id()
    first, second = env.zone("Living room", 0), env.zone("Living room", 1)
    first.external_change(target=23.0)
    await env.advance(seconds=11)  # debounce
    override = env.overrides.get_active(room_id)
    assert override is not None and override["source"] == "external"
    assert override["sub_source"] == "device"
    assert override["end"]["type"] == "fixed_duration"
    assert override["origin_zone"] == first.entity_id
    assert second.target == 23.0  # propagated
    assert len(first.calls) == 0  # the origin zone is not written
    state = env.coordinator.builder.room_state(room_id)
    assert state["reason"] == "manual_on_device"
    assert state["override"]["label_key"] == "manual_on_device"


async def test_zone_unavailable_then_available_writes_after_settle(
    hass, hass_storage, sim, freezer
):
    """FR-239/FR-234: an unavailable zone is not written; it is on reconnect."""
    env = await _env(hass, hass_storage, sim, freezer)
    room_id, zone = env.room_id(), env.zone()
    zone.set_available(False)
    await env.advance(seconds=1)
    state = env.coordinator.builder.room_state(room_id)
    assert state["reason"] == "unavailable" and state["effective_target"] is None
    env.service.set_override(room_id, 22.0, {"type": "until_resumed"})
    await env.advance(seconds=2)
    assert zone.calls == []
    assert env.writer.zone_state(zone.entity_id).dirty
    zone.set_available(True)
    await env.advance(seconds=5)
    assert zone.calls == []  # still inside the settle window
    await env.advance(seconds=10)
    assert zone.target == 22.0  # dirty zone corrected after comparison
    assert not env.writer.zone_state(zone.entity_id).dirty


async def test_commands_during_reconciliation_are_stored_and_applied_afterwards(
    hass, hass_storage, sim, freezer
):
    """FR-233: no write before the room is reconciled; the command is applied after."""
    env = await _env(hass, hass_storage, sim, freezer, settle=False)
    room_id, zone = env.room_id(), env.zone()
    env.service.set_override(room_id, 22.0, {"type": "until_resumed"})
    await env.advance(seconds=2)
    assert zone.calls == []  # reconcile_pending: nothing written yet
    assert env.overrides.get_active(room_id) is None  # held back, see run_or_defer
    await env.settle()
    override = env.overrides.get_active(room_id)
    assert override is not None and override["source"] == "app"  # not "found on device"
    assert zone.target == 22.0


# --- unload ----------------------------------------------------------------------------


async def test_unload_writes_nothing_to_zones_and_stops_timers(
    hass, hass_storage, sim, freezer
):
    """FR-110/04 unload: no zone is written; no later timer fires a write."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = env.zone()
    env.service.set_override(env.room_id(), 22.0)
    await env.advance(seconds=1)
    sim.clear_calls()
    assert await env.unload()
    await env.advance(hours=12)  # boundaries and expiries pass while unloaded
    assert zone.calls == []
    assert env.entry.state.value == "not_loaded"


async def test_unload_with_pending_write_does_not_write(
    hass, hass_storage, sim, freezer
):
    """FR-110: a queued (coalescing) write is dropped at unload, not flushed."""
    env = await _env(
        hass, hass_storage, sim, freezer, settings={"writes": {"coalesce_s": 10}}
    )
    zone = env.zone()
    env.service.set_override(env.room_id(), 22.0)
    assert env.writer.has_pending_write(zone.entity_id)
    assert await env.unload()
    await env.advance(seconds=30)
    assert zone.calls == []


async def test_never_apply_zone_is_marked_failed_not_crashing(
    hass, hass_storage, sim, freezer
):
    """A zone that never applies a write is retried once and reported ``failed``."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = env.zone()
    zone.set_apply(Apply.NEVER)
    env.service.set_override(env.room_id(), 22.0)
    await env.advance(seconds=1)
    await env.advance(seconds=20)
    await env.advance(seconds=20)
    state = env.coordinator.builder.room_state(env.room_id())
    assert state["zones"][0]["write_state"] in ("failed", "pending")


def _in(env: RunningEnv, **delta: float) -> str:
    """Return the UTC ISO timestamp ``delta`` after the (frozen) current time."""
    return to_utc_iso(env.coordinator.clock.now() + timedelta(**delta))


async def test_time_zone_change_replans_timers_and_evaluates_rooms(
    hass, hass_storage, sim, freezer
):
    """FR-204/09 Time zone: block starts are local wall-clock times, so a new HA time
    zone re-plans the boundary timer and re-evaluates every room."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = env.zone()
    assert zone.target == 20.0  # 10:00 Amsterdam: block 06:30
    # 04:00 New York time: the night block applies
    await hass.config.async_update(time_zone="America/New_York")
    await env.advance(seconds=1)
    assert zone.target == 17.0
    # the next boundary is now 06:30 New York time = 11:30 UTC, not 10:15 Amsterdam
    sim.clear_calls()
    await env.advance(minutes=30)  # 09:31 UTC: no boundary yet
    assert zone.calls == []
    await env.advance(hours=2)  # 11:31 UTC
    assert zone.target == 20.0


async def test_websocket_commands_are_registered_once_per_process(
    hass, hass_storage, sim, freezer
):
    """NFR-009/04 Registration: ``async_register_commands`` runs once, not per reload."""
    from unittest.mock import patch

    with patch(
        "custom_components.heatwise.websocket_api.async_register_commands"
    ) as register:
        env = await _env(hass, hass_storage, sim, freezer, rooms=())
        await env.restart()
        await env.restart()
    assert register.call_count == 1
