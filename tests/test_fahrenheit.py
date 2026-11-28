"""°F installations: the Store/engine stay °C, the zone boundary converts (04 § Conventions).

HA's climate service takes temperatures in ``hass.config.units`` and converts them to the
entity's native unit (here °C) before range-checking them; state attributes come back in
the system unit rounded to whole degrees. The writer must therefore send °F, and readings
must be converted back to °C with the 0.1 °C tolerance widened to the display rounding.

Requirements: FR-237 (clamp/step on the zone range), FR-236 (write sequence), FR-223
(external change -> override; own echoes are not changes), FR-227 (renewals re-send E),
NFR-201 (renewals only on the lease schedule, no write loop from a mis-read echo).
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant, State
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM
import pytest

from custom_components.heatwise.const import WriteReason, ZoneWriteState
from custom_components.heatwise.engine.values import (
    detection_tolerance,
    read_zone,
    read_zone_of,
    target_matches,
    to_celsius,
    to_service_temperature,
)
from custom_components.heatwise.models import Settings
from tests.harness import SimHeating, seed_data
from tests.harness.coordinator import async_setup_running
from tests.harness.write_path import async_advance, async_make_write_env


@pytest.fixture
def fahrenheit(hass: HomeAssistant) -> None:
    """Configure the test HA instance for a °F installation."""
    hass.config.units = US_CUSTOMARY_SYSTEM


def _native(zone, index: int = -1) -> float:
    """Return the temperature of a recorded ``set_temperature`` call (native °C)."""
    return zone.calls_of("set_temperature")[index].data["temperature"]


# --- conversions -------------------------------------------------------------------------


def test_to_service_temperature_and_back() -> None:
    """°C -> system unit for service calls; °F readings -> °C; °C passes through."""
    assert to_service_temperature(21.0, "°C") == 21.0
    assert to_service_temperature(21.0, "°F") == 69.8
    assert to_service_temperature(5.0, "°F") == 41.0
    assert to_service_temperature(25.0, "°F") == 77.0
    assert to_service_temperature(20.5, "°F") == 68.9
    assert to_celsius(68.0, "°F") == pytest.approx(20.0)
    assert to_celsius(68.0, "°C") == 68.0
    assert to_celsius(None, "°F") is None


def test_tolerance_is_widened_only_for_fahrenheit_display_rounding() -> None:
    """The setting stays 0.1 °C; on °F the match allows half a degree Fahrenheit."""
    settings: Settings = seed_data()["settings"]
    assert settings["detection"]["setpoint_tolerance_c"] == 0.1
    assert detection_tolerance(settings, "°C") == 0.1
    assert detection_tolerance(settings, "°F") == pytest.approx(5 / 18, abs=1e-5)


def test_read_zone_converts_a_fahrenheit_state_to_celsius() -> None:
    """Temperature, current_temperature, min_temp, max_temp -> °C; plausibility in °C."""
    state = State(
        "climate.x",
        "heat",
        {
            "hvac_modes": ["heat", "off"],
            "temperature": 70,
            "current_temperature": 66,
            "min_temp": 41,
            "max_temp": 77,
            "target_temp_step": 0.5,
        },
    )
    reading = read_zone(state, "°F")
    assert reading.target == pytest.approx(21.111, abs=1e-3)
    assert reading.current_temperature == pytest.approx(18.889, abs=1e-3)
    assert (reading.min_temp, reading.max_temp) == (
        pytest.approx(5.0),
        pytest.approx(25.0),
    )
    assert reading.plausible and reading.current_temperature_plausible
    # The same numbers read as °C are implausible (target 70 > max 77?  no: 70 °C target
    # is inside 41..77 but the room temperature 66 °C is not plausible).
    wrong = read_zone(state)
    assert not wrong.current_temperature_plausible


def test_target_matches_allows_the_display_rounding_on_fahrenheit_only() -> None:
    """A written 17.0 °C shows as 63 °F (17.22 °C): a match on °F, a mismatch on °C."""
    settings = seed_data()["settings"]
    kwargs = {
        "profile": "generic",
        "settings": settings,
        "min_temp": 5.0,
        "max_temp": 25.0,
    }
    shown = to_celsius(63.0, "°F")
    assert target_matches(17.0, "heat", shown, unit="°F", **kwargs)
    assert not target_matches(17.0, "heat", shown, **kwargs)
    # Two whole degrees apart is a real difference even on °F.
    assert not target_matches(17.0, "heat", to_celsius(65.0, "°F"), unit="°F", **kwargs)


# --- the real climate service ------------------------------------------------------------


async def test_state_attributes_are_fahrenheit_and_read_back_in_celsius(
    hass: HomeAssistant, sim: SimHeating, fahrenheit: None
) -> None:
    """Sanity of the premise: HA shows °F; ``read_zone_of`` returns °C."""
    zone = await sim.async_add_zone("F TRV", initial_target=20.0)
    state = hass.states.get(zone.entity_id)
    assert state is not None
    assert state.attributes["temperature"] == 68
    assert state.attributes["min_temp"] == 41 and state.attributes["max_temp"] == 77
    reading = read_zone_of(hass, zone.entity_id)
    assert reading.target == pytest.approx(20.0)
    assert (reading.min_temp, reading.max_temp) == (
        pytest.approx(5.0),
        pytest.approx(25.0),
    )


async def test_write_sends_fahrenheit_and_the_zone_ends_at_the_celsius_target(
    hass: HomeAssistant, sim: SimHeating, fahrenheit: None
) -> None:
    """FR-236: E = 21.0 °C is sent as 69.8 °F; the entity receives 21.0 °C natively."""
    env = await async_make_write_env(hass, sim)
    seen: list[float] = []
    hass.bus.async_listen(
        "call_service",
        lambda e: (
            seen.append(e.data["service_data"].get("temperature"))
            if e.data["service"] == "set_temperature"
            else None
        ),
    )
    env.engine.set(env.room_id, 21.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    assert seen == [69.8]  # the service call is in the system unit
    assert _native(env.zone) == pytest.approx(21.0)  # HA converted it for the entity
    assert hass.states.get(env.zone.entity_id).attributes["temperature"] == 70


async def test_every_step_of_the_zone_range_is_accepted_and_verified(
    hass: HomeAssistant, sim: SimHeating, freezer, fahrenheit: None
) -> None:
    """FR-237: 5.0 .. 25.0 °C in 0.5 steps survive HA's convert-and-range-check.

    The whole-degree °F echo (e.g. 17.0 °C shows as 63 °F = 17.22 °C) must still verify.
    """
    env = await async_make_write_env(
        hass, sim, settings={"writes": {"max_per_zone_per_hour": 60}}
    )
    value = 5.0
    while value <= 25.0:
        env.engine.set(env.room_id, value)
        env.request(WriteReason.TRANSITION)
        await env.writer.async_wait_idle()
        assert _native(env.zone) == pytest.approx(value, abs=1e-6), value
        assert env.zs().consecutive_failures == 0, value
        value += 0.5
    await async_advance(hass, freezer, seconds=60)
    assert env.zs().write_state == ZoneWriteState.OK
    assert not env.notice_codes()


async def test_targets_are_clamped_to_the_converted_zone_range(
    hass: HomeAssistant, sim: SimHeating, freezer, fahrenheit: None
) -> None:
    """FR-237: min/max read as °F are converted before clamping (30 -> 25, 2 -> 5)."""
    env = await async_make_write_env(hass, sim)
    env.engine.set(env.room_id, 30.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    assert _native(env.zone) == pytest.approx(25.0)
    env.engine.set(env.room_id, 2.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    assert _native(env.zone) == pytest.approx(5.0)


async def test_a_zone_with_a_lower_maximum_is_clamped_and_accepted(
    hass: HomeAssistant, sim: SimHeating, freezer, fahrenheit: None
) -> None:
    """FR-237: max_temp 21 °C shows as 70 °F; the clamped write must pass HA's check."""
    env = await async_make_write_env(
        hass, sim, zone_options={"min_temp": 7.0, "max_temp": 21.0}
    )
    env.engine.set(env.room_id, 24.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    assert _native(env.zone) == pytest.approx(21.0)
    assert env.zs().consecutive_failures == 0
    env.engine.set(env.room_id, 6.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    assert 7.0 <= _native(env.zone) <= 7.5  # min 7 °C shows as 45 °F = 7.2 °C
    assert env.zs().consecutive_failures == 0


async def test_nudge_renewal_sends_fahrenheit_values(
    hass: HomeAssistant, sim: SimHeating, freezer, fahrenheit: None
) -> None:
    """FR-228: the nudge (T - delta, then T) is converted like any other write."""
    env = await async_make_write_env(
        hass,
        sim,
        settings={"lease": {"mode": "renew_nudge", "nudge_delta_c": 0.5}},
    )
    env.engine.set(env.room_id, 20.0)
    env.request(WriteReason.TRANSITION)
    await env.writer.async_wait_idle()
    env.request(WriteReason.LEASE_NUDGE)
    await env.writer.async_wait_idle()
    await async_advance(hass, freezer, seconds=10)
    temps = [c.data["temperature"] for c in env.zone.calls_of("set_temperature")]
    assert temps[-2:] == [pytest.approx(19.5), pytest.approx(20.0)]
    assert env.zs().consecutive_failures == 0


# --- the integration end to end on a °F system ----------------------------------------------


async def test_schedule_echo_override_and_lease_on_a_fahrenheit_system(
    hass: HomeAssistant, hass_storage, sim: SimHeating, freezer, fahrenheit: None
) -> None:
    """FR-204/FR-223/FR-227: schedule writes echo without overrides; the device wins.

    Steps: startup in sync (68 °F = 20.0 °C), the 10:15 block writes 21.0 °C, ~6 h of
    lease renewals produce no phantom override, an on-device change to 73 °F becomes an
    external override of ~22.8 °C (nearest 0.1 °C of 22.78), and the room state shows °F.
    """
    env = await async_setup_running(
        hass, hass_storage, sim, freezer, profile="tado_homekit"
    )
    room_id, zone = env.room_id(), env.zone()
    assert env.overrides.get_active(room_id) is None  # in sync after reconcile
    sim.clear_calls()  # a tado_homekit zone may get its first same-value write

    state = env.coordinator.builder.room_state(room_id)
    assert state["effective_target"] == pytest.approx(68.0)  # 20.0 °C displayed in °F
    assert state["min_target"] == pytest.approx(41.0)
    assert state["max_target"] == pytest.approx(77.0)
    assert state["current_temperature"] == pytest.approx(66.0)
    assert state["zones"][0]["target"] == pytest.approx(68.0)

    await env.advance(minutes=16)  # 10:16: the block change to 21.0 °C is written
    assert _native(zone) == pytest.approx(21.0)
    assert zone.state.attributes["temperature"] == 70
    await env.advance(seconds=30)
    assert env.overrides.get_active(room_id) is None  # the echo was not a change

    calls_before = len(zone.calls_of("set_temperature"))
    for _ in range(6):  # six hours of renewals (interval 90 min)
        await env.advance(minutes=60)
        assert env.overrides.get_active(room_id) is None
    renewals = zone.calls_of("set_temperature")[calls_before:]
    assert len(renewals) >= 3
    assert all(c.data["temperature"] == pytest.approx(21.0) for c in renewals)
    assert (
        env.coordinator.builder.room_state(room_id)["zones"][0]["write_state"] == "ok"
    )

    zone.external_change(target=23.0)  # the dial: shows 73 °F
    await env.advance(seconds=30)
    override = env.overrides.get_active(room_id)
    assert override is not None and override["source"] == "external"
    assert override["target"] == pytest.approx(22.8, abs=0.051)
    state = env.coordinator.builder.room_state(room_id)
    assert state["effective_target"] == pytest.approx(73.0, abs=0.11)
    assert state["override"]["target"] == pytest.approx(73.0, abs=0.11)
