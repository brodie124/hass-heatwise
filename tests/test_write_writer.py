"""Zone writer: sequence, queue, budget, verification, gating (09 § Write rules).

Covers FR-236 (heat before setpoint, one own context), FR-237 (clamp/step), FR-238
(verify, retry once, notice, issue), FR-239 (unavailable never written, dirty), FR-233
(no write before reconciliation), NFR-201/NFR-202 (triggers only, one queue, spacing,
coalescing, timeout, budget). Hardware assumptions: HV-07 (Off revert), HV-09.
"""

from __future__ import annotations

import asyncio

from homeassistant.core import Context, HomeAssistant, ServiceCall, callback
from homeassistant.helpers import issue_registry as ir
import pytest

from custom_components.heatwise.const import (
    DOMAIN,
    OFF,
    HvacCmdMode,
    NoticeCode,
    WriteReason,
    ZoneProfile,
    ZoneWriteState,
)
from custom_components.heatwise.engine.reconcile import HeatwiseReconciler
from custom_components.heatwise.engine.types import Reconciler, ZoneWriter
from custom_components.heatwise.models import Room
from tests.harness import Apply, SimHeating
from tests.harness.write_path import (
    WriteEnv,
    async_advance,
    async_flush,
    async_make_write_env,
)


def _calls(env: WriteEnv, index: int = 0) -> list[tuple[str, dict]]:
    return [(c.service, c.data) for c in env.zones[index].calls]


async def test_conforms_to_protocols(hass: HomeAssistant, sim: SimHeating) -> None:
    """The implementations satisfy the p4/p5 Protocols structurally."""
    env = await async_make_write_env(hass, sim)
    assert isinstance(env.writer, ZoneWriter)
    assert isinstance(env.reconciler, Reconciler)
    assert isinstance(env.reconciler, HeatwiseReconciler)


async def test_tado_numeric_write_sends_heat_first_with_one_context(
    hass: HomeAssistant, sim: SimHeating, hass_admin_user
) -> None:
    """FR-236: set_hvac_mode heat then set_temperature, same own context, user passed on."""
    env = await async_make_write_env(hass, sim)
    trigger = Context(user_id=hass_admin_user.id)
    env.engine.set(env.room_id, 21.0)
    env.request(WriteReason.OVERRIDE, context=trigger, user_initiated=True)
    await env.writer.async_wait_idle()
    await async_flush(hass)

    calls = env.zone.calls
    assert [c.service for c in calls] == ["set_hvac_mode", "set_temperature"]
    assert calls[0].data == {"hvac_mode": "heat"}
    assert calls[1].data == {"temperature": 21.0}
    assert calls[0].context is not None
    assert calls[0].context.id == calls[1].context.id
    assert calls[0].context.user_id == hass_admin_user.id
    assert calls[0].context.parent_id == trigger.id
    assert env.writer.is_own_context(env.zone.entity_id, calls[0].context.id)
    assert env.zone.target == 21.0
    assert env.zone.hvac_mode == "heat"


