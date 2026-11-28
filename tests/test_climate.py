"""The room climate entity: proxy semantics, attributes, mappings and context.

Requirements: FR-120 (proxy: set temperature -> override, auto -> Resume, off -> Off
override, preset boost -> boost, never writes zones directly), FR-212/FR-240 (the entity
override ends as the room policy says), FR-215 (boost), FR-217 (global Off), NFR-012 (the
caller's context reaches the zone write), NFR-701 (small attribute set), 04 Room climate
entity, 09 Override semantics.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from homeassistant.components.climate import (
    ATTR_HVAC_ACTION,
    ATTR_HVAC_MODES,
    ATTR_MAX_TEMP,
    ATTR_MIN_TEMP,
    ATTR_PRESET_MODE,
    ATTR_PRESET_MODES,
    ATTR_TARGET_TEMP_STEP,
    DOMAIN as CLIMATE_DOMAIN,
    SERVICE_SET_HVAC_MODE,
    SERVICE_SET_PRESET_MODE,
    SERVICE_SET_TEMPERATURE,
    HVACAction,
    HVACMode,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ATTR_TEMPERATURE,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
)
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError
import pytest

from custom_components.heatwise.const import OverrideSource
from tests.harness.coordinator import RunningEnv, week_of
from tests.test_entity_support import async_setup_entities, hvac, room_entity


async def _call(
    hass: HomeAssistant,
    env: RunningEnv,
    service: str,
    entity: str,
    context: Context | None = None,
    **data: Any,
) -> Context:
    context = context or env.ctx()
    await hass.services.async_call(
        CLIMATE_DOMAIN,
        service,
        {ATTR_ENTITY_ID: entity, **data},
        blocking=True,
        context=context,
    )
    await env.advance(seconds=1)
    return context


async def _setup(hass, hass_storage, sim, freezer, monkeypatch, **kw):
    env = await async_setup_entities(
        monkeypatch, hass, hass_storage, sim, freezer, **kw
    )
    return env, room_entity(hass, env.room_id())


async def test_attributes_follow_the_room_state(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04 Room climate entity: modes, range, step, features, action, targets, extras."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    state = hass.states.get(climate)
    attrs = state.attributes
    assert state.state == "auto"
    assert attrs[ATTR_HVAC_MODES] == [HVACMode.AUTO, HVACMode.HEAT, HVACMode.OFF]
    assert attrs[ATTR_PRESET_MODES] == ["none", "boost"]
    assert attrs[ATTR_PRESET_MODE] == "none"
    assert attrs[ATTR_TARGET_TEMP_STEP] == 0.5
    assert attrs[ATTR_MIN_TEMP] == 5.0 and attrs[ATTR_MAX_TEMP] == 25.0
    assert attrs[ATTR_TEMPERATURE] == 20.0  # numeric effective target
    assert attrs["current_temperature"] == 19.0  # zone reading (no room sensor)
    assert attrs[ATTR_HVAC_ACTION] == HVACAction.HEATING  # 19.0 < 20.0
    # TARGET_TEMPERATURE (1) | PRESET_MODE (16) | TURN_OFF (128) | TURN_ON (256)
    assert attrs[ATTR_SUPPORTED_FEATURES] == 1 | 16 | 128 | 256
    # NFR-701: only the six small extras
    extras = {
        k: attrs[k]
        for k in (
            "reason",
            "override_source",
            "override_ends_at",
            "scheduled_target",
            "next_change_at",
            "next_change_target",
        )
    }
    assert extras == {
        "reason": "schedule",
        "override_source": None,
        "override_ends_at": None,
        "scheduled_target": 20.0,
        "next_change_at": "2026-11-23T09:15:00Z",
        "next_change_target": 21.0,
    }
    # Idle: the zone reaches the target
    env.zone().set_current_temperature(21.0)
    await hass.async_block_till_done()
    assert hass.states.get(climate).attributes[ATTR_HVAC_ACTION] == HVACAction.IDLE


async def test_set_temperature_is_an_entity_override_with_caller_context(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-120/NFR-012: ``set_temperature`` -> override ``source = entity``, ending per the
    room policy; the zone write carries the caller as parent context."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    rid, zone = env.room_id(), env.zone()
    ctx = await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=22.5)
    override = env.overrides.get_active(rid)
    assert override["source"] == OverrideSource.ENTITY.value
    assert override["target"] == 22.5
    assert override["created_by_user_id"] == env.admin.id
    assert override["context_id"] == ctx.id
    # room policy until_next_block: ends at the block boundary 10:15 local = 09:15Z
    assert override["end"] == {
        "type": "until_next_block",
        "ends_at": "2026-11-23T09:15:00Z",
    }
    # the engine (not the entity) wrote the zone, parented to the caller's context
    assert zone.target == 22.5
    own = zone.last_call_context
    assert own.user_id == env.admin.id and own.parent_id == ctx.id
    state = hass.states.get(climate)
    assert state.state == "heat" and state.attributes[ATTR_TEMPERATURE] == 22.5
    assert state.attributes["override_source"] == "entity"
    assert state.attributes["reason"] == "override"
    assert hass.states.get(room_entity(hass, rid, "_override")).state == "on"


async def test_set_temperature_ends_as_the_room_policy_says(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """OQ-025/FR-240: an entity call has no end of its own; a fixed-duration room policy
    decides it."""
    env, climate = await _setup(
        hass,
        hass_storage,
        sim,
        freezer,
        monkeypatch,
        room_overrides={
            "override_policy": {"type": "fixed_duration", "duration_min": 90}
        },
    )
    await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=23.0)
    override = env.overrides.get_active(env.room_id())
    assert override["end"]["type"] == "fixed_duration"
    created = datetime.fromisoformat(override["created_at"])
    assert datetime.fromisoformat(override["end"]["ends_at"]) - created == timedelta(
        minutes=90
    )


async def test_set_temperature_validation_errors(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """Targets outside the room range or off the step answer as validation errors and
    change nothing."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    sim.clear_calls()
    # 24.9 is inside the range but off the 0.5 step: the service layer refuses it
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(
            CLIMATE_DOMAIN,
            SERVICE_SET_TEMPERATURE,
            {ATTR_ENTITY_ID: climate, ATTR_TEMPERATURE: 24.9},
            blocking=True,
            context=env.ctx(),
        )
    assert env.overrides.get_active(env.room_id()) is None
    assert sim.calls == []


