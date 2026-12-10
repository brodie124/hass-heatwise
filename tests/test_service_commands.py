"""Service-layer commands: schedules, control errors, settings, notices, info, units.

Requirements: FR-201/FR-202 (schedule validation), FR-205 (copy days), FR-206
(``expected_revision``), FR-207 (re-plan, recompute override end, write only on change),
FR-208 (schedule editing), FR-211/FR-240 (override errors), FR-229 (lease config),
FR-301 (global mode), NFR-011/NFR-012, 04 Conventions (units, error codes).
"""

from __future__ import annotations

from typing import Any

from homeassistant.helpers import issue_registry as ir
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM
import pytest

from custom_components.heatwise.const import DOMAIN, OverrideSource
from custom_components.heatwise.engine.errors import (
    InvalidFormatError,
    InvalidScheduleError,
    InvalidSettingError,
    InvalidTargetServiceError,
    NotLoadedError,
    PhaseDisabledError,
    RevisionConflictError,
    RoomDisabledServiceError,
    RoomNotFoundServiceError,
)
from tests.harness import MANIFEST_VERSION, SimHeating
from tests.harness.coordinator import (
    DEFAULT_TEST_DAYS,
    RunningEnv,
    async_setup_running,
    week_of,
)


async def _env(
    hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, **kw: Any
) -> RunningEnv:
    return await async_setup_running(hass, hass_storage, sim, freezer, **kw)


async def _flush(env: RunningEnv) -> None:
    """Advance in small steps so writer spacing gates (100 ms minimum) pass."""
    for _ in range(4):
        await env.advance(seconds=1)


# --- schedules -------------------------------------------------------------------------


async def test_set_schedule_replans_recomputes_override_end_and_writes_on_change(
    hass, hass_storage, sim, freezer
):
    """FR-207: a schedule edit re-plans the transition timer, recomputes an
    until-next-block override's end (>= now + 1 min) and writes only if E changed."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid, zone = env.room_id(), env.zone()
    env.service.set_override(rid, 22.0)  # until 10:15
    await env.advance(seconds=1)
    assert env.overrides.get_active(rid)["end"]["ends_at"] == "2026-11-23T09:15:00Z"
    sim.clear_calls()
    # New schedule: next boundary at 11:00 (10:15 block removed), same target now (20.0)
    days = week_of(("00:00", 17.0), ("06:30", 20.0), ("11:00", 22.5), ("18:00", 18.0))
    result = env.service.set_schedule(rid, days, expected_revision=1, context=env.ctx())
    await env.advance(seconds=1)
    schedule = result["schedule"]
    assert schedule["revision"] == 2 and schedule["updated_by_user_id"] == env.admin.id
    assert result["unit"] == "°C"
    # override end recomputed from the new schedule: 11:00 local = 10:00 UTC
    assert env.overrides.get_active(rid)["end"]["ends_at"] == "2026-11-23T10:00:00Z"
    assert zone.calls == []  # E (the override) did not change: no write
    # the transition timer follows the new schedule: nothing at 10:15, change at 11:00
    await env.advance(minutes=20)  # 10:21
    assert zone.target == 22.0
    await env.advance(minutes=40)  # 11:01: override ended at 11:00 -> block 22.5
    assert zone.target == 22.5
    # editing so that E changes right now writes at once
    days = week_of(("00:00", 17.0), ("06:30", 19.0), ("11:00", 22.5))
    env.service.resume(rid)
    env.service.set_schedule(rid, days)
    await env.advance(seconds=1)
    assert zone.target == 22.5  # 11:01 block unchanged
    days = week_of(("00:00", 17.0), ("06:30", 19.0))
    env.service.set_schedule(rid, days)
    await env.advance(seconds=1)
    assert zone.target == 19.0


async def test_set_schedule_revision_conflict_returns_current(
    hass, hass_storage, sim, freezer
):
    """FR-206: a stale ``expected_revision`` fails with ``revision_conflict`` + current."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    env.service.set_schedule(rid, week_of(("00:00", 18.0)), expected_revision=1)
    with pytest.raises(RevisionConflictError) as err:
        env.service.set_schedule(rid, week_of(("00:00", 19.0)), expected_revision=1)
    assert err.value.code == "revision_conflict"
    current = err.value.data["current"]
    assert current["revision"] == 2 and current["days"]["mon"][0]["target"] == 18.0
    with pytest.raises(RevisionConflictError):
        env.service.copy_days(rid, "mon", ["tue"], expected_revision=1)
    # the schedule is unchanged by the failed calls
    assert env.service.get_schedule(rid)["schedule"]["revision"] == 2