async def test_last_cmd_is_set_before_the_service_call(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 Per-zone tracking: the synchronous echo can be matched against last_cmd."""
    env = await async_make_write_env(hass, sim)
    seen: list[tuple[float | None, str]] = []

    @callback
    def _on_state(event) -> None:
        zs = env.writer.zone_state(env.zone.entity_id)
        assert zs is not None and zs.last_cmd is not None
        ctx = event.data["new_state"].context
        seen.append((zs.last_cmd.target, ctx.id))

    hass.bus.async_listen("state_changed", _on_state)
    env.engine.set(env.room_id, 22.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_flush(hass)

    assert seen, "the echo must have been observed"
    # the first echo (after set_hvac_mode heat) already sees the NEW target in last_cmd
    assert all(target == 22.0 for target, _ctx in seen)
    assert env.zs().last_cmd is not None
    assert env.zs().last_cmd.reason is WriteReason.TRANSITION


async def test_generic_zone_skips_heat_first_when_already_heating(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 Hardware profiles: generic zones only get heat when not heating / was Off."""
    env = await async_make_write_env(hass, sim, profile=ZoneProfile.GENERIC.value)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert [c.service for c in env.zone.calls] == ["set_temperature"]

    env.zone.external_change(hvac_mode="off")
    env.zs().accepted = None
    env.engine.set(env.room_id, 19.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert [c.service for c in env.zone.calls][-2:] == [
        "set_hvac_mode",
        "set_temperature",
    ]


async def test_clamp_and_step_per_zone(hass: HomeAssistant, sim: SimHeating) -> None:
    """FR-237: the zone's own min/max apply and the value stays on the 0.5 step."""
    env = await async_make_write_env(
        hass, sim, zone_options={"min_temp": 7.0, "max_temp": 22.0}
    )
    env.engine.set(env.room_id, 25.0)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.target == 22.0
    env.engine.set(env.room_id, 8.3)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.target == 8.5


async def test_off_strategies(hass: HomeAssistant, sim: SimHeating) -> None:
    """09 Off writes: hvac_off by default, frost setpoint variant on request."""
    env = await async_make_write_env(hass, sim, target=OFF)
    env.request()
    await env.writer.async_wait_idle()
    assert [(c.service, c.data) for c in env.zone.calls] == [
        ("set_hvac_mode", {"hvac_mode": "off"})
    ]
    assert env.zone.hvac_mode == "off"
    assert env.zs().last_cmd.hvac_mode is HvacCmdMode.OFF
    assert env.zs().last_cmd.target is None

    frost = await async_make_write_env(
        hass, sim, target=OFF, settings={"general": {"off_strategy": "frost_setpoint"}}
    )
    frost.request()
    await frost.writer.async_wait_idle()
    assert [(c.service, c.data) for c in frost.zone.calls] == [
        ("set_hvac_mode", {"hvac_mode": "heat"}),
        ("set_temperature", {"temperature": 10.0}),
    ]


async def test_no_write_when_target_equals_last_cmd(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 When writes happen (a): only E != last_cmd writes; same trigger twice writes once."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    count = len(env.zone.calls)
    env.request()
    env.request(WriteReason.MODE_CHANGE)
    await env.writer.async_wait_idle()
    assert len(env.zone.calls) == count


async def test_no_target_no_write(hass: HomeAssistant, sim: SimHeating) -> None:
    """Room disabled / no target (reason disabled): nothing is written."""
    env = await async_make_write_env(hass, sim, target=None)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == []


async def test_coalescing(hass: HomeAssistant, sim: SimHeating, freezer) -> None:
    """NFR-202: triggers within writes.coalesce_s produce one evaluation / write."""
    env = await async_make_write_env(hass, sim, settings={"writes": {"coalesce_s": 2}})
    env.engine.set(env.room_id, 21.0)
    env.request(WriteReason.MODE_CHANGE)
    await async_advance(hass, freezer, seconds=1)
    env.engine.set(env.room_id, 22.0)
    env.request(WriteReason.TRANSITION)
    await async_advance(hass, freezer, seconds=0.5)
    assert env.zone.calls == []
    assert env.writer.has_pending_write(env.zone.entity_id)
    await async_advance(hass, freezer, seconds=1)
    assert [c.service for c in env.zone.calls] == ["set_hvac_mode", "set_temperature"]
    assert env.zone.target == 22.0  # one write with the final value


async def test_spacing_between_service_calls(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """NFR-202: at least writes.spacing_ms between two calls, one queue for all zones."""
    env = await async_make_write_env(
        hass, sim, zones=2, settings={"writes": {"spacing_ms": 500}}
    )
    env.engine.set(env.room_id, 21.0)
    env.request()
    await async_flush(hass)
    assert len(sim.calls) == 1  # first call goes out at once, the rest waits
    await async_advance(hass, freezer, milliseconds=400)
    assert len(sim.calls) == 1
    await async_advance(hass, freezer, milliseconds=150)
    assert len(sim.calls) == 2
    for _ in range(4):
        await async_advance(hass, freezer, milliseconds=500)
    assert len(sim.calls) == 4
    assert [c.entity_id for c in sim.calls] == [
        env.zones[0].entity_id,
        env.zones[0].entity_id,
        env.zones[1].entity_id,
        env.zones[1].entity_id,
    ]


async def test_user_initiated_is_queued_ahead_of_automatic(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """NFR-202: user writes jump ahead of automatic ones in the FIFO queue."""
    env = await async_make_write_env(
        hass, sim, zones=3, settings={"writes": {"spacing_ms": 500}}
    )
    env.engine.set(env.room_id, 21.0)
    env.request()  # automatic, all three zones
    await async_flush(hass)
    env.request(
        WriteReason.OVERRIDE, user_initiated=True, zones=[env.zones[2]]
    )  # upgrade z3
    await async_flush(hass)
    for _ in range(8):
        await async_advance(hass, freezer, milliseconds=500)
    order = [c.entity_id for c in sim.calls]
    first = env.zones[0].entity_id
    assert order == [
        first,
        first,
        env.zones[2].entity_id,
        env.zones[2].entity_id,
        env.zones[1].entity_id,
        env.zones[1].entity_id,
    ]


async def test_service_timeout_then_retry(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09: every call is wrapped in writes.service_timeout_s; failures retry after 5 s."""
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"service_timeout_s": 3, "retries": 1}}
    )
    env.engine.set(env.room_id, 21.0)
    started: list[str] = []

    async def hang(call: ServiceCall) -> None:
        started.append(call.service)
        await asyncio.Event().wait()

    hass.services.async_register("climate", "set_hvac_mode", hang)
    env.request()
    await async_flush(hass)
    assert started == ["set_hvac_mode"]
    await async_advance(hass, freezer, seconds=3)  # timeout fires
    assert env.zs().write_state is ZoneWriteState.PENDING  # a retry is waiting
    assert env.writer.has_pending_write(env.zone.entity_id)
    await async_advance(hass, freezer, seconds=5)  # retry after 5 s ...
    assert started == ["set_hvac_mode", "set_hvac_mode"]
    await async_advance(hass, freezer, seconds=3)  # ... times out again: gives up
    assert env.zs().write_state is ZoneWriteState.FAILED
    assert env.zs().dirty
    assert NoticeCode.WRITE_FAILED in env.notice_codes()
    assert env.zone.calls == []  # the valve never saw a call


async def test_service_failure_retries_then_marks_dirty_and_fails(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Verification and retry: retries writes.retries times (5 s, 30 s), then dirty."""
    env = await async_make_write_env(hass, sim)
    env.zone.fail_next_calls(6)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await async_flush(hass)
    assert len(env.zone.calls) == 1
    await async_advance(hass, freezer, seconds=5)
    assert len(env.zone.calls) == 2
    await async_advance(hass, freezer, seconds=30)
    assert len(env.zone.calls) == 3
    zs = env.zs()
    assert zs.dirty
    assert zs.write_state is ZoneWriteState.FAILED
    assert zs.consecutive_failures == 1
    assert NoticeCode.WRITE_FAILED in env.notice_codes()
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.FAILED
    assert env.data["zone_state"][env.zone.entity_id]["dirty"] is True


async def test_service_failure_recovers_on_retry(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """A transient failure is retried and the write then succeeds."""
    env = await async_make_write_env(hass, sim)
    env.zone.fail_next_calls(1)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await async_flush(hass)
    assert env.zone.target == 18.0
    await async_advance(hass, freezer, seconds=5)
    await env.writer.async_wait_idle()
    assert env.zone.target == 21.0
    assert not env.zs().dirty
    assert env.zs().last_write_ok_at is not None


async def test_verification_success(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-238: after verify_delay_s the state is compared with last_cmd."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zs().last_verified_at is None
    await async_advance(hass, freezer, seconds=15)
    assert env.zs().last_verified_at is not None
    assert env.zs().consecutive_failures == 0
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.OK


async def test_verification_retry_once_then_fail_and_issue(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-238: one verify_retry, then a notice; 3 in a row raise write_failing_<id>."""
    env = await async_make_write_env(
        hass, sim, zone_options={"apply": Apply.NEVER}, target=21.0
    )
    registry = ir.async_get(hass)
    issue_id = f"write_failing_{env.zone.entity_id}"
    for series in range(3):
        env.engine.set(env.room_id, 21.0 + series)
        env.request()
        await env.writer.async_wait_idle()
        before = len(env.zone.calls)
        await async_advance(hass, freezer, seconds=15)  # mismatch -> verify_retry
        await env.writer.async_wait_idle()
        assert len(env.zone.calls) > before
        assert env.zs().last_cmd.reason is WriteReason.VERIFY_RETRY
        await async_advance(hass, freezer, seconds=15)  # still mismatch -> failed
        assert env.zs().write_state is ZoneWriteState.FAILED
        assert env.zs().consecutive_failures == series + 1
        assert (registry.async_get_issue(DOMAIN, issue_id) is not None) == (series == 2)
    assert env.notice_codes().count(NoticeCode.WRITE_FAILED) == 3

    # a verified write clears the failure series and the Repairs issue
    env.zone.set_apply(Apply.IMMEDIATE)
    env.engine.set(env.room_id, 15.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_advance(hass, freezer, seconds=15)
    assert env.zs().consecutive_failures == 0
    assert registry.async_get_issue(DOMAIN, issue_id) is None


async def test_p12_off_revert_is_retried_with_heat_first(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """HV-07 (assumption): heat-before-setpoint avoids the simulated P12 revert to Off."""
    env = await async_make_write_env(
        hass, sim, zone_options={"initial_hvac_mode": "off", "off_revert_delay": 7.0}
    )
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_advance(hass, freezer, seconds=8)
    assert env.zone.hvac_mode == "heat"  # no revert: the mode was set first
    await async_advance(hass, freezer, seconds=8)  # verification passes, no retry
    assert env.zs().last_verified_at is not None
    assert env.zs().last_cmd.reason is WriteReason.TRANSITION


async def test_unavailable_zone_is_never_written_and_marked_dirty(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """FR-239: an unavailable zone is skipped and flagged dirty (persisted)."""
    env = await async_make_write_env(hass, sim)
    env.zone.set_available(False)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == []
    assert env.zs().dirty
    assert env.data["zone_state"][env.zone.entity_id]["dirty"] is True


async def test_reconcile_pending_zone_is_never_written_and_not_dirty(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """FR-233: a zone that has not been compared is locked; this is NOT dirty."""
    env = await async_make_write_env(hass, sim, reconciled=False)
    assert env.zs().reconcile_pending
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == []
    assert not env.zs().dirty
    env.zs().reconcile_pending = False
    env.zs().available = True
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.target == 21.0


async def test_disabled_or_deleted_room_is_not_written(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 Queue: no writes after the room is deleted or disabled."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 21.0)
    room: Room = env.room
    room["enabled"] = False
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == []
    room["enabled"] = True
    room["deleted_at"] = "2026-11-22T12:00:00Z"
    env.request()
    await env.writer.async_wait_idle()
    assert env.zone.calls == []


async def test_discard_pending_drops_coalesced_and_queued_work(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """Extra: discard_pending (used after a reconciled override) cancels the write."""
    env = await async_make_write_env(hass, sim, settings={"writes": {"coalesce_s": 2}})
    env.engine.set(env.room_id, 21.0)
    env.request()
    env.writer.discard_pending(env.room_id)
    await async_advance(hass, freezer, seconds=5)
    assert env.zone.calls == []
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.OK


async def test_budget_defers_automatic_but_not_user_writes(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """NFR-202: max_per_zone_per_hour automatic writes; user writes are never blocked."""
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"max_per_zone_per_hour": 6}}
    )
    for i in range(6):
        env.engine.set(env.room_id, 15.0 + i)
        env.request()
        await env.writer.async_wait_idle()
    assert env.zone.target == 20.0
    sent = len(env.zone.calls)
    env.engine.set(env.room_id, 24.0)
    env.request()
    await env.writer.async_wait_idle()
    assert len(env.zone.calls) == sent  # deferred
    assert env.zs().write_state is ZoneWriteState.DEFERRED
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.DEFERRED

    env.engine.set(env.room_id, 23.0)
    env.request(WriteReason.OVERRIDE, user_initiated=True)
    await env.writer.async_wait_idle()
    assert env.zone.target == 23.0  # user write goes through (and counts)

    await async_advance(hass, freezer, hours=1, seconds=5)
    await env.writer.async_wait_idle()
    assert env.zs().write_state is not ZoneWriteState.DEFERRED


async def test_aligned_mode_delays_transition_writes(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Lease modes: aligned delays block-transition writes by aligned_write_delay_s."""
    env = await async_make_write_env(
        hass,
        sim,
        settings={"lease": {"mode": "aligned", "aligned_write_delay_s": 120}},
    )
    env.engine.set(env.room_id, 21.0)
    env.request(WriteReason.TRANSITION)
    await async_advance(hass, freezer, seconds=60)
    assert env.zone.calls == []
    await async_advance(hass, freezer, seconds=61)
    await env.writer.async_wait_idle()
    assert env.zone.target == 21.0
    # other reasons are not delayed
    env.engine.set(env.room_id, 22.0)
    env.request(WriteReason.OVERRIDE, user_initiated=True)
    await env.writer.async_wait_idle()
    assert env.zone.target == 22.0


async def test_primary_write_mode_writes_only_the_primary_zone(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """FR-106 / 09 Value preparation: zone_write_mode = primary writes only primary_zone."""
    env = await async_make_write_env(hass, sim, zones=2)
    env.room["zone_write_mode"] = "primary"
    env.room["primary_zone"] = env.zones[1].entity_id
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    assert env.zones[0].calls == []
    assert env.zones[1].target == 21.0


async def test_override_propagate_adopts_zone_that_already_matches(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """The zone where an external change was seen is not re-written (same value)."""
    env = await async_make_write_env(hass, sim, zones=2)
    env.zones[0].external_change(target=22.0)
    env.engine.set(env.room_id, 22.0)
    env.request(WriteReason.OVERRIDE_PROPAGATE)
    await env.writer.async_wait_idle()
    assert env.zones[0].calls == []
    assert env.zs(env.zones[0]).last_cmd.target == 22.0
    assert env.zones[1].target == 22.0


async def test_zone_state_persistence_shape(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """04 zone_state map: persisted fields, written into the Store with a save request."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    await async_advance(hass, freezer, seconds=15)
    stored = env.data["zone_state"][env.zone.entity_id]
    assert set(stored) == {
        "room_id",
        "last_cmd",
        "last_write_ok_at",
        "last_verified_at",
        "lease_due_at",
        "dirty",
        "consecutive_failures",
    }
    assert stored["room_id"] == env.room_id
    assert stored["last_cmd"]["hvac_mode"] == "heat"
    assert stored["last_cmd"]["target"] == 21.0
    assert stored["last_cmd"]["reason"] == "transition"
    assert stored["last_verified_at"] is not None
    assert stored["lease_due_at"] is not None  # tado zone in renew_same
    assert env.saves


async def test_zone_state_restored_from_store(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """The persisted part comes back on start; runtime flags start fresh."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_wait_idle()
    await env.writer.async_stop()
    again = type(env.writer)(hass, env.clock, env.data, env.engine, save=lambda: None)
    await again.async_start()
    restored = again.zone_state(env.zone.entity_id)
    assert restored is not None
    assert restored.last_cmd is not None
    assert restored.last_cmd.target == 21.0
    assert restored.reconcile_pending  # runtime flag starts set again
    await again.async_stop()


async def test_own_context_ids_are_bounded_and_expire(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Per-zone tracking: last 32 ids, at most 10 minutes."""
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"max_per_zone_per_hour": 60}}
    )
    env.engine.set(env.room_id, 21.0)
    for _ in range(40):
        env.request(WriteReason.LEASE)  # lease renewals always write
        await env.writer.async_wait_idle()
    zs = env.zs()
    assert len(zs.own_context_ids) == 32
    newest = env.zone.calls[-1].context
    oldest = env.zone.calls[0].context
    assert env.writer.is_own_context(env.zone.entity_id, newest.id)
    assert not env.writer.is_own_context(env.zone.entity_id, oldest.id)
    freezer.tick(11 * 60)
    assert not env.writer.is_own_context(env.zone.entity_id, newest.id)


async def test_stop_cancels_pending_work(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """async_stop cancels coalescing timers and writes nothing afterwards."""
    env = await async_make_write_env(hass, sim, settings={"writes": {"coalesce_s": 2}})
    env.engine.set(env.room_id, 21.0)
    env.request()
    await env.writer.async_stop()
    await async_advance(hass, freezer, seconds=10)
    assert env.zone.calls == []
    env.request()  # ignored after stop
    await async_advance(hass, freezer, seconds=10)
    assert env.zone.calls == []


@pytest.mark.parametrize("zones", [1, 3])
async def test_room_write_state_pending_until_all_zones_done(
    hass: HomeAssistant, sim: SimHeating, freezer, zones: int
) -> None:
    """09 Room batching: write_state is pending until every zone of the room is done."""
    env = await async_make_write_env(
        hass, sim, zones=zones, settings={"writes": {"spacing_ms": 500}}
    )
    env.engine.set(env.room_id, 21.0)
    env.request()
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.PENDING
    await async_flush(hass)
    if zones > 1:
        assert env.writer.room_write_state(env.room_id) is ZoneWriteState.PENDING
    for _ in range(8):
        await async_advance(hass, freezer, milliseconds=500)
    assert env.writer.room_write_state(env.room_id) is ZoneWriteState.OK


async def _exhaust_budget(env: WriteEnv) -> None:
    for i in range(6):
        env.engine.set(env.room_id, 15.0 + i)
        env.request()
        await env.writer.async_wait_idle()


async def test_user_write_to_unavailable_zone_stays_user_initiated_on_reconnect(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """NFR-202, 09 Queue: a user's target that had to wait for its zone (unavailable or
    settling) is still a user write when the reconnect write completes it, so the hourly
    budget cannot defer it (SERVER-BUG-1)."""
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"max_per_zone_per_hour": 6}}
    )
    await _exhaust_budget(env)
    env.zone.set_available(False)
    env.engine.set(env.room_id, 23.0)
    env.request(WriteReason.OVERRIDE, user_initiated=True)
    await env.writer.async_wait_idle()
    assert env.zs().dirty
    assert env.zs().user_pending
    env.zone.set_available(True)
    sent = len(env.zone.calls)

    env.request(WriteReason.RECONCILE_WRITE)  # what the reconnect comparison asks for
    await env.writer.async_wait_idle()

    assert len(env.zone.calls) > sent
    assert env.zone.target == 23.0
    assert env.zs().write_state is not ZoneWriteState.DEFERRED
    assert not env.zs().user_pending


async def test_automatic_write_to_unavailable_zone_is_not_user_pending(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """NFR-202: only a user write earns the exemption; an automatic reconnect write is
    still deferred by the budget."""
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"max_per_zone_per_hour": 6}}
    )
    await _exhaust_budget(env)
    env.zone.set_available(False)
    env.engine.set(env.room_id, 23.0)
    env.request()  # a schedule transition, not a user action
    await env.writer.async_wait_idle()
    assert env.zs().dirty
    assert not env.zs().user_pending
    env.zone.set_available(True)
    sent = len(env.zone.calls)

    env.request(WriteReason.RECONCILE_WRITE)
    await env.writer.async_wait_idle()

    assert len(env.zone.calls) == sent
    assert env.zs().write_state is ZoneWriteState.DEFERRED


async def test_discard_pending_clears_the_user_pending_flag(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 Startup procedure: discarding a room's work also drops a waiting user write."""
    env = await async_make_write_env(hass, sim)
    env.zone.set_available(False)
    env.engine.set(env.room_id, 23.0)
    env.request(WriteReason.OVERRIDE, user_initiated=True)
    await env.writer.async_wait_idle()
    assert env.zs().user_pending
    env.writer.discard_pending(env.room_id)
    assert not env.zs().user_pending
