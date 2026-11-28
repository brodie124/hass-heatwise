"""Climate platform of the test-only simulation integration."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import DOMAIN


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Hand the ``async_add_entities`` callback to the simulation hub.

    Zones are created later through ``SimHeating.async_add_zone`` (the same pattern
    the real Heatwise platforms use for runtime room changes).
    """
    hass.data[DOMAIN].async_add_entities = async_add_entities