async def test_set_schedule_invalid_lists_violations(hass, hass_storage, sim, freezer):
    """FR-202: ``invalid_schedule`` carries ``{day, index, rule}`` violations."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    bad = {
        **week_of(("00:00", 17.0)),
        "mon": [{"start": "00:00", "target": 17.0}, {"start": "07:10", "target": 20.0}],
        "tue": [{"start": "01:00", "target": 17.0}],
        "wed": [{"start": "00:00", "target": 33.0}],
    }
    with pytest.raises(InvalidScheduleError) as err:
        env.service.set_schedule(rid, bad)
    assert err.value.code == "invalid_schedule"
    violations = {
        (v["day"], v["index"], v["rule"]) for v in err.value.data["violations"]
    }
    assert violations == {("mon", 1, "SCH-4"), ("tue", 0, "SCH-2"), ("wed", 0, "SCH-5")}
    assert env.service.get_schedule(rid)["schedule"]["revision"] == 1
    with pytest.raises(InvalidScheduleError):
        env.service.set_schedule(rid, "nonsense")


async def test_set_schedule_fallback_is_phase_disabled(
    hass, hass_storage, sim, freezer
):
    """Design decision 2026-11-22: ``kind=fallback`` set -> ``phase_disabled`` (MVP)."""
    env = await _env(hass, hass_storage, sim, freezer)
    with pytest.raises(PhaseDisabledError) as err:
        env.service.set_schedule(
            env.room_id(), week_of(("00:00", 10.0)), kind="fallback"
        )
    assert err.value.code == "phase_disabled"
    assert env.service.get_schedule(env.room_id(), "fallback")["schedule"] is None
    with pytest.raises(InvalidFormatError):
        env.service.get_schedule(env.room_id(), "bogus")
    with pytest.raises(RoomNotFoundServiceError):
        env.service.get_schedule("nope")


async def test_set_schedule_accepts_copy_shorthand_and_stores_expanded(
    hass, hass_storage, sim, freezer
):
    """04: ``"copy:<day>"`` is accepted and stored fully expanded."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    days = {
        "mon": [
            {"start": "00:00", "target": 16.0},
            {"start": "06:00", "target": "off"},
        ],
        **dict.fromkeys(("tue", "wed", "thu", "fri", "sat", "sun"), "copy:mon"),
    }
    stored = env.service.set_schedule(rid, days)["schedule"]["days"]
    assert stored["fri"] == days["mon"]
    assert hass_storage is not None


