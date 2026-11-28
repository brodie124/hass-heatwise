"""Test-only integration providing simulated climate zones (never shipped).

It exists so tests use Home Assistant's *real* ``climate`` platform, entity
registry, device registry and area registry. The user-facing API is
``tests/harness`` (see its docstring); this package holds the integration glue and
the simulation classes in :mod:`.sim`.
"""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .const import DOMAIN, PLATFORMS


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Forward the entry to the climate platform."""
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload the climate platform (entities cancel their timers)."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


__all__ = ["DOMAIN", "async_setup_entry", "async_unload_entry"]
