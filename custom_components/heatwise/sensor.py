"""Per-room sensors: the statistics sensors (FR-701) and room humidity.

Spec: ``docs/04-ha-integration.md`` § Entity catalogue and § Statistics sensors.

==========================  ===========================  ===============================
``unique_id``               Meaning                      Class
==========================  ===========================  ===============================
``<room_uuid>_temperature`` room temperature             ``temperature``, ``measurement``
``<room_uuid>_target``      numeric effective target;    ``temperature``, ``measurement``
                            ``unknown`` while Off
``<room_uuid>_heating_demand`` 100 x heating / available ``%``, ``measurement``
                            zones (hourly mean = duty
                            cycle)
``<room_uuid>_humidity``    room humidity (Could),       ``humidity``, ``measurement``,
                            disabled by default          ``%``
==========================  ===========================  ===============================

The first three are the statistics sensors: only sensors with a ``state_class`` get
long-term statistics (a climate entity has none). They exist while
``settings.general.statistics_sensors`` is on (default) and follow that setting at
runtime: switching it off removes them from the registry, switching it on adds them
again with their previous entity ids (04 Runtime room changes, "Restore").

Temperatures come from the coordinator's room state in HA's display unit, so the native
unit of the sensors is HA's temperature unit.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE, Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import DOMAIN, OFF, SIGNAL_GLOBAL_UPDATED, HousePresence
from .entity import (
    HeatwiseHubEntity,
    HeatwiseRoomEntity,
    async_setup_room_platform,
)
from .models import Room, RoomState
from .runtime import HeatwiseConfigEntry

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class HeatwiseSensorDescription(SensorEntityDescription):
    """Sensor description with the ``unique_id`` suffix and the value reader."""

    suffix: str
    statistics: bool = False
    zones_required: bool = True
    temperature: bool = False


def _numeric(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


SENSORS: tuple[HeatwiseSensorDescription, ...] = (
    HeatwiseSensorDescription(
        key="temperature",
        suffix="_temperature",
        translation_key="temperature",
        device_class=SensorDeviceClass.TEMPERATURE,
        state_class=SensorStateClass.MEASUREMENT,
        statistics=True,
        zones_required=False,
        temperature=True,
    ),
    HeatwiseSensorDescription(
        key="target",
        suffix="_target",
        translation_key="target",
        device_class=SensorDeviceClass.TEMPERATURE,
        state_class=SensorStateClass.MEASUREMENT,
        statistics=True,
        temperature=True,
    ),
    HeatwiseSensorDescription(
        key="heating_demand",
        suffix="_heating_demand",
        translation_key="heating_demand",
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        statistics=True,
    ),
    HeatwiseSensorDescription(
        key="humidity",
        suffix="_humidity",
        translation_key="humidity",
        device_class=SensorDeviceClass.HUMIDITY,
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        entity_registry_enabled_default=False,
        zones_required=False,
    ),
)


class HeatwiseRoomSensor(HeatwiseRoomEntity, SensorEntity):
    """One per-room sensor, described by a :class:`HeatwiseSensorDescription`."""

    entity_description: HeatwiseSensorDescription

    def __init__(
        self,
        coordinator: Any,
        room: Room,
        description: HeatwiseSensorDescription,
    ) -> None:
        """Create the sensor with ``unique_id`` ``<room_uuid><suffix>``."""
        super().__init__(coordinator, room, description.suffix)
        self.entity_description = description
        self.zones_required = description.zones_required
        if description.temperature:
            self._attr_native_unit_of_measurement = coordinator.builder.units.unit

    def _apply(self, state: RoomState) -> None:
        """Read the value from the room state (04 Statistics sensors)."""
        key = self.entity_description.key
        if self.entity_description.temperature:
            self._attr_native_unit_of_measurement = self.coordinator.builder.units.unit
        if key == "temperature":
            self._attr_native_value = state["current_temperature"]
        elif key == "target":
            # ``unknown`` while the effective target is Off (charts show a gap).
            target = state["effective_target"]
            self._attr_native_value = None if target == OFF else _numeric(target)
        elif key == "heating_demand":
            self._attr_native_value = state["heating_demand"]
        else:
            self._attr_native_value = state["humidity"]


class HeatwiseHousePresenceSensor(HeatwiseHubEntity, SensorEntity):
    """House presence (FR-310): ``home``, ``arriving``, ``away`` or ``unknown``.

    ``unique_id`` ``<instance_id>_house_presence`` on the hub device; disabled by default
    (04 Entity catalogue). Not persisted: it follows the presence engine.
    """

    _attr_translation_key = "house_presence"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = [p.value for p in HousePresence]
    _attr_entity_registry_enabled_default = False

    def __init__(self, coordinator: Any, instance_id: str) -> None:
        """Create the sensor with ``unique_id`` ``<instance_id>_house_presence``."""
        super().__init__(coordinator, instance_id, "house_presence")

    @property
    def native_value(self) -> str:
        """Return the current house presence."""
        return self.coordinator.house_presence.value


def statistics_enabled(entry: HeatwiseConfigEntry) -> bool:
    """Return ``settings.general.statistics_sensors`` (FR-701)."""
    return bool(entry.runtime_data.data["settings"]["general"]["statistics_sensors"])


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the room sensors and keep the statistics sensors in line with the setting."""
    runtime = entry.runtime_data

    def build(coordinator: Any, room: Room) -> list[HeatwiseRoomSensor]:
        with_statistics = statistics_enabled(entry)
        return [
            HeatwiseRoomSensor(coordinator, room, description)
            for description in SENSORS
            if with_statistics or not description.statistics
        ]

    tracker = async_setup_room_platform(
        entry, Platform.SENSOR.value, async_add_entities, build
    )
    coordinator = runtime.coordinator
    assert coordinator is not None
    async_add_entities(
        [HeatwiseHousePresenceSensor(coordinator, runtime.data["meta"]["instance_id"])]
    )

    @callback
    def settings_changed() -> None:
        """Create or remove the statistics sensors when the setting flips (no reload)."""
        coordinator = runtime.coordinator
        if coordinator is None:
            return
        if statistics_enabled(entry):
            for room in coordinator.rooms.active_rooms():
                fresh = tracker.claim(build(coordinator, room))
                if fresh:
                    async_add_entities(fresh)
            return
        registry = er.async_get(hass)
        stale = {
            f"{room['id']}{description.suffix}"
            for room in coordinator.rooms.active_rooms()
            for description in SENSORS
            if description.statistics
        }
        tracker.live -= stale
        for unique_id in stale:
            entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
            if entity_id is not None:
                registry.async_remove(entity_id)

    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_GLOBAL_UPDATED, settings_changed)
    )
