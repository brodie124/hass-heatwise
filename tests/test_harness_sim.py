"""Tests of the simulated-climate harness itself.

The harness backs the write path and detection tests of later packages: NFR-104
(standard ``climate`` behaviour only), FR-221 (classifying changes by context and value,
so the harness must deliver our context on the echo and foreign contexts on external
changes), FR-236/FR-238 (heat-first writes, verification: recorded calls, delayed and
never-applied writes, Tado Off revert) and FR-239 (unavailable zones). See
tests/harness/__init__.py.
"""

from __future__ import annotations

from datetime import timedelta

from homeassistant.components.climate import HVACMode
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import async_fire_time_changed

from tests.harness import Apply, FakeClock, SimHeating


async def _call(hass: HomeAssistant, service: str, entity_id: str, ctx=None, **data):
    await hass.services.async_call(
        "climate",
        service,
        {"entity_id": entity_id, **data},
        blocking=True,
        context=ctx,
    )


async def test_zone_is_a_real_climate_entity(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Living TRV")

    assert zone.entity_id == "climate.living_trv"
    state = hass.states.get(zone.entity_id)
    assert state.state == "heat"
    assert state.attributes["min_temp"] == 5.0
    assert state.attributes["max_temp"] == 25.0
    assert state.attributes["target_temp_step"] == 0.5
    assert state.attributes["hvac_modes"] == [HVACMode.HEAT, HVACMode.OFF]
    assert state.attributes["temperature"] == 18.0
    entry = er.async_get(hass).async_get(zone.entity_id)
    assert entry is not None and entry.platform == "heatwise_testsim"
    assert entry.device_id is not None
    device = dr.async_get(hass).async_get(entry.device_id)
    assert device.manufacturer == "tado°"


async def test_step_can_be_unreported(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("No step", target_temp_step=None)
    assert "target_temp_step" not in zone.state.attributes or (
        zone.state.attributes["target_temp_step"] is None
    )


async def test_area_via_device_entity_and_none(hass: HomeAssistant, sim: SimHeating):
    area_id = await sim.async_create_area("Living room")
    via_device = await sim.async_add_zone("A", area_id=area_id)
    on_entity = await sim.async_add_zone(
        "B", area_id=area_id, with_device=False, area_on="entity"
    )
    nowhere = await sim.async_add_zone("C")
    no_device = await sim.async_add_zone("D", with_device=False)

    registry = er.async_get(hass)
    assert registry.async_get(via_device.entity_id).area_id is None
    assert (
        er.async_get_effective_area_id(hass, registry.async_get(via_device.entity_id))
        == area_id
    )
    assert registry.async_get(on_entity.entity_id).area_id == area_id
    assert registry.async_get(on_entity.entity_id).device_id is None
    assert (
        er.async_get_effective_area_id(hass, registry.async_get(nowhere.entity_id))
        is None
    )
    assert registry.async_get(no_device.entity_id).device_id is None
    assert ar.async_get(hass).async_get_area(area_id).name == "Living room"


async def test_add_many_zones(hass: HomeAssistant, sim: SimHeating):
    zones = await sim.async_add_zones(3, prefix="Bed TRV")
    assert [z.entity_id for z in zones] == [
        "climate.bed_trv_1",
        "climate.bed_trv_2",
        "climate.bed_trv_3",
    ]
    assert set(sim.zones) == {z.entity_id for z in zones}


async def test_calls_are_recorded_with_context_and_echo_carries_it(
    hass: HomeAssistant, sim: SimHeating
):
    zone = await sim.async_add_zone("Living TRV")
    ctx = Context(parent_id="cmd-1")

    await _call(hass, "set_temperature", zone.entity_id, ctx, temperature=21.5)
    await _call(hass, "set_hvac_mode", zone.entity_id, ctx, hvac_mode="off")

    assert [c.service for c in zone.calls] == ["set_temperature", "set_hvac_mode"]
    assert zone.calls[0].data == {"temperature": 21.5}
    assert zone.calls[1].data == {"hvac_mode": "off"}
    assert zone.calls[0].context.id == ctx.id
    assert zone.last_call_context.id == ctx.id
    assert sim.calls == zone.calls
    # Immediate apply: the state changed inside the call and carries the caller's context.
    assert zone.hvac_mode == "off"
    assert zone.target == 21.5
    assert zone.state.context.id == ctx.id
    assert [c.service for c in zone.calls_of("set_hvac_mode")] == ["set_hvac_mode"]
    sim.clear_calls()
    assert zone.calls == [] and sim.calls == []


async def test_service_layer_validates_range(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Range", max_temp=22.0)
    with pytest.raises(ServiceValidationError):
        await _call(hass, "set_temperature", zone.entity_id, temperature=24.0)
    assert zone.calls == []


async def test_delayed_apply(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Slow")
    zone.set_apply(Apply.DELAYED, delay=10)
    ctx = Context()

    await _call(hass, "set_temperature", zone.entity_id, ctx, temperature=22.0)
    assert zone.target == 18.0  # not applied yet
    assert len(zone.calls) == 1

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=11))
    await hass.async_block_till_done()
    assert zone.target == 22.0
    assert zone.state.context.id == ctx.id


async def test_never_apply(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Deaf")
    zone.set_apply(Apply.NEVER)

    await _call(hass, "set_temperature", zone.entity_id, temperature=22.0)
    await _call(hass, "set_hvac_mode", zone.entity_id, hvac_mode="off")

    assert len(zone.calls) == 2
    assert zone.target == 18.0
    assert zone.hvac_mode == "heat"


async def test_off_revert_like_tado(hass: HomeAssistant, sim: SimHeating):
    """A setpoint on an Off zone is reverted to Off ~7 s later with a fresh context."""
    zone = await sim.async_add_zone("Tado", initial_hvac_mode=HVACMode.OFF)
    zone.off_revert_delay = 7
    ctx = Context(parent_id="cmd-2")

    await _call(hass, "set_temperature", zone.entity_id, ctx, temperature=21.0)
    assert (zone.hvac_mode, zone.target) == ("heat", 21.0)
    assert zone.state.context.id == ctx.id

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=8))
    await hass.async_block_till_done()
    assert zone.hvac_mode == "off"
    assert zone.state.context.id != ctx.id
    assert zone.state.context.user_id is None


async def test_no_revert_when_heat_was_sent_first(hass: HomeAssistant, sim: SimHeating):
    """Heat first, then the setpoint (the Heatwise write sequence): no revert."""
    zone = await sim.async_add_zone("Tado", initial_hvac_mode=HVACMode.OFF)
    zone.off_revert_delay = 7

    await _call(hass, "set_hvac_mode", zone.entity_id, hvac_mode="heat")
    await _call(hass, "set_temperature", zone.entity_id, temperature=21.0)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
    await hass.async_block_till_done()
    assert (zone.hvac_mode, zone.target) == ("heat", 21.0)


async def test_fail_next_calls(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Flaky")
    zone.fail_next_calls(1)

    with pytest.raises(HomeAssistantError):
        await _call(hass, "set_temperature", zone.entity_id, temperature=20.0)
    assert len(zone.calls) == 1  # recorded
    assert zone.target == 18.0  # no state change

    await _call(hass, "set_temperature", zone.entity_id, temperature=20.0)
    assert zone.target == 20.0


async def test_external_change_device_user_and_inherited_context(
    hass: HomeAssistant, sim: SimHeating
):
    zone = await sim.async_add_zone("Dial")
    await _call(
        hass,
        "set_temperature",
        zone.entity_id,
        Context(parent_id="cmd-2"),
        temperature=19.0,
    )

    device_ctx = zone.external_change(target=21.0)
    assert zone.target == 21.0
    assert device_ctx.user_id is None and device_ctx.parent_id is None
    assert zone.state.context.id == device_ctx.id
    assert zone.state.context.id != zone.last_call_context.id
    assert len(zone.calls) == 1  # an external change is not a call

    user_ctx = zone.external_change(target=22.0, user_id="other")
    assert zone.state.context.user_id == "other"
    assert user_ctx.user_id == "other"

    automation_ctx = zone.external_change(hvac_mode="off", parent_id="parent-1")
    assert zone.hvac_mode == "off"
    assert zone.state.context.parent_id == "parent-1"
    assert automation_ctx.parent_id == "parent-1"

    zone.external_change(target=23.0, context=zone.last_call_context)
    assert zone.state.context.id == zone.last_call_context.id


async def test_unavailable_and_back(hass: HomeAssistant, sim: SimHeating):
    zone = await sim.async_add_zone("Away")
    assert zone.available

    zone.set_available(False)
    assert zone.state.state == "unavailable"
    assert not zone.available

    zone.set_available(True)
    assert zone.available
    assert zone.hvac_mode == "heat"


async def test_set_current_temperature_changes_reading_only(
    hass: HomeAssistant, sim: SimHeating
):
    zone = await sim.async_add_zone("Reading")
    zone.set_current_temperature(17.5)
    assert zone.current_temperature == 17.5
    assert zone.target == 18.0
    assert zone.state.attributes["hvac_action"] == "heating"


def test_fake_clock():
    clock = FakeClock()
    start = clock.now()
    assert start.tzinfo is not None and start.utcoffset() == timedelta(0)
    clock.advance(minutes=90)
    assert clock.now() - start == timedelta(minutes=90)
    local = clock.to_local(clock.now())
    assert local.utcoffset() == timedelta(hours=1)  # Amsterdam, November
    clock.set(start)
    assert clock.now() == start
