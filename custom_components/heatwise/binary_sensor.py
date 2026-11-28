"""Per-room binary sensors: override active and heating (FR-122).

Spec: ``docs/04-ha-integration.md`` § Entity catalogue.

* ``<room_uuid>_override``: on while the room holds an override of any source (manual in
  the app, in HA or on a device, boost). Available whenever the room is enabled.
* ``<room_uuid>_heating`` (``device_class: heat``): on while any zone's ``hvac_action`` is
  ``heating``. Unavailable while no zone is available. Binary sensors get no long-term
  statistics, which is why the heating *demand* is a separate sensor (FR-701).

The window open state (``<room_uuid>_window``) is P3 and not created.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .entity import HeatwiseRoomEntity, async_setup_room_platform
from .models import Room, RoomState
from .runtime import HeatwiseConfigEntry

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class HeatwiseBinarySensorDescription(BinarySensorEntityDescription):
    """Binary-sensor description with the ``unique_id`` suffix."""

    suffix: str
    zones_required: bool = True


BINARY_SENSORS: tuple[HeatwiseBinarySensorDescription, ...] = (
    HeatwiseBinarySensorDescription(
        key="override",
        suffix="_override",
        translation_key="override",
        zones_required=False,
    ),
    HeatwiseBinarySensorDescription(
        key="heating",
        suffix="_heating",
        translation_key="heating",
        device_class=BinarySensorDeviceClass.HEAT,
    ),
)


class HeatwiseRoomBinarySensor(HeatwiseRoomEntity, BinarySensorEntity):
    """One per-room binary sensor."""

    entity_description: HeatwiseBinarySensorDescription

    def __init__(
        self,
        coordinator: Any,
        room: Room,
        description: HeatwiseBinarySensorDescription,
    ) -> None:
        """Create the sensor with ``unique_id`` ``<room_uuid><suffix>``."""
        super().__init__(coordinator, room, description.suffix)
        self.entity_description = description
        self.zones_required = description.zones_required

    def _apply(self, state: RoomState) -> None:
        """Read the value from the room state."""
        if self.entity_description.key == "override":
            self._attr_is_on = state["override"] is not None
        else:
            self._attr_is_on = state["heating"]


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the per-room binary sensors and follow runtime room changes."""
    async_setup_room_platform(
        entry,
        Platform.BINARY_SENSOR.value,
        async_add_entities,
        lambda coordinator, room: [
            HeatwiseRoomBinarySensor(coordinator, room, description)
            for description in BINARY_SENSORS
        ],
    )