async def test_copy_days_is_atomic_with_one_revision_bump(
    hass, hass_storage, sim, freezer
):
    """FR-205: copy replaces target days; one revision bump; bad input changes nothing."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    base = env.service.get_schedule(rid)["schedule"]["days"]
    env.service.set_schedule(
        rid, {**base, "mon": [{"start": "00:00", "target": 15.0}]}, expected_revision=1
    )
    result = env.service.copy_days(rid, "mon", ["tue", "sat"], expected_revision=2)
    days = result["schedule"]["days"]
    assert days["tue"] == days["sat"] == [{"start": "00:00", "target": 15.0}]
    assert days["wed"] == base["wed"]
    assert result["schedule"]["revision"] == 3
    with pytest.raises(InvalidFormatError):
        env.service.copy_days(rid, "mon", ["tue", "nope"])
    with pytest.raises(InvalidFormatError):
        env.service.copy_days(rid, "nope", ["tue"])
    with pytest.raises(InvalidFormatError):
        env.service.copy_days(rid, "mon", "tue")
    assert env.service.get_schedule(rid)["schedule"]["revision"] == 3


# --- control errors --------------------------------------------------------------------


async def test_override_errors(hass, hass_storage, sim, freezer):
    """04 control errors: ``invalid_target``, ``room_disabled``, ``room_not_found``,
    ``invalid_format`` (FR-211, FR-240, OV-3)."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    for bad in (20.3, 4.0, 30.0, "warm", None, True):
        with pytest.raises(InvalidTargetServiceError) as err:
            env.service.set_override(rid, bad)
        assert err.value.code == "invalid_target"
    # the room range is the intersection with the zone range (sim zone max 25)
    with pytest.raises(InvalidTargetServiceError):
        env.service.set_override(rid, 26.0)
    for bad_end in (
        {"type": "always_revert"},
        {"type": "fixed_duration"},
        {"type": "fixed_duration", "duration_min": 4},
        {"type": "fixed_duration", "duration_min": 721},
        {"type": "fixed_duration", "duration_min": "x"},
        "until_resumed",
    ):
        with pytest.raises(InvalidFormatError):
            env.service.set_override(rid, 21.0, bad_end)
    with pytest.raises(RoomNotFoundServiceError):
        env.service.set_override("nope", 21.0)
    with pytest.raises(RoomNotFoundServiceError):
        env.service.resume("nope")
    with pytest.raises(InvalidFormatError):
        env.service.set_override(rid, 21.0, source=OverrideSource.BOOST)
    assert env.overrides.get_active(rid) is None  # nothing was created
    await env.service.update_room(rid, {"enabled": False})
    with pytest.raises(RoomDisabledServiceError) as err:
        env.service.set_override(rid, 21.0)
    assert err.value.code == "room_disabled"
    with pytest.raises(RoomDisabledServiceError):
        env.service.start_boost(rid)
    # "off" is a valid override target
    await env.service.update_room(rid, {"enabled": True})
    await env.settle()
    assert (
        env.service.set_override(rid, "off")["room_state"]["effective_target"] == "off"
    )


async def test_set_mode_away_is_manual_and_validates(hass, hass_storage, sim, freezer):
    """FR-301/FR-312 (ADR-021): ``mode/set`` accepts ``away`` as a manual set; unknown
    -> ``invalid_format``."""
    env = await _env(hass, hass_storage, sim, freezer)
    away = env.service.set_mode("away", env.ctx())["global_state"]
    assert away["mode"] == "away" and away["mode_source"] == "manual"
    assert env.data["global"]["mode"] == "away"
    env.service.set_mode("home")
    with pytest.raises(InvalidFormatError):
        env.service.set_mode("eco")
    assert env.data["global"]["mode"] == "home"
    # setting the same mode is accepted and marks it manual
    result = env.service.set_mode("home", env.ctx())
    assert result["global_state"]["mode"] == "home"
    assert env.data["global"]["changed_by_user_id"] == env.admin.id


# --- settings --------------------------------------------------------------------------


async def test_settings_get_set_applies_side_effects(hass, hass_storage, sim, freezer):
    """04 settings: partial update validated as a whole, applied at runtime."""
    env = await _env(hass, hass_storage, sim, freezer, profile="tado_homekit")
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    rid, zone = env.room_id(), env.zone()
    before = env.service.get_settings()
    assert before["settings"]["general"]["frost_protection_temp"] == 10.0
    assert before["unit"] == "°C"
    revision = env.data["meta"]["config_revision"]
    env.service.set_override(rid, "off")
    await _flush(env)
    assert zone.hvac_mode == "off"
    # Off representation changes to a frost setpoint: the zone is re-evaluated at once.
    result = env.service.set_settings(
        {"general": {"off_strategy": "frost_setpoint", "frost_protection_temp": 11.5}},
        env.ctx(),
    )
    await _flush(env)
    assert result["settings"]["general"]["frost_protection_temp"] == 11.5
    assert env.data["settings"]["general"]["off_strategy"] == "frost_setpoint"
    assert env.data["meta"]["config_revision"] == revision + 1
    assert zone.hvac_mode == "heat" and zone.target == 11.5
    # lease settings re-arm the timers
    env.service.set_settings({"lease": {"interval_min": 60, "jitter_min": 0}})
    assert env.data["settings"]["lease"]["interval_min"] == 60
    # a no-op update bumps nothing
    revision = env.data["meta"]["config_revision"]
    env.service.set_settings({"lease": {"interval_min": 60}})
    assert env.data["meta"]["config_revision"] == revision


