"""The global mode select on the hub device (FR-121).

Spec: ``docs/04-ha-integration.md`` § Global entities, ADR-019.

``unique_id`` is ``<instance_id>_mode``. Options are ``home``, ``away`` and ``off``.
Selecting an option equals the app's ``heatwise/mode/set`` command with ``mode_source =
manual`` and the caller's ``Context`` (NFR-012); Off clears every override (FR-217). The
current option is ``None`` while the Store holds a mode that is not selectable (never, since ``away`` became selectable with the HA-person presence work).
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.select import SelectEntity
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import GlobalMode
from .engine.errors import ServiceError
from .entity import HeatwiseHubEntity, forget_add_entities, raise_for_service_error
from .runtime import HeatwiseConfigEntry

PARALLEL_UPDATES = 0

MODE_OPTIONS = [GlobalMode.HOME.value, GlobalMode.AWAY.value, GlobalMode.OFF.value]


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the global mode select."""
    runtime = entry.runtime_data
    coordinator = runtime.coordinator
    assert coordinator is not None
    runtime.add_entities[Platform.SELECT.value] = async_add_entities
    entry.async_on_unload(forget_add_entities(runtime, Platform.SELECT.value))
    instance_id = runtime.data["meta"]["instance_id"]
    async_add_entities([HeatwiseModeSelect(coordinator, instance_id)])


class HeatwiseModeSelect(HeatwiseHubEntity, SelectEntity):
    """Global mode: ``home``, ``away`` or ``off``."""

    _attr_translation_key = "mode"
    _attr_options = MODE_OPTIONS

    def __init__(self, coordinator: Any, instance_id: str) -> None:
        """Create the select with ``unique_id`` ``<instance_id>_mode``."""
        super().__init__(coordinator, instance_id, "mode")

    @property
    def current_option(self) -> str | None:
        """Return the global mode when it is selectable."""
        mode = self.coordinator.global_mode().value
        return mode if mode in MODE_OPTIONS else None

    async def async_select_option(self, option: str) -> None:
        """Set the global mode (``mode_source = manual``)."""
        try:
            self.coordinator.service.set_mode(option, self._context)
        except ServiceError as err:
            raise_for_service_error(err)