async def test_hvac_off_and_turn_off_override_with_off(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-120: ``off`` / ``turn_off`` -> Off override; ``hvac_mode`` and action follow."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    rid, zone = env.room_id(), env.zone()
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="off")
    override = env.overrides.get_active(rid)
    assert override["source"] == "entity" and override["target"] == "off"
    assert zone.hvac_mode == "off"
    state = hass.states.get(climate)
    assert state.state == "off" and state.attributes[ATTR_HVAC_ACTION] == HVACAction.OFF
    assert state.attributes[ATTR_TEMPERATURE] is None  # null while Off
    # back to auto, then turn_off does the same as hvac_mode off
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="auto")
    assert hvac(hass, climate) == HVACMode.AUTO
    await _call(hass, env, SERVICE_TURN_OFF, climate)
    assert hvac(hass, climate) == HVACMode.OFF
    assert env.overrides.get_active(rid)["target"] == "off"


async def test_hvac_auto_resumes_the_schedule(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-120/FR-214: ``auto`` = Resume schedule (a no-op without an override)."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    rid, zone = env.room_id(), env.zone()
    await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=23.0)
    assert zone.target == 23.0
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="auto")
    assert env.overrides.get_active(rid) is None
    assert zone.target == 20.0
    assert hvac(hass, climate) == HVACMode.AUTO
    sim.clear_calls()
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="auto")
    assert sim.calls == []


