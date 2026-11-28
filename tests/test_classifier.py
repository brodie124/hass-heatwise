"""External-change classifier (09 § External-change detection, ADR-013).

Covers FR-220 (plausibility/settle), FR-221 (classification C1-C10), FR-222 (debounce,
final value of the latest zone), FR-223 (external override with source/sub-source),
FR-224 (Tado fallback re-assert), FR-225 (burst), NFR-204. Hardware assumptions: echo
latency / context behaviour HV-10, reconnect bogus values HV-11, sibling propagation
HV-08, burst threshold HV-13.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from homeassistant.core import Context, HomeAssistant
import pytest

from custom_components.heatwise.const import (
    OFF,
    HvacCmdMode,
    NoticeCode,
    OverrideSource,
    OverrideSubSource,
    ScheduleKind,
    WriteReason,
)
from custom_components.heatwise.engine.classifier import (
    ChangeClass,
    Classification,
    ExternalChangeClassifier,
)
from custom_components.heatwise.engine.types import LastCommand, ZoneCommand
from tests.harness import SimHeating, SimZone
from tests.harness.write_path import (
    WriteEnv,
    async_advance,
    async_flush,
    async_make_write_env,
)

HEAT = HvacCmdMode.HEAT
OFF_MODE = HvacCmdMode.OFF


async def _steady(
    hass: HomeAssistant, sim: SimHeating, *, last_target: float = 20.0, **kwargs: Any
) -> WriteEnv:
    """Env where the zone holds ``last_target`` which is also its last command."""
    env = await async_make_write_env(
        hass,
        sim,
        zone_options={"initial_target": last_target},
        target=last_target,
        **kwargs,
    )
    zs = env.zs()
    zs.last_cmd = LastCommand(
        HEAT, last_target, env.clock.now(), WriteReason.TRANSITION
    )
    zs.accepted = ZoneCommand(HEAT, last_target)
    return env


async def _feed(
    env: WriteEnv,
    zone: SimZone | None = None,
    **change: Any,
) -> Classification | None:
    """Apply a simulated change to a zone and feed the classifier with its states."""
    zone = zone or env.zone
    old = env.hass.states.get(zone.entity_id)
    zone.external_change(**change)
    new = env.hass.states.get(zone.entity_id)
    return env.classifier.process_state_change(zone.entity_id, new, old)


def _own_context(env: WriteEnv, zone: SimZone | None = None) -> Context:
    zone = zone or env.zone
    ctx = Context()
    env.zs(zone).own_context_ids[ctx.id] = env.clock.now()
    return ctx


# --- classification table --------------------------------------------------------------


async def test_c1_settle_window_and_implausible_values_are_ignored(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-220 / C1: updates in the settle window and implausible targets are ignored."""
    env = await _steady(hass, sim)
    env.zone.set_available(False)
    assert (
        env.classifier.process_state_change(
            env.zone.entity_id, hass.states.get(env.zone.entity_id), None
        )
        is None
    )
    env.zone.set_available(True)
    result = await _feed(
        env, target=22.0
    )  # right after reconnect: inside settle window
    assert result == Classification(ChangeClass.IGNORED, "C1")
    await async_advance(hass, freezer, seconds=61)
    result = await _feed(env, target=100.0)  # implausible (outside max_temp + 0.5)
    assert result == Classification(ChangeClass.IGNORED, "C1")
    assert not env.classifier.has_candidate(env.room_id)
    await env.async_stop()


