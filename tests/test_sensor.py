"""Per-room sensors: values and classes of the statistics sensors and humidity.

Requirements: FR-701 (statistics sensors: room temperature, effective target, heating
demand with ``state_class: measurement``), NFR-103 (lookups through the registry), 04
Statistics sensors: target ``unknown`` while Off, demand = 100 x heating / available zones.
"""

from __future__ import annotations

from homeassistant.components.sensor import SensorDeviceClass, SensorStateClass
from homeassistant.const import PERCENTAGE, UnitOfTemperature
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM

from custom_components.heatwise.const import signal_room_updated
from tests.test_entity_support import async_setup_entities, room_entity


def _state(hass, env, suffix, name="Living room"):
    return hass.states.get(room_entity(hass, env.room_id(name), suffix))


async def test_statistics_sensor_classes_and_units(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-701: device class, ``measurement`` state class and units as 04 defines."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    temperature = _state(hass, env, "_temperature").attributes
    assert temperature["device_class"] == SensorDeviceClass.TEMPERATURE
    assert temperature["state_class"] == SensorStateClass.MEASUREMENT
    assert temperature["unit_of_measurement"] == UnitOfTemperature.CELSIUS
    target = _state(hass, env, "_target").attributes
    assert target["device_class"] == SensorDeviceClass.TEMPERATURE
    assert target["state_class"] == SensorStateClass.MEASUREMENT
    assert target["unit_of_measurement"] == UnitOfTemperature.CELSIUS
    demand = _state(hass, env, "_heating_demand").attributes
    assert demand["state_class"] == SensorStateClass.MEASUREMENT
    assert demand["unit_of_measurement"] == PERCENTAGE
    assert "device_class" not in demand


async def test_temperature_and_target_values(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-701: temperature = room reading, target = numeric effective target and
    ``unknown`` while the effective target is Off."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    assert _state(hass, env, "_temperature").state == "19.0"
    assert _state(hass, env, "_target").state == "20.0"
    env.zone().set_current_temperature(20.5)
    await hass.async_block_till_done()
    assert _state(hass, env, "_temperature").state == "20.5"
    # an override changes the target sensor
    env.service.set_override(env.room_id(), 22.0, context=env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_target").state == "22.0"
    # Off: the sensor is unknown (a gap in charts), the demand sensor shows 0
    env.service.set_override(env.room_id(), "off", context=env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_target").state == "unknown"
    assert _state(hass, env, "_heating_demand").state == "0.0"
    # global Off behaves the same
    env.service.resume(env.room_id(), env.ctx())
    env.service.set_mode("off", env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_target").state == "unknown"


async def test_room_sensor_overrides_zone_reading(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """The temperature sensor shows the room's temperature source (04 RoomState)."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    hass.states.async_set("sensor.test_probe", "18.2", {"unit_of_measurement": "°C"})
    await env.service.update_room(
        env.room_id(),
        {"sensors": {"temperature": "sensor.test_probe"}},
        None,
        env.ctx(),
    )
    await hass.async_block_till_done()
    assert _state(hass, env, "_temperature").state == "18.2"


async def test_heating_demand_is_share_of_heating_zones(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-701: demand = 100 x zones heating / available zones."""
    env = await async_setup_entities(
        monkeypatch, hass, hass_storage, sim, freezer, rooms=(("Bedroom", 4),)
    )
    zones = env.zones["Bedroom"]
    assert _state(hass, env, "_heating_demand", "Bedroom").state == "100.0"
    zones[0].set_current_temperature(21.0)  # idle
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating_demand", "Bedroom").state == "75.0"
    zones[1].set_current_temperature(21.0)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating_demand", "Bedroom").state == "50.0"
    # an unavailable zone leaves the denominator: 1 of 3 available zones heating
    zones[2].set_available(False)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating_demand", "Bedroom").state == "33.3"
    zones[3].set_current_temperature(21.0)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating_demand", "Bedroom").state == "0.0"


async def test_humidity_sensor_enabled_by_the_user(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04: humidity is disabled by default (Could); once enabled it reads the humidity
    sensor of the room."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    registry = er.async_get(hass)
    entity = room_entity(hass, env.room_id(), "_humidity")
    entry = registry.async_get(entity)
    assert entry.disabled_by is er.RegistryEntryDisabler.INTEGRATION
    assert entry.original_device_class == SensorDeviceClass.HUMIDITY
    # enabling reloads the config entry in HA; the sensor then reads the room's humidity
    hass.states.async_set("sensor.test_rh", "47", {"unit_of_measurement": "%"})
    await env.service.update_room(
        env.room_id(), {"sensors": {"humidity": "sensor.test_rh"}}, None, env.ctx()
    )
    registry.async_update_entity(entity, disabled_by=None)
    await env.restart()
    state = hass.states.get(entity)
    assert state is not None and state.state == "47.0"
    assert state.attributes["state_class"] == SensorStateClass.MEASUREMENT
    assert state.attributes["device_class"] == SensorDeviceClass.HUMIDITY


async def test_fahrenheit_system_reports_in_the_ha_unit(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04 Conventions (units): temperature sensors follow HA's unit system."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    assert _state(hass, env, "_target").state == "20.0"
    # (The simulated zones report °C only, so the unit system is switched after setup;
    # the engine converts its °C values for display and the sensors follow.)
    hass.config.units = US_CUSTOMARY_SYSTEM
    async_dispatcher_send(hass, signal_room_updated(env.room_id()))
    await hass.async_block_till_done()
    target = _state(hass, env, "_target")
    assert target.attributes["unit_of_measurement"] == UnitOfTemperature.FAHRENHEIT
    assert float(target.state) == 68.0  # 20 °C
