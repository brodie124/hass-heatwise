"""Helpers shared by the entity-platform tests (no tests of its own).

``PLATFORMS`` is empty in ``const.py`` until the orchestrator adds the entity platforms at
merge, so the helpers patch the name ``custom_components.heatwise.PLATFORMS`` that
``async_setup_entry`` reads; setup then forwards the platforms for real.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.climate import HVACMode
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from custom_components.heatwise.const import DOMAIN
from tests.harness.coordinator import RunningEnv, async_setup_running

ENTITY_PLATFORMS = [
    Platform.CLIMATE,
    Platform.SENSOR,
    Platform.BINARY_SENSOR,
    Platform.SELECT,
    Platform.SWITCH,
]

# unique_id suffix -> platform domain of every MVP room entity (04 Entity catalogue).
ROOM_ENTITIES = {
    "": "climate",
    "_temperature": "sensor",
    "_target": "sensor",
    "_heating_demand": "sensor",
    "_humidity": "sensor",
    "_override": "binary_sensor",
    "_heating": "binary_sensor",
}


async def async_setup_entities(
    monkeypatch: Any,
    hass: HomeAssistant,
    hass_storage: Any,
    sim: Any,
    freezer: Any,
    **kwargs: Any,
) -> RunningEnv:
    """Set the integration up with the entity platforms loaded (see the module doc)."""
    monkeypatch.setattr("custom_components.heatwise.PLATFORMS", list(ENTITY_PLATFORMS))
    return await async_setup_running(hass, hass_storage, sim, freezer, **kwargs)


def entity_id(hass: HomeAssistant, domain: str, unique_id: str) -> str:
    """Resolve an entity id through the registry by ``unique_id`` (NFR-103)."""
    found = er.async_get(hass).async_get_entity_id(domain, DOMAIN, unique_id)
    assert found is not None, f"no {domain} entity with unique_id {unique_id}"
    return found


def room_entity(hass: HomeAssistant, room_id: str, suffix: str = "") -> str:
    """Return the entity id of a room entity by its unique_id suffix."""
    return entity_id(hass, ROOM_ENTITIES[suffix], f"{room_id}{suffix}")


def room_unique_ids(hass: HomeAssistant, entry_id: str, room_id: str) -> set[str]:
    """Return the unique_ids of the room's registry entries."""
    registry = er.async_get(hass)
    return {
        e.unique_id
        for e in er.async_entries_for_config_entry(registry, entry_id)
        if e.unique_id == room_id or e.unique_id.startswith(f"{room_id}_")
    }


def hvac(hass: HomeAssistant, entity: str) -> HVACMode:
    """Return the climate entity's ``hvac_mode`` as the enum."""
    state = hass.states.get(entity)
    assert state is not None
    return HVACMode(state.state)
