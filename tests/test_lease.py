"""Lease renewal scheduler (09 § Lease pattern, ADR-012).

Covers FR-227 (renewal after interval minus jitter), FR-228 (modes, never generic),
FR-229 (``lease_config_invalid``), FR-230 (retry schedule, ``lease_renewal_failing``),
NFR-201 (at most one renewal per ~90 min in steady state). Hardware assumptions:
HV-02/HV-03 (does a same-value re-send renew Tado's timer?), HV-04 (nudge).
"""

from __future__ import annotations

from datetime import timedelta

from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir
import pytest

from custom_components.heatwise.const import (
    DOMAIN,
    OFF,
    NoticeCode,
    WriteReason,
    ZoneProfile,
)
from custom_components.heatwise.engine.lease import RETRY_DELAYS_S
from custom_components.heatwise.engine.values import lease_jitter
from tests.harness import SimHeating
from tests.harness.write_path import (
    WriteEnv,
    async_advance,
    async_flush,
    async_make_write_env,
)


async def _written_env(
    hass: HomeAssistant, sim: SimHeating, freezer, **kwargs
) -> WriteEnv:
    """Env with one verified write of E, then the lease manager started."""
    settings = kwargs.pop("settings", {})
    settings = {
        **settings,
        "writes": {"max_per_zone_per_hour": 60, **settings.get("writes", {})},
    }
    env = await async_make_write_env(hass, sim, settings=settings, **kwargs)
    env.request(WriteReason.OVERRIDE)  # not delayed in aligned mode
    await env.writer.async_wait_idle()
    await async_advance(hass, freezer, seconds=15)  # verified
    await env.lease.async_start()
    sim.clear_calls()
    return env


