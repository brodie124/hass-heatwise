"""Tado fallback recognizer (09 § Tado-originated changes, TF-1..TF-3; OQ-010).

Covers FR-224. Hardware assumptions (what Tado really does after a lease lapse / an
internet loss): HV-06, HV-12, HV-13 - nothing here is hardware verified.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from homeassistant.core import HomeAssistant
import pytest

from custom_components.heatwise.const import ScheduleKind, ZoneProfile
from custom_components.heatwise.engine.fallback import TadoFallbackRecognizer
from tests.harness import SimHeating
from tests.harness.write_path import WriteEnv, async_make_write_env

NOW = datetime(2026, 11, 22, 14, 0, tzinfo=UTC)


def _fallback_schedule_id(env: WriteEnv) -> str:
    return next(
        s["id"]
        for s in env.data["schedules"].values()
        if s["kind"] == ScheduleKind.FALLBACK.value
    )


async def _env(hass: HomeAssistant, sim: SimHeating, **kwargs) -> WriteEnv:
    env = await async_make_write_env(hass, sim, **kwargs)
    env.room["fallback_schedule_id"] = _fallback_schedule_id(env)
    env.schedules.fallback_targets[env.room_id] = 10.0
    return env


def _check(
    env: WriteEnv,
    *,
    temp: float = 10.0,
    mode: str = "heat",
    at: datetime = NOW,
    burst: bool = False,
) -> bool:
    return env.fallback.is_tado_fallback(env.zs(), mode, temp, at, burst_active=burst)


async def test_no_recorded_fallback_schedule_always_false(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """OQ-010: without a recorded fallback schedule nothing is ever re-asserted."""
    env = await _env(hass, sim)
    env.room["fallback_schedule_id"] = None
    zs = env.zs()
    zs.last_write_ok_at = NOW - timedelta(minutes=125)
    zs.consecutive_failures = 3
    env.schedules.fallback_boundaries[env.room_id] = [NOW]
    assert not _check(env)
    assert not _check(env, burst=True)
    assert env.fallback.fallback_target(env.room_id, NOW) is None
    assert not env.fallback.has_fallback_schedule(env.room_id)


async def test_recorded_in_store_but_schedule_missing_is_false(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """A dangling ``fallback_schedule_id`` or an unset lookup counts as not recorded."""
    env = await _env(hass, sim)
    env.schedules.fallback_targets.clear()  # ScheduleLookup returns None
    env.schedules.fallback_boundaries[env.room_id] = [NOW]
    assert not _check(env)
    env.room["fallback_schedule_id"] = "00000000-0000-4000-8000-000000000000"
    env.schedules.fallback_targets[env.room_id] = 10.0
    assert not _check(env, burst=True)


async def test_tf2_value_equals_fallback_target_near_a_boundary(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """TF-2: value = fallback target (within tolerance) and within +-5 min of a boundary."""
    env = await _env(hass, sim)
    env.schedules.fallback_boundaries[env.room_id] = [NOW + timedelta(minutes=4)]
    assert _check(env)
    assert _check(env, temp=10.1)  # within detection.setpoint_tolerance_c
    assert not _check(env, temp=10.5)  # value differs
    assert not _check(env, mode="off", temp=10.0)  # Off never matches
    env.schedules.fallback_boundaries[env.room_id] = [NOW + timedelta(minutes=6)]
    assert not _check(env)  # timing condition fails -> manual change


async def test_tf2_near_the_lease_expiry_instant(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """TF-2: within +-5 min of last_write_ok_at + lease.timer_min (renewing modes)."""
    env = await _env(hass, sim)
    env.zs().last_write_ok_at = NOW - timedelta(minutes=118)  # expiry at +2 min
    assert _check(env)
    env.zs().last_write_ok_at = NOW - timedelta(minutes=60)
    assert not _check(env)


async def test_tf1_lease_lapse_after_failed_renewals(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """TF-1: failed/skipped renewal + t >= last_write_ok_at + timer - 5 min + value match."""
    env = await _env(hass, sim)
    zs = env.zs()
    zs.last_write_ok_at = NOW - timedelta(minutes=140)  # well after the expiry
    assert not _check(env)  # renewals succeeded as far as we know -> manual
    zs.consecutive_failures = 1
    assert _check(env)
    zs.consecutive_failures = 0
    zs.dirty = True  # a renewal skipped while unavailable
    assert _check(env)
    zs.last_write_ok_at = NOW - timedelta(minutes=100)  # lease still running
    assert not _check(env)


@pytest.mark.parametrize("mode", ["aligned", "disabled"])
async def test_tf1_never_applies_in_aligned_or_disabled_mode(
    hass: HomeAssistant, sim: SimHeating, mode: str
) -> None:
    """09: TF-1 (and the lease-timer clause of TF-2) need a renewing lease mode."""
    env = await _env(hass, sim, settings={"lease": {"mode": mode}})
    zs = env.zs()
    zs.last_write_ok_at = NOW - timedelta(minutes=140)
    zs.consecutive_failures = 5
    zs.dirty = True
    assert not _check(env)
    # TF-2 by fallback boundary still applies in these modes
    env.schedules.fallback_boundaries[env.room_id] = [NOW]
    assert _check(env)


async def test_tf3_burst_needs_only_the_value_condition(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """TF-3: during a burst the fallback value alone is enough."""
    env = await _env(hass, sim)
    assert not _check(env)
    assert _check(env, burst=True)
    assert not _check(env, temp=12.0, burst=True)


async def test_disabled_detection_and_generic_zone_are_false(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """The recognizer is Tado-only and can be switched off (detection.tado_fallback_detection)."""
    env = await _env(hass, sim)
    env.data["settings"]["detection"]["tado_fallback_detection"] = False
    assert not _check(env, burst=True)
    generic = await _env(hass, sim, profile=ZoneProfile.GENERIC.value)
    assert not _check(generic, burst=True)


async def test_fallback_target_helper(hass: HomeAssistant, sim: SimHeating) -> None:
    """``fallback_target`` (used by RM-2) returns the numeric target or None."""
    env = await _env(hass, sim)
    assert env.fallback.fallback_target(env.room_id, NOW) == 10.0
    assert isinstance(env.fallback, TadoFallbackRecognizer)
