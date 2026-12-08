"""Away switch, Away option and house presence sensor (04 Global entities, ADR-021).

Requirements: FR-121 (global entities), FR-301/FR-312 (manual mode set), FR-310 (house
presence), NFR-012 (caller context).
"""

from __future__ import annotations

from homeassistant.components.select import (
    ATTR_OPTION,
    DOMAIN as SELECT_DOMAIN,
    SERVICE_SELECT_OPTION,
)
from homeassistant.components.switch import DOMAIN as SWITCH_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_OFF,
    STATE_ON,
)
from homeassistant.helpers import entity_registry as er

from tests.test_entity_support import async_setup_entities, entity_id

PERSON = "person.alice"


async def _setup(hass, hass_storage, sim, freezer, monkeypatch):
    hass.states.async_set(PERSON, "home", {"friendly_name": "Alice"})
    return await async_setup_entities(
        monkeypatch,
        hass,
        hass_storage,
        sim,
        freezer,
        settings={"presence": {"participants": [PERSON]}},
    )


async def _call(hass, env, domain, service, **data):
    await hass.services.async_call(
        domain, service, data, blocking=True, context=env.ctx()
    )
    await env.advance(seconds=1)


async def test_away_switch_is_a_manual_mode_set(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-121/FR-312: on = Away (manual), off = Home; follows the mode."""
    env = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    switch = entity_id(hass, "switch", f"{env.data['meta']['instance_id']}_away")
    assert hass.states.get(switch).state == STATE_OFF
    await _call(hass, env, SWITCH_DOMAIN, SERVICE_TURN_ON, **{ATTR_ENTITY_ID: switch})
    glob = env.data["global"]
    assert glob["mode"] == "away" and glob["mode_source"] == "manual"
    assert glob["changed_by_user_id"] == env.admin.id
    assert hass.states.get(switch).state == STATE_ON
    await _call(hass, env, SWITCH_DOMAIN, SERVICE_TURN_OFF, **{ATTR_ENTITY_ID: switch})
    assert env.data["global"]["mode"] == "home"
    assert hass.states.get(switch).state == STATE_OFF
    env.service.set_mode("off", env.ctx())
    await hass.async_block_till_done()
    assert hass.states.get(switch).state == STATE_OFF  # Off is not Away
    await _call(hass, env, SWITCH_DOMAIN, SERVICE_TURN_ON, **{ATTR_ENTITY_ID: switch})
    assert env.data["global"]["mode"] == "away"  # on while Off sets Away


async def test_away_switch_turn_off_does_not_turn_off_house_back_on(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-212/FR-311: turn_off while the mode is Off is a no-op (Off untouched)."""
    env = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    switch = entity_id(hass, "switch", f"{env.data['meta']['instance_id']}_away")
    env.service.set_mode("off", env.ctx())
    await hass.async_block_till_done()
    await _call(hass, env, SWITCH_DOMAIN, SERVICE_TURN_OFF, **{ATTR_ENTITY_ID: switch})
    assert env.data["global"]["mode"] == "off"


async def test_mode_select_offers_and_selects_away(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-121/FR-312: the select has the Away option; selecting it is manual."""
    env = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    select = entity_id(hass, "select", f"{env.data['meta']['instance_id']}_mode")
    assert hass.states.get(select).attributes["options"] == ["home", "away", "off"]
    await _call(
        hass,
        env,
        SELECT_DOMAIN,
        SERVICE_SELECT_OPTION,
        **{ATTR_ENTITY_ID: select, ATTR_OPTION: "away"},
    )
    assert hass.states.get(select).state == "away"
    assert env.data["global"]["mode_source"] == "manual"


async def test_house_presence_sensor_is_disabled_by_default_and_follows_presence(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-310/04 catalogue: enum sensor, disabled by default; enabled it shows presence."""
    env = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    unique_id = f"{env.data['meta']['instance_id']}_house_presence"
    registry = er.async_get(hass)
    eid = entity_id(hass, "sensor", unique_id)
    entry = registry.async_get(eid)
    assert entry.disabled_by is er.RegistryEntryDisabler.INTEGRATION
    assert hass.states.get(eid) is None
    registry.async_update_entity(eid, disabled_by=None)
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    await hass.config_entries.async_reload(env.entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "home"
    assert hass.states.get(eid).attributes["options"] == [
        "home",
        "arriving",
        "away",
        "unknown",
    ]
    hass.states.async_set(PERSON, "not_home", {"friendly_name": "Alice"})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "away"
