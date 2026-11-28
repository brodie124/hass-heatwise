"""Per-room binary sensors: override active and heating.

Requirements: FR-122 (per-room "override active" and "heating" binary sensors), FR-212
(an override ends and the flag clears), 04 Entity catalogue (heating has
``device_class: heat``).
"""

from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass

from tests.test_entity_support import async_setup_entities, room_entity


def _state(hass, env, suffix):
    return hass.states.get(room_entity(hass, env.room_id(), suffix))


async def test_override_active_follows_the_override(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-122: on while an override of any source is active, off after Resume."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    rid = env.room_id()
    assert _state(hass, env, "_override").state == "off"
    env.service.set_override(rid, 22.0, context=env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_override").state == "on"
    env.service.resume(rid, env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_override").state == "off"
    env.service.start_boost(rid, env.ctx())  # boost is an override too
    await env.advance(seconds=1)
    assert _state(hass, env, "_override").state == "on"


async def test_override_active_clears_when_the_override_ends(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-212: until-next-block ends at the boundary (10:15) and the flag follows."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    env.service.set_override(env.room_id(), 22.0, context=env.ctx())
    await env.advance(seconds=1)
    assert _state(hass, env, "_override").state == "on"
    await env.advance(minutes=16)
    assert _state(hass, env, "_override").state == "off"


async def test_heating_follows_any_zone_heating(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-122: ``heating`` is on while any zone's ``hvac_action`` is heating
    (``device_class: heat``) and unavailable while no zone is available."""
    env = await async_setup_entities(
        monkeypatch, hass, hass_storage, sim, freezer, rooms=(("Living room", 2),)
    )
    zones = env.zones["Living room"]
    heating = _state(hass, env, "_heating")
    assert heating.state == "on"
    assert heating.attributes["device_class"] == BinarySensorDeviceClass.HEAT
    zones[0].set_current_temperature(21.0)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating").state == "on"  # the other zone still heats
    zones[1].set_current_temperature(21.0)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating").state == "off"
    for zone in zones:
        zone.set_available(False)
    await hass.async_block_till_done()
    assert _state(hass, env, "_heating").state == "unavailable"