async def test_settings_invalid_rejects_the_whole_request(
    hass, hass_storage, sim, freezer
):
    """04: an invalid value rejects the whole request with ``invalid_setting``."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    snapshot = env.service.get_settings()["settings"]
    with pytest.raises(InvalidSettingError) as err:
        env.service.set_settings(
            {
                "general": {"boost_duration_min": 60},  # valid
                "lease": {"interval_min": 110, "timer_min": 120},  # > timer - 20
                "writes": {"retries": 99, "bogus": 1},
                "nope": {"x": 1},
            }
        )
    assert err.value.code == "invalid_setting"
    found = {(v["key"], v["rule"]) for v in err.value.data["violations"]}
    assert ("lease.interval_min", "lease_interval_vs_timer") in found
    assert ("writes.retries", "range") in found
    assert ("writes.bogus", "unknown_key") in found
    assert ("nope.x", "unknown_key") in found
    assert env.service.get_settings()["settings"] == snapshot  # nothing applied
    with pytest.raises(InvalidSettingError):
        env.service.set_settings("nope")
    with pytest.raises(InvalidSettingError):
        env.service.set_settings({"general": {"temp_min": 20.0, "temp_max": 18.0}})


async def test_settings_fix_clears_lease_config_invalid_issue(
    hass, hass_storage, sim, freezer
):
    """FR-229: ``lease_config_invalid`` (only reachable via stored data) clears when the
    settings are fixed through ``settings/set`` (04 Repairs)."""
    env = await _env(
        hass,
        hass_storage,
        sim,
        freezer,
        settings={"lease": {"interval_min": 110}},  # > 120 - 20
    )
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    registry = ir.async_get(hass)
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is not None
    env.service.set_settings({"lease": {"interval_min": 90}})
    assert registry.async_get_issue(DOMAIN, "lease_config_invalid") is None


async def test_settings_in_fahrenheit_are_converted_both_ways(
    hass, hass_storage, sim, freezer
):
    """04 Conventions: results/events carry ``unit``; commands are accepted in that unit
    and rounded to 0.5 °C after conversion."""
    hass.config.units = US_CUSTOMARY_SYSTEM
    env = await _env(hass, hass_storage, sim, freezer)
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    rid = env.room_id()
    settings = env.service.get_settings()
    assert settings["unit"] == "°F"
    assert settings["settings"]["general"]["temp_min"] == 41.0  # 5 °C
    assert (
        settings["settings"]["general"]["default_schedule"]["mon"][1]["target"] == 68.0
    )
    # override in °F: 70 °F = 21.11 °C -> 21.0 °C (nearest 0.5), shown as 69.8 °F
    state = env.service.set_override(rid, 70.0)["room_state"]
    assert env.overrides.get_active(rid)["target"] == 21.0
    assert state["effective_target"] == 69.8
    assert state["scheduled_target"] == 68.0
    # schedules and settings are converted both ways
    schedule = env.service.get_schedule(rid)["schedule"]
    assert schedule["days"]["mon"][1]["target"] == 68.0
    env.service.set_schedule(rid, week_of(("00:00", 64.4), ("06:00", 70.0)))
    assert env.data["schedules"][env.data["rooms"][rid]["schedule_id"]]["days"][
        "mon"
    ] == [
        {"start": "00:00", "target": 18.0},
        {"start": "06:00", "target": 21.0},
    ]
    env.service.set_settings({"general": {"frost_protection_temp": 50.0}})
    assert env.data["settings"]["general"]["frost_protection_temp"] == 10.0
    env.service.set_settings({"detection": {"setpoint_tolerance_c": 0.9}})
    assert env.data["settings"]["detection"]["setpoint_tolerance_c"] == 0.5
    snapshot = env.service.state_get(env.admin)
    assert snapshot["unit"] == "°F"
    assert (
        snapshot["rooms"][0]["min_target"] == 41.0
        and snapshot["rooms"][0]["max_target"] == 77.0
    )


# --- notices, info ---------------------------------------------------------------------


async def test_ack_notices(hass, hass_storage, sim, freezer):
    """04 ``notices/ack``: ``data_reset`` and ``tado_settings``; others -> invalid_format."""
    env = await _env(hass, hass_storage, sim, freezer, profile="tado_homekit")
    registry = ir.async_get(hass)
    assert registry.async_get_issue(DOMAIN, "tado_settings_check") is not None
    env.data["meta"]["data_reset"] = {"at": "2026-11-23T08:00:00Z", "reason": "corrupt"}
    assert {"id": "data_reset", "severity": "critical"} in env.service.state_get(
        env.admin
    )["notices"]
    assert env.service.ack_notice("tado_settings", env.ctx()) == {}
    assert registry.async_get_issue(DOMAIN, "tado_settings_check") is None
    assert "tado_settings" in env.data["meta"]["acknowledged_notices"]
    assert env.service.ack_notice("data_reset") == {}
    assert env.data["meta"]["data_reset"] is None
    assert env.service.state_get(env.admin)["data_reset"] is None
    with pytest.raises(InvalidFormatError):
        env.service.ack_notice("other")


async def test_info_and_not_loaded_hook(hass, hass_storage, sim, freezer):
    """04 ``heatwise/info`` shape; discovery hook answers ``not_loaded`` until set."""
    env = await _env(hass, hass_storage, sim, freezer)
    info = env.service.info(env.user)
    assert info["integration_version"] == MANIFEST_VERSION
    assert info["api_version"] == 1 and info["min_client_api_version"] == 1
    assert info["phases"] == ["mvp"]
    assert info["user"] == {
        "id": env.user.id,
        "name": "Member",
        "is_admin": False,
        "can_control": True,
    }
    assert info["unit"] == "°C" and info["time_zone"] == "Europe/Amsterdam"
    assert isinstance(info["ha_version"], str)
    env.service.candidates_provider = (
        None  # p14 wires it at setup; no provider: not_loaded
    )
    with pytest.raises(NotLoadedError):
        env.service.entity_candidates()
    env.service.candidates_provider = lambda area_id: {"areas": [], "area": area_id}
    assert env.service.entity_candidates("x") == {"areas": [], "area": "x"}


async def test_default_week_constant_is_valid(hass, hass_storage, sim, freezer):
    """Harness sanity: the shared test schedule validates (FR-202)."""
    env = await _env(hass, hass_storage, sim, freezer)
    assert env.service.set_schedule(env.room_id(), DEFAULT_TEST_DAYS)["schedule"]


async def test_respect_presence_is_stored_as_sent_and_copied(
    hass, hass_storage, sim, freezer
):
    """SCH-8: the flag round-trips unchanged; missing stays missing; copy keeps it."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    base = env.service.get_schedule(rid)["schedule"]["days"]
    mon = [
        {"start": "00:00", "target": 16.0, "respect_presence": True},
        {"start": "06:00", "target": 20.0, "respect_presence": False},
        {"start": "22:00", "target": 16.0},
    ]
    env.service.set_schedule(rid, {**base, "mon": mon}, expected_revision=1)
    got = env.service.get_schedule(rid)["schedule"]["days"]
    assert got["mon"] == mon
    copied = env.service.copy_days(rid, "mon", ["tue"], expected_revision=2)
    assert copied["schedule"]["days"]["tue"] == mon
    with pytest.raises(InvalidScheduleError):
        env.service.set_schedule(
            rid,
            {
                **base,
                "mon": [{"start": "00:00", "target": 16.0, "respect_presence": "no"}],
            },
        )