async def test_hvac_heat_leaves_off_at_the_scheduled_target_else_noop(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04: ``heat`` while the effective target is Off overrides at the scheduled numeric
    target; otherwise it is a no-op."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    rid, zone = env.room_id(), env.zone()
    # numeric target: no-op, no new override
    sim.clear_calls()
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="heat")
    assert env.overrides.get_active(rid) is None and sim.calls == []
    # Off override -> heat: override at the scheduled 20.0 (source entity)
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="off")
    assert hvac(hass, climate) == HVACMode.OFF
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="heat")
    override = env.overrides.get_active(rid)
    assert override["source"] == "entity" and override["target"] == 20.0
    assert zone.hvac_mode == "heat" and zone.target == 20.0
    assert hvac(hass, climate) == HVACMode.HEAT
    # turn_on equals heat: with a numeric target it changes nothing
    sim.clear_calls()
    await _call(hass, env, SERVICE_TURN_ON, climate)
    assert env.overrides.get_active(rid)["target"] == 20.0 and sim.calls == []


async def test_hvac_heat_uses_next_numeric_target_when_schedule_is_off(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04: when the scheduled target itself is Off, ``heat`` takes the next block's."""
    env, climate = await _setup(
        hass,
        hass_storage,
        sim,
        freezer,
        monkeypatch,
        days=week_of(
            ("00:00", 17.0), ("06:30", "off"), ("10:15", 21.0), ("18:00", 18.0)
        ),
        zone_options={"initial_hvac_mode": "off"},
    )
    assert env.overrides.get_active(env.room_id()) is None  # zone starts Off: matches
    assert hvac(hass, climate) == HVACMode.AUTO
    assert hass.states.get(climate).attributes[ATTR_HVAC_ACTION] == HVACAction.OFF
    await _call(hass, env, SERVICE_SET_HVAC_MODE, climate, hvac_mode="heat")
    assert env.overrides.get_active(env.room_id())["target"] == 21.0


async def test_global_off_blocks_heat_and_clears_overrides(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-217: global Off clears overrides; ``heat`` cannot override global Off."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=23.0)
    env.service.set_mode("off", env.ctx())
    await env.advance(seconds=1)
    assert env.overrides.get_active(env.room_id()) is None
    state = hass.states.get(climate)
    assert state.state == "auto" and state.attributes["reason"] == "global_off"
    assert state.attributes[ATTR_HVAC_ACTION] == HVACAction.OFF
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(
            CLIMATE_DOMAIN,
            SERVICE_SET_HVAC_MODE,
            {ATTR_ENTITY_ID: climate, "hvac_mode": "heat"},
            blocking=True,
            context=env.ctx(),
        )


async def test_preset_boost_starts_a_boost_and_none_resumes_it(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-120/FR-215: preset ``boost`` starts a boost; ``none`` resumes only a boost."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    rid, zone = env.room_id(), env.zone()
    boost_temp = env.data["settings"]["general"]["boost_temp"]
    ctx = await _call(hass, env, SERVICE_SET_PRESET_MODE, climate, preset_mode="boost")
    override = env.overrides.get_active(rid)
    assert override["source"] == "boost" and override["target"] == boost_temp
    assert override["created_by_user_id"] == env.admin.id
    assert zone.target == boost_temp
    assert zone.last_call_context.parent_id == ctx.id
    state = hass.states.get(climate)
    assert state.attributes[ATTR_PRESET_MODE] == "boost" and state.state == "heat"
    # preset none resumes the schedule
    await _call(hass, env, SERVICE_SET_PRESET_MODE, climate, preset_mode="none")
    assert env.overrides.get_active(rid) is None
    assert hass.states.get(climate).attributes[ATTR_PRESET_MODE] == "none"
    assert zone.target == 20.0
    # preset none with a *manual* override running leaves it alone
    await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=22.0)
    await _call(hass, env, SERVICE_SET_PRESET_MODE, climate, preset_mode="none")
    assert env.overrides.get_active(rid)["target"] == 22.0


async def test_entity_commands_do_not_write_zones_directly(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-120: an accepted command is written to the zone once, by the engine."""
    env, climate = await _setup(hass, hass_storage, sim, freezer, monkeypatch)
    sim.clear_calls()
    await _call(hass, env, SERVICE_SET_TEMPERATURE, climate, temperature=21.5)
    assert [c.service for c in sim.calls] == ["set_temperature"]
    assert sim.calls[0].data[ATTR_TEMPERATURE] == 21.5