async def test_renew_same_after_interval_minus_jitter(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-227: the renewal re-sends E (heat + same setpoint) at interval - jitter."""
    env = await _written_env(hass, sim, freezer, target=21.0)
    zs = env.zs()
    jitter = lease_jitter(env.zone.entity_id, 5)
    assert zs.last_write_ok_at is not None
    assert zs.lease_due_at == zs.last_write_ok_at + timedelta(minutes=90) - jitter
    assert env.lease.next_due(env.zone.entity_id) == zs.lease_due_at

    await async_advance(hass, freezer, minutes=84)
    assert env.zone.calls == []  # not yet: interval 90 - at most 5 min jitter
    await async_advance(hass, freezer, minutes=7)
    await env.writer.async_wait_idle()
    assert [(c.service, c.data) for c in env.zone.calls] == [
        ("set_hvac_mode", {"hvac_mode": "heat"}),
        ("set_temperature", {"temperature": 21.0}),
    ]
    assert env.zs().last_cmd.reason is WriteReason.LEASE

    # any write restarts the clock, so the next renewal is ~90 min later again
    sim.clear_calls()
    await async_advance(hass, freezer, minutes=80)
    assert env.zone.calls == []
    await async_advance(hass, freezer, minutes=15)
    await env.writer.async_wait_idle()
    assert len(env.zone.calls) == 2
    await env.async_stop()


async def test_a_transition_write_restarts_the_lease(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Renewal schedule: any successful write restarts the zone's lease clock."""
    env = await _written_env(hass, sim, freezer, target=21.0)
    await async_advance(hass, freezer, minutes=60)
    env.engine.set(env.room_id, 19.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    sim.clear_calls()
    await async_advance(hass, freezer, minutes=50)  # 110 min after the first write
    assert env.zone.calls == []
    await async_advance(hass, freezer, minutes=45)
    await env.writer.async_wait_idle()
    assert env.zs().last_cmd.reason is WriteReason.LEASE
    assert env.zone.target == 19.0
    await env.async_stop()


async def test_jitter_spreads_zones_deterministically(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-227: jitter comes from a hash of the entity id: stable and spread out."""
    env = await _written_env(hass, sim, freezer, zones=4)
    offsets = [env.zs(z).lease_due_at - env.zs(z).last_write_ok_at for z in env.zones]
    assert all(timedelta(minutes=85) <= o <= timedelta(minutes=90) for o in offsets)
    assert len(set(offsets)) > 1
    assert offsets == [
        timedelta(minutes=90) - lease_jitter(z.entity_id, 5) for z in env.zones
    ]
    await env.async_stop()


async def test_renew_nudge_writes_down_then_target(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-228 / 09 Nudge renewal: T - delta first, hold, then T (both full sequences)."""
    env = await _written_env(
        hass,
        sim,
        freezer,
        target=21.0,
        settings={
            "lease": {"mode": "renew_nudge", "nudge_delta_c": 0.5, "nudge_hold_s": 5}
        },
    )
    await async_advance(hass, freezer, minutes=91)
    temps = [
        c.data["temperature"] for c in env.zone.calls if c.service == "set_temperature"
    ]
    assert temps == [20.5]  # nudge written, restore not yet
    modes = [
        c.data["hvac_mode"] for c in env.zone.calls if c.service == "set_hvac_mode"
    ]
    assert modes == ["heat"]
    await async_advance(hass, freezer, seconds=6)
    await env.writer.async_wait_idle()
    temps = [
        c.data["temperature"] for c in env.zone.calls if c.service == "set_temperature"
    ]
    assert temps == [20.5, 21.0]
    assert env.zone.target == 21.0
    assert env.zs().last_cmd.reason is WriteReason.LEASE
    await env.async_stop()


async def test_renew_nudge_goes_up_at_the_zone_minimum(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09: nudge + delta if T - delta would fall below the zone minimum."""
    env = await _written_env(
        hass,
        sim,
        freezer,
        target=5.0,
        settings={"lease": {"mode": "renew_nudge"}},
    )
    await async_advance(hass, freezer, minutes=91)
    temps = [
        c.data["temperature"] for c in env.zone.calls if c.service == "set_temperature"
    ]
    assert temps == [5.5]
    await env.async_stop()


async def test_renew_nudge_in_off_uses_the_frost_setpoint(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Terms: under renew_nudge the Off of a Tado zone is heat + frost, nudged too."""
    env = await _written_env(
        hass, sim, freezer, target=OFF, settings={"lease": {"mode": "renew_nudge"}}
    )
    assert env.zone.state.state == "heat"
    assert env.zone.target == 10.0
    await async_advance(hass, freezer, minutes=91)
    temps = [
        c.data["temperature"] for c in env.zone.calls if c.service == "set_temperature"
    ]
    assert temps == [9.5]
    await async_advance(hass, freezer, seconds=6)
    await env.writer.async_wait_idle()
    assert env.zone.target == 10.0
    await env.async_stop()


async def test_renewal_continues_in_off(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Renewal schedule: renewals continue in Off blocks / global Off."""
    env = await _written_env(hass, sim, freezer, target=OFF)
    assert env.zone.hvac_mode == "off"
    await async_advance(hass, freezer, minutes=91)
    await env.writer.async_wait_idle()
    assert [(c.service, c.data) for c in env.zone.calls] == [
        ("set_hvac_mode", {"hvac_mode": "off"})
    ]
    await env.async_stop()


@pytest.mark.parametrize(
    ("mode", "profile"),
    [
        ("aligned", ZoneProfile.TADO_HOMEKIT.value),
        ("disabled", ZoneProfile.TADO_HOMEKIT.value),
        ("renew_same", ZoneProfile.GENERIC.value),
        ("renew_nudge", ZoneProfile.GENERIC.value),
    ],
)
async def test_no_renewals_for_aligned_disabled_or_generic(
    hass: HomeAssistant, sim: SimHeating, freezer, mode: str, profile: str
) -> None:
    """FR-228: aligned/disabled never renew, generic zones are never renewed."""
    env = await _written_env(
        hass, sim, freezer, profile=profile, settings={"lease": {"mode": mode}}
    )
    assert env.zs().lease_due_at is None
    assert env.lease.next_due(env.zone.entity_id) is None
    await async_advance(hass, freezer, hours=5)
    assert env.zone.calls == []
    await env.async_stop()


async def test_renewal_failure_retries_and_raises_issue(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-230: failed renewals retry (30 s, 2 min, ...) and raise the issue at 3 failures."""
    assert RETRY_DELAYS_S[:3] == (30.0, 120.0, 300.0)
    env = await _written_env(hass, sim, freezer, target=21.0)
    registry = ir.async_get(hass)
    issue_id = f"lease_renewal_failing_{env.zone.entity_id}"
    env.zone.fail_next_calls(9)  # 3 series x (1 try + 2 writer retries)
    await async_advance(hass, freezer, minutes=91)
    seen = []
    for _ in range(120):
        await async_advance(hass, freezer, seconds=10)
        seen.append(env.zs().consecutive_failures)
        if registry.async_get_issue(DOMAIN, issue_id) is not None:
            break
    assert registry.async_get_issue(DOMAIN, issue_id) is not None
    assert env.zs().consecutive_failures >= 3
    assert NoticeCode.LEASE_FAILING in env.notice_codes()
    assert max(seen) >= 3

    # the next retry succeeds; a verified write clears the failures and the issue
    for _ in range(80):
        await async_advance(hass, freezer, seconds=10)
        if registry.async_get_issue(DOMAIN, issue_id) is None:
            break
    assert registry.async_get_issue(DOMAIN, issue_id) is None
    assert env.zs().consecutive_failures == 0
    assert not env.zs().dirty
    await env.async_stop()


async def test_renewal_skipped_when_unavailable_marks_dirty_without_retry_loop(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Renewal failure: unavailable at renewal -> no write, dirty; reconnect re-arms."""
    env = await _written_env(hass, sim, freezer, target=21.0)
    env.zone.set_available(False)
    await async_advance(hass, freezer, minutes=91)
    assert env.zone.calls == []
    assert env.zs().dirty
    await async_advance(hass, freezer, hours=1)  # no retry loop while unavailable
    assert env.zone.calls == []
    assert env.lease.next_due(env.zone.entity_id) is None

    env.zone.set_available(True)
    env.zs().available = True
    env.lease.arm_zone(env.zone.entity_id)  # what the reconnect comparison does
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert env.zone.calls, "a renewal is made once the zone is back (due has passed)"
    assert not env.zs().dirty
    await env.async_stop()


async def test_pending_zones_are_not_armed_until_reconciled(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09 Startup procedure: lease timers start after the room's comparison."""
    env = await async_make_write_env(hass, sim, reconciled=False)
    await env.lease.async_start()
    await async_flush(hass)
    assert env.zone.calls == []
    assert env.lease.next_due(env.zone.entity_id) is None
    env.zs().reconcile_pending = False
    env.zs().available = True
    env.lease.arm_zone(env.zone.entity_id)  # unknown last_write_ok_at: renew now
    await async_flush(hass)
    await env.writer.async_wait_idle()
    assert env.zone.calls  # same-value renewal after the comparison
    assert env.zs().last_cmd.reason is WriteReason.LEASE
    await env.async_stop()


@pytest.mark.parametrize(
    ("mode", "interval", "timer", "invalid"),
    [
        ("renew_same", 101, 120, True),
        ("renew_nudge", 101, 120, True),
        ("renew_same", 100, 120, False),
        ("aligned", 101, 120, False),
        ("disabled", 700, 120, False),
    ],
)
async def test_lease_config_invalid_issue(
    hass: HomeAssistant,
    sim: SimHeating,
    *,
    mode: str,
    interval: int,
    timer: int,
    invalid: bool,
) -> None:
    """FR-229: interval_min > timer_min - 20 in a renewing mode raises the issue."""
    env = await async_make_write_env(
        hass,
        sim,
        settings={
            "lease": {"mode": mode, "interval_min": interval, "timer_min": timer}
        },
    )
    env.lease.check_config()
    registry = ir.async_get(hass)
    assert (
        registry.async_get_issue(DOMAIN, "lease_config_invalid") is not None
    ) == invalid
    env.data["settings"]["lease"].update({"mode": "disabled"})
    env.lease.check_config()
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is None
    await env.async_stop()
