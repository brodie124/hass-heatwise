"""The global mode select (hub device): options, selection, context.

Requirements: FR-121 (options Home, Away and Off), FR-217 (Off clears overrides),
FR-301 (global mode), NFR-012 (caller context), 04 Global entities.
"""

from __future__ import annotations

from homeassistant.components.select import (
    ATTR_OPTION,
    ATTR_OPTIONS,
    DOMAIN as SELECT_DOMAIN,
    SERVICE_SELECT_OPTION,
)
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError
import pytest

from tests.test_entity_support import async_setup_entities, entity_id, room_entity


async def _select(hass, env):
    return entity_id(hass, "select", f"{env.data['meta']['instance_id']}_mode")


async def _choose(hass, env, select, option, context: Context | None = None):
    await hass.services.async_call(
        SELECT_DOMAIN,
        SERVICE_SELECT_OPTION,
        {ATTR_ENTITY_ID: select, ATTR_OPTION: option},
        blocking=True,
        context=context or env.ctx(),
    )
    await env.advance(seconds=1)


async def test_mode_select_has_home_away_and_off(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-121: options are Home, Away and Off (ADR-021); state mirrors the mode."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    state = hass.states.get(await _select(hass, env))
    assert state.attributes[ATTR_OPTIONS] == ["home", "away", "off"]
    assert state.state == "home"


async def test_selecting_off_sets_manual_mode_and_clears_overrides(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-301/FR-217: selecting Off = ``mode/set`` (manual) with the caller's context;
    every override is cleared and the room targets follow."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    select, rid, zone = await _select(hass, env), env.room_id(), env.zone()
    env.service.set_override(rid, 23.0, context=env.ctx())
    await env.advance(seconds=1)
    ctx = env.ctx(env.user)
    await _choose(hass, env, select, "off", ctx)
    assert hass.states.get(select).state == "off"
    glob = env.data["global"]
    assert glob["mode"] == "off" and glob["mode_source"] == "manual"
    assert glob["changed_by_user_id"] == env.user.id
    assert env.overrides.get_active(rid) is None
    assert zone.hvac_mode == "off"  # global Off is applied to the zone
    assert zone.last_call_context.parent_id == ctx.id
    # the room entities follow (reason global_off) and Home brings the schedule back
    assert hass.states.get(room_entity(hass, rid)).attributes["reason"] == "global_off"
    await _choose(hass, env, select, "home")
    assert hass.states.get(select).state == "home"
    assert zone.hvac_mode == "heat" and zone.target == 20.0


async def test_select_follows_a_mode_change_from_the_app(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """The entity follows the app's own ``mode/set`` through the global signal."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    select = await _select(hass, env)
    env.service.set_mode("off", env.ctx())
    await hass.async_block_till_done()
    assert hass.states.get(select).state == "off"


async def test_select_rejects_unknown_option(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """An option outside home/away/off is refused by HA before the service layer."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    select = await _select(hass, env)
    with pytest.raises(ServiceValidationError):
        await _choose(hass, env, select, "eco")
    assert env.data["global"]["mode"] == "home"