async def test_c2_own_context_matching_value_is_an_echo(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C2: own context + value matches last_cmd -> echo, accepted updated."""
    env = await _steady(hass, sim)
    env.zs().last_cmd = LastCommand(HEAT, 21.0, env.clock.now(), WriteReason.TRANSITION)
    result = await _feed(env, target=21.0, context=_own_context(env))
    assert result == Classification(ChangeClass.ECHO, "C2")
    assert env.zs().accepted == ZoneCommand(HEAT, 21.0)
    assert not env.classifier.has_candidate(env.room_id)


async def test_c3_own_context_mismatch_inside_verify_window_is_a_deviation(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C3: only Off or the pre-write value is a deviation, handed to verification."""
    env = await _steady(hass, sim)
    zs = env.zs()
    zs.verify_until = env.clock.now() + timedelta(seconds=15)
    zs.pre_write = ZoneCommand(HEAT, 20.0)
    zs.last_cmd = LastCommand(HEAT, 22.0, env.clock.now(), WriteReason.TRANSITION)
    off = await _feed(env, hvac_mode="off", context=_own_context(env))
    assert off == Classification(ChangeClass.WRITE_DEVIATION, "C3")
    back = await _feed(env, hvac_mode="heat", target=20.0, context=_own_context(env))
    assert back == Classification(ChangeClass.WRITE_DEVIATION, "C3")  # = pre_write
    assert not env.classifier.has_candidate(env.room_id)
    # any other mismatching value is a dial turn, not a failed write
    other = await _feed(env, hvac_mode="heat", target=23.0, context=_own_context(env))
    assert other is not None
    assert other.kind is ChangeClass.EXTERNAL_CANDIDATE
    await env.async_stop()


async def test_own_update_during_an_in_flight_write_is_not_external(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """The intermediate state after ``set_hvac_mode heat`` (call still running) is ours."""
    env = await _steady(hass, sim)
    zs = env.zs()
    zs.last_cmd = LastCommand(HEAT, 22.0, env.clock.now(), WriteReason.TRANSITION)
    zs.in_flight = True
    result = await _feed(env, target=19.0, context=_own_context(env))
    assert result is not None
    assert result.kind is ChangeClass.WRITE_DEVIATION
    assert not env.classifier.has_candidate(env.room_id)


async def test_c4_own_context_mismatch_after_the_window_is_a_candidate(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C4: own context, mismatch, verification window over -> external candidate (device)."""
    env = await _steady(hass, sim)
    env.zs().verify_until = env.clock.now() - timedelta(seconds=1)
    result = await _feed(env, target=22.0, context=_own_context(env))
    assert result == Classification(
        ChangeClass.EXTERNAL_CANDIDATE, "C4", OverrideSubSource.DEVICE
    )
    await env.async_stop()


async def test_c5_late_echo_inside_the_echo_window(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C5: foreign user-less context, value matches last_cmd, <= echo window -> late echo."""
    env = await _steady(hass, sim)
    env.zs().last_cmd = LastCommand(HEAT, 22.0, env.clock.now(), WriteReason.TRANSITION)
    result = await _feed(env, target=22.0)
    assert result == Classification(ChangeClass.LATE_ECHO, "C5")
    assert env.zs().accepted == ZoneCommand(HEAT, 22.0)


async def test_c6_return_to_commanded_cancels_the_candidate(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """C6: matching value after the echo window; a pending candidate is cancelled."""
    env = await _steady(hass, sim, settings={"detection": {"debounce_s": 60}})
    cand = await _feed(env, target=23.0)
    assert cand is not None and cand.rule == "C8"
    assert env.classifier.has_candidate(env.room_id)
    # the value was accepted meanwhile (C6 is only reachable when accepted != last_cmd)
    env.zs().accepted = ZoneCommand(HEAT, 23.0)
    await async_advance(hass, freezer, seconds=16)  # beyond the 15 s echo window
    back = await _feed(env, target=20.0)
    assert back == Classification(ChangeClass.RETURN_TO_COMMANDED, "C6")
    assert not env.classifier.has_candidate(env.room_id)
    await env.async_stop()


async def test_c7_foreign_mismatch_inside_window_off_is_a_deviation(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C7: a Tado revert to Off ~7 s after a write lands here (retried by the writer)."""
    env = await _steady(hass, sim)
    zs = env.zs()
    zs.verify_until = env.clock.now() + timedelta(seconds=10)
    zs.pre_write = ZoneCommand(OFF_MODE, None)
    result = await _feed(env, hvac_mode="off")
    assert result == Classification(ChangeClass.WRITE_DEVIATION, "C7")
    assert not env.classifier.has_candidate(env.room_id)


async def test_c8_foreign_mismatch_outside_the_window_is_a_device_candidate(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """C8: user-less context, mismatch -> external candidate; also inside the window for a
    value that is neither Off nor pre_write (dial turn next to a lease renewal).
    """
    env = await _steady(hass, sim)
    result = await _feed(env, target=22.0)
    assert result == Classification(
        ChangeClass.EXTERNAL_CANDIDATE, "C8", OverrideSubSource.DEVICE
    )
    env.zs().verify_until = env.clock.now() + timedelta(seconds=10)
    env.zs().pre_write = ZoneCommand(HEAT, 20.0)
    again = await _feed(env, target=23.0)
    assert again is not None and again.rule == "C8"
    await env.async_stop()


async def test_c9_c10_other_ha_contexts(
    hass: HomeAssistant, sim: SimHeating, hass_admin_user
) -> None:
    """C9: another HA user / automation mismatch is a candidate; C10: matching is a no-op."""
    env = await _steady(hass, sim)
    user = await _feed(env, target=22.0, user_id=hass_admin_user.id)
    assert user == Classification(
        ChangeClass.EXTERNAL_CANDIDATE, "C9", OverrideSubSource.HA_USER
    )
    auto = await _feed(env, target=23.0, parent_id="parent-ctx")
    assert auto == Classification(
        ChangeClass.EXTERNAL_CANDIDATE, "C9", OverrideSubSource.HA_AUTOMATION
    )
    env.zs().last_cmd = LastCommand(HEAT, 24.0, env.clock.now(), WriteReason.TRANSITION)
    noop = await _feed(env, target=24.0, user_id=hass_admin_user.id)
    assert noop == Classification(ChangeClass.NO_OP, "C10")
    await env.async_stop()


async def test_only_readings_changing_is_not_classified(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """09: only hvac_mode / target changes are classified, readings just update."""
    env = await _steady(hass, sim)
    assert await _feed(env, current_temperature=21.4) is None
    assert not env.classifier.has_candidate(env.room_id)


async def test_pending_zones_are_not_classified(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """Reconciliation compares uncompared zones itself; their updates are ignored."""
    env = await _steady(hass, sim)
    env.zs().reconcile_pending = True
    result = await _feed(env, target=22.0)
    assert result == Classification(ChangeClass.IGNORED, "C1")


# --- debounce and decision -----------------------------------------------------------------


async def test_dial_turns_are_debounced_into_one_override(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-222/FR-223: 19.5 -> 20 -> 20.5 yields ONE external/device override at 20.5."""
    env = await _steady(hass, sim, last_target=19.0, zones=2)
    await _feed(env, target=19.5)
    await async_advance(hass, freezer, seconds=6)
    await _feed(env, target=20.0)
    await async_advance(hass, freezer, seconds=6)
    await _feed(env, target=20.5)
    await async_advance(hass, freezer, seconds=9)
    assert env.overrides.created == []  # restarted debounce: still quiet
    await async_advance(hass, freezer, seconds=2)
    assert len(env.overrides.created) == 1
    request = env.overrides.created[0]
    assert request.source is OverrideSource.EXTERNAL
    assert request.sub_source is OverrideSubSource.DEVICE
    assert request.target == 20.5
    assert request.origin_zone == env.zone.entity_id
    assert request.end is None  # the room policy decides the end (OverrideApi)
    # the override API propagates: the sibling zone now follows, the origin is not rewritten
    await env.writer.async_wait_idle()
    assert env.zones[1].target == 20.5
    assert env.zone.calls == []
    await env.async_stop()


async def test_started_classifier_ignores_own_echoes_and_catches_dial_turns(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """End to end through ``async_start`` (state_changed subscription)."""
    env = await async_make_write_env(hass, sim, target=21.0)
    await env.classifier.async_start()
    env.request()
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert env.zone.target == 21.0
    assert not env.classifier.has_candidate(env.room_id)  # own echo: nothing to decide
    assert env.zs().accepted == ZoneCommand(HEAT, 21.0)
    await async_advance(hass, freezer, seconds=20)
    env.zone.external_change(target=22.0)
    await async_flush(hass)
    assert env.classifier.has_candidate(env.room_id)
    await async_advance(hass, freezer, seconds=11)
    assert [r.target for r in env.overrides.created] == [22.0]
    assert env.overrides.created[0].sub_source is OverrideSubSource.DEVICE
    await env.async_stop()


async def test_value_equal_to_effective_target_creates_no_override(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """OV-2: a change that lands on E (e.g. Tado applying the same block) is accepted."""
    env = await _steady(hass, sim, last_target=19.0)
    env.engine.set(env.room_id, 21.0)
    await _feed(env, target=21.0)
    await async_advance(hass, freezer, seconds=11)
    assert env.overrides.created == []
    assert env.zs().accepted == ZoneCommand(HEAT, 21.0)


async def test_change_back_to_the_accepted_value_cancels_the_candidate(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """A dial turned back inside the debounce window leaves no decision to take."""
    env = await _steady(hass, sim)
    await _feed(env, target=22.0)
    await async_advance(hass, freezer, seconds=3)
    result = await _feed(env, target=20.0)
    assert result == Classification(ChangeClass.NO_OP, "accepted")
    await async_advance(hass, freezer, seconds=20)
    assert env.overrides.created == []


async def test_other_ha_user_creates_override_with_user_attribution(
    hass: HomeAssistant, sim: SimHeating, freezer, hass_admin_user
) -> None:
    """FR-223: ``ha_user`` sub-source carries the user id and the context id."""
    env = await _steady(hass, sim)
    await _feed(env, target=23.0, user_id=hass_admin_user.id)
    await async_advance(hass, freezer, seconds=11)
    request = env.overrides.created[0]
    assert request.sub_source is OverrideSubSource.HA_USER
    assert request.created_by_user_id == hass_admin_user.id
    assert request.context_id is not None


async def test_turning_the_dial_to_off_is_an_override_to_off(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09: a device turned Off is an external change to target Off."""
    env = await _steady(hass, sim)
    await _feed(env, hvac_mode="off")
    await async_advance(hass, freezer, seconds=11)
    assert env.overrides.created[0].target == OFF


async def test_latest_changed_zone_decides_in_a_multi_zone_room(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Debounce: the room's decision uses the zone whose change was latest."""
    env = await _steady(hass, sim, zones=2)
    await _feed(env, env.zones[0], target=22.0)
    await async_advance(hass, freezer, seconds=2)
    await _feed(env, env.zones[1], target=23.0)
    await async_advance(hass, freezer, seconds=11)
    assert len(env.overrides.created) == 1
    assert env.overrides.created[0].target == 23.0
    assert env.overrides.created[0].origin_zone == env.zones[1].entity_id


async def test_unavailable_zone_cancels_its_candidate(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """09 Debounce: a zone becoming unavailable cancels that zone's candidate."""
    env = await _steady(hass, sim)
    await _feed(env, target=22.0)
    env.zone.set_available(False)
    env.classifier.process_state_change(
        env.zone.entity_id, hass.states.get(env.zone.entity_id), None
    )
    assert not env.classifier.has_candidate(env.room_id)
    await async_advance(hass, freezer, seconds=20)
    assert env.overrides.created == []


# --- Tado fallback and burst -----------------------------------------------------------------


async def _fallback_env(
    hass: HomeAssistant, sim: SimHeating, **kwargs: Any
) -> WriteEnv:
    env = await _steady(hass, sim, last_target=20.0, **kwargs)
    env.room["fallback_schedule_id"] = next(
        s["id"]
        for s in env.data["schedules"].values()
        if s["kind"] == ScheduleKind.FALLBACK.value
    )
    env.schedules.fallback_targets[env.room_id] = 10.0
    return env


async def test_tado_fallback_value_is_reasserted_not_overridden(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-224 / TF-2: recorded fallback value at a fallback boundary -> write E back."""
    env = await _fallback_env(hass, sim)
    env.schedules.fallback_boundaries[env.room_id] = [
        env.clock.now() + timedelta(minutes=3)
    ]
    await _feed(env, target=10.0)
    await async_advance(hass, freezer, seconds=11)
    await env.writer.async_wait_idle()
    await async_flush(hass)
    assert env.overrides.created == []
    assert NoticeCode.TADO_FALLBACK_REASSERTED in env.notice_codes()
    assert env.zone.target == 20.0  # E re-asserted
    assert env.zs().last_cmd.reason in (WriteReason.TADO_FALLBACK_REASSERT,)
    await env.async_stop()


async def test_same_change_without_a_recorded_fallback_is_a_manual_override(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """OQ-010: no fallback schedule recorded -> never re-asserted, room policy applies."""
    env = await _fallback_env(hass, sim)
    env.room["fallback_schedule_id"] = None
    env.schedules.fallback_boundaries[env.room_id] = [env.clock.now()]
    await _feed(env, target=10.0)
    await async_advance(hass, freezer, seconds=11)
    assert [r.source for r in env.overrides.created] == [OverrideSource.EXTERNAL]
    assert NoticeCode.TADO_FALLBACK_REASSERTED not in env.notice_codes()
    await env.async_stop()


async def test_burst_turns_changes_into_reconciled_overrides(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """FR-225: >= half of the tado zones (min 2) changing within 2 min -> burst."""
    env = await _steady(hass, sim, zones=2)
    assert not env.classifier.burst_active
    await _feed(env, env.zones[0], target=22.0)
    assert not env.classifier.burst_active  # 1 of 2 zones
    await async_advance(hass, freezer, seconds=3)
    await _feed(env, env.zones[1], target=22.0)
    assert env.classifier.burst_active
    await async_advance(hass, freezer, seconds=11)
    assert len(env.overrides.created) == 1
    request = env.overrides.created[0]
    assert request.source is OverrideSource.RECONCILED
    assert request.sub_source is OverrideSubSource.BURST
    # the burst is held for 3 minutes
    await async_advance(hass, freezer, seconds=170)
    assert not env.classifier.burst_active
    await env.async_stop()


async def test_no_burst_when_changes_are_spread_out_or_too_few(
    hass: HomeAssistant, sim: SimHeating, freezer
) -> None:
    """Burst needs ceil(half) of the tado zones within BURST_WINDOW_S (120 s)."""
    env = await _steady(hass, sim, zones=4)
    env.overrides.request_writes = False  # no propagation: every zone is fed by hand
    await _feed(env, env.zones[0], target=22.0)
    await async_advance(
        hass, freezer, seconds=130
    )  # first event leaves the 120 s window
    await _feed(env, env.zones[1], target=22.0)
    assert not env.classifier.burst_active  # 1 event in the window, 2 of 4 needed
    await async_advance(hass, freezer, seconds=20)
    await _feed(env, env.zones[2], target=22.0)
    assert env.classifier.burst_active  # zones 1 and 2 within 120 s: 2 of 4
    await env.async_stop()


@pytest.mark.parametrize("zones", [3])
async def test_single_dial_turn_in_a_bigger_house_is_not_a_burst(
    hass: HomeAssistant, sim: SimHeating, freezer, zones: int
) -> None:
    """One zone of three changing is a normal external change."""
    env = await _steady(hass, sim, zones=zones)
    await _feed(env, env.zones[0], target=22.0)
    await async_advance(hass, freezer, seconds=11)
    assert [r.source for r in env.overrides.created] == [OverrideSource.EXTERNAL]


def test_classifier_class_is_exported() -> None:
    """Structural: the classifier exposes the explicit feed used by the coordinator."""
    assert callable(ExternalChangeClassifier.process_state_change)
    assert callable(ExternalChangeClassifier.refresh_zones)
