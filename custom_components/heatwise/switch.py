"""The global Away switch on the hub device (FR-121; 04 Global entities, ADR-021).

``unique_id`` is ``<instance_id>_away``. On means the global mode is Away; turning it on
or off is a manual mode set (``mode_source = manual``, the manual hold of FR-312) with the
caller's ``Context`` (NFR-012). Turning it off sets Home, but only from Away: while the
mode is Off, turn off is a no-op (Off is never changed implicitly, FR-212). The switch
is off while the mode is Off, and turning it on sets Away.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import GlobalMode
from .engine.errors import ServiceError
from .entity import HeatwiseHubEntity, forget_add_entities, raise_for_service_error
from .runtime import HeatwiseConfigEntry

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the global Away switch."""
    runtime = entry.runtime_data
    coordinator = runtime.coordinator
    assert coordinator is not None
    runtime.add_entities[Platform.SWITCH.value] = async_add_entities
    entry.async_on_unload(forget_add_entities(runtime, Platform.SWITCH.value))
    instance_id = runtime.data["meta"]["instance_id"]
    async_add_entities([HeatwiseAwaySwitch(coordinator, instance_id)])


class HeatwiseAwaySwitch(HeatwiseHubEntity, SwitchEntity):
    """On = global mode Away."""

    _attr_translation_key = "away"

    def __init__(self, coordinator: Any, instance_id: str) -> None:
        """Create the switch with ``unique_id`` ``<instance_id>_away``."""
        super().__init__(coordinator, instance_id, "away")

    @property
    def is_on(self) -> bool:
        """Return True only while the mode is Away."""
        return self.coordinator.global_mode() is GlobalMode.AWAY

    def _set(self, mode: GlobalMode) -> None:
        try:
            self.coordinator.service.set_mode(mode.value, self._context)
        except ServiceError as err:
            raise_for_service_error(err)

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Set Away (manual)."""
        self._set(GlobalMode.AWAY)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Set Home (manual), only when the mode is Away; a no-op otherwise."""
        if self.is_on:
            self._set(GlobalMode.HOME)
