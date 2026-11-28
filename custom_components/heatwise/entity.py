"""Shared base classes and platform wiring of the Heatwise entities (power-user surface).

Spec: ``docs/04-ha-integration.md`` § Entities (Devices, Entity catalogue, Runtime room
changes), ADR-019. Entities are a convenience for HA power users; the web UI never depends
on them (FR-123).

Design
------
* **Devices (FR-119).** One ``SERVICE`` device per room, identifier ``(heatwise,
  <room_uuid>)``, named like the room, with the room's area as ``suggested_area`` (the
  room manager keeps name and area current afterwards). One hub device ``(heatwise,
  <meta.instance_id>)`` named "Heatwise" holds the global entities.
* **Identity (NFR-102, NFR-103).** ``unique_id`` is ``<room_uuid>[_suffix]`` for room
  entities and ``<instance_id>_<key>`` for global ones: no names, areas, entity ids or
  domains. ``has_entity_name = True`` with ``translation_key`` names from
  ``translations/en.json``; nothing here builds an entity id.
* **State.** Entities hold no state of their own. Every update re-reads the coordinator's
  ``builder.room_state(room_id)`` / ``global_state()`` on
  ``signal_room_updated(room_id)`` / ``SIGNAL_GLOBAL_UPDATED`` (the dispatcher signals of
  the coordinator, p8).
* **Availability.** A room's entities are unavailable while the room is disabled (04 rooms
  map, ``enabled``) or has no available zone (04 ``RoomState.effective_target`` is
  null "when unknown (no zone available)"); the sensors that can still be read without
  zones (temperature with its own room sensor, humidity, override active) only depend on
  the room being enabled. Global entities are available while the entry is loaded.
* **Runtime changes (FR-109..FR-111, NFR-101).** Each platform stores its
  ``async_add_entities`` in ``runtime.add_entities[<platform>]`` and reacts to
  ``SIGNAL_ROOM_ADDED`` (create, restore, enable) without a reload. Removal is done by the
  room manager through the entity registry (the live entities then remove themselves);
  restore builds the entities again and the registry hands back the previous entity ids
  because the ``unique_id``\\ s are the same.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import TYPE_CHECKING, Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import Entity
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import (
    DOMAIN,
    ERR_INVALID_FORMAT,
    ERR_INVALID_TARGET,
    ERR_PHASE_DISABLED,
    ERR_ROOM_DISABLED,
    ERR_ROOM_NOT_FOUND,
    SIGNAL_GLOBAL_UPDATED,
    SIGNAL_ROOM_ADDED,
    SIGNAL_ROOM_REMOVED,
    signal_room_updated,
)
from .engine.errors import ServiceError
from .models import Room, RoomState
from .runtime import HeatwiseConfigEntry

if TYPE_CHECKING:
    from .engine.coordinator import HeatwiseCoordinator

__all__ = [
    "HeatwiseHubEntity",
    "HeatwiseRoomEntity",
    "RoomEntityTracker",
    "async_setup_room_platform",
    "hub_device_info",
    "raise_for_service_error",
    "room_device_info",
]

type RoomEntityFactory = Callable[
    [HeatwiseCoordinator, Room], Iterable["HeatwiseRoomEntity"]
]

# ``ServiceError`` codes that are the caller's mistake, not a failure (HA shows them as
# validation errors instead of logging a stack trace).
_VALIDATION_CODES = frozenset(
    {
        ERR_INVALID_TARGET,
        ERR_INVALID_FORMAT,
        ERR_PHASE_DISABLED,
        ERR_ROOM_DISABLED,
        ERR_ROOM_NOT_FOUND,
    }
)


def raise_for_service_error(err: ServiceError) -> None:
    """Re-raise a service-layer error as the matching HA exception."""
    if err.code in _VALIDATION_CODES:
        raise ServiceValidationError(err.message) from err
    raise HomeAssistantError(err.message) from err


def room_device_info(hass: HomeAssistant, room: Room) -> DeviceInfo:
    """Return the room's service device (04 Devices: one per room, named like the room).

    ``suggested_area`` takes an area *name*; the room's ``area_id`` is resolved through
    the area registry. It only applies when the device is created (also after a restore);
    later name and area changes are applied by the room manager.
    """
    info = DeviceInfo(
        identifiers={(DOMAIN, room["id"])},
        name=room["name"],
        entry_type=DeviceEntryType.SERVICE,
    )
    area_id = room["area_id"]
    if area_id:
        area = ar.async_get(hass).async_get_area(area_id)
        if area is not None:
            info["suggested_area"] = area.name
    return info


def hub_device_info(instance_id: str) -> DeviceInfo:
    """Return the hub device that holds the global entities (04 Devices)."""
    return DeviceInfo(
        identifiers={(DOMAIN, instance_id)},
        name="Heatwise",
        entry_type=DeviceEntryType.SERVICE,
    )


class RoomEntityTracker:
    """The ``unique_id``\\ s of one platform's live room entities.

    Makes "add the entities of this room" idempotent: ``SIGNAL_ROOM_ADDED`` is also sent
    when a room is *enabled* (its entities exist already), and adding a second entity with
    a ``unique_id`` HA already holds is an error.
    """

    def __init__(self) -> None:
        """Create an empty tracker."""
        self.live: set[str] = set()

    def claim(self, entities: Iterable[HeatwiseRoomEntity]) -> list[HeatwiseRoomEntity]:
        """Return the entities not added yet and remember them as live."""
        fresh: list[HeatwiseRoomEntity] = []
        for entity in entities:
            uid = entity.unique_id
            if uid is None or uid in self.live:
                continue
            self.live.add(uid)
            entity.tracker = self
            fresh.append(entity)
        return fresh

    def forget_room(self, room_id: str) -> None:
        """Drop every tracked ``unique_id`` of a room (soft delete)."""
        prefix = f"{room_id}_"
        self.live = {u for u in self.live if u != room_id and not u.startswith(prefix)}


class HeatwiseRoomEntity(Entity):
    """Base of every per-room entity (see the module docstring)."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    # True: unavailable while no zone of the room is available.
    zones_required: bool = True

    def __init__(
        self, coordinator: HeatwiseCoordinator, room: Room, suffix: str = ""
    ) -> None:
        """Create the entity; ``suffix`` is the ``unique_id`` suffix (04 catalogue)."""
        self.coordinator = coordinator
        self.room_id = room["id"]
        self.tracker: RoomEntityTracker | None = None
        self.room_state: RoomState | None = None
        self._attr_unique_id = f"{room['id']}{suffix}"
        self._attr_device_info = room_device_info(coordinator.hass, room)

    @property
    def available(self) -> bool:
        """Return True while the room can be read (enabled, zones available if needed)."""
        state = self.room_state
        if state is None or not state["enabled"]:
            return False
        return not self.zones_required or state["reason"] != "unavailable"

    async def async_added_to_hass(self) -> None:
        """Read the first state and follow the room's updates."""
        self._refresh()
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, signal_room_updated(self.room_id), self._on_room_updated
            )
        )

    async def async_will_remove_from_hass(self) -> None:
        """Forget the entity so a restored room can add it again."""
        if self.tracker is not None and self.unique_id is not None:
            self.tracker.live.discard(self.unique_id)

    @callback
    def _on_room_updated(self) -> None:
        self._refresh()
        self.async_write_ha_state()

    def _refresh(self) -> None:
        """Re-read the room state and let the subclass derive its attributes."""
        self.room_state = self.coordinator.builder.room_state(self.room_id)
        if self.room_state is not None:
            self._apply(self.room_state)

    def _apply(self, state: RoomState) -> None:
        """Derive the entity's attributes from ``state`` (subclasses)."""
        raise NotImplementedError


class HeatwiseHubEntity(Entity):
    """Base of the global entities on the hub device (04 Global entities)."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(
        self, coordinator: HeatwiseCoordinator, instance_id: str, key: str
    ) -> None:
        """Create the entity; its ``unique_id`` is ``<instance_id>_<key>``."""
        self.coordinator = coordinator
        self._attr_unique_id = f"{instance_id}_{key}"
        self._attr_device_info = hub_device_info(instance_id)

    async def async_added_to_hass(self) -> None:
        """Follow global changes (mode, settings)."""
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, SIGNAL_GLOBAL_UPDATED, self._on_global_updated
            )
        )

    @callback
    def _on_global_updated(self) -> None:
        self.async_write_ha_state()


@callback
def async_setup_room_platform(
    entry: HeatwiseConfigEntry,
    platform: str,
    async_add_entities: AddConfigEntryEntitiesCallback,
    factory: RoomEntityFactory,
) -> RoomEntityTracker:
    """Add the entities of every active room and follow runtime room additions.

    Stores ``async_add_entities`` in ``runtime.add_entities[platform]`` (04 Mechanics) and
    returns the tracker so a platform can add entities later (see ``sensor.py``).
    """
    runtime = entry.runtime_data
    coordinator = runtime.coordinator
    assert coordinator is not None  # set by async_setup_entry before the platforms
    tracker = RoomEntityTracker()
    runtime.add_entities[platform] = async_add_entities

    @callback
    def add_room(room: Room) -> None:
        fresh = tracker.claim(factory(coordinator, room))
        if fresh:
            async_add_entities(fresh)

    @callback
    def room_added(room_id: str) -> None:
        room = runtime.data["rooms"].get(room_id)
        if room is not None and room["deleted_at"] is None:
            add_room(room)

    @callback
    def room_removed(room_id: str) -> None:
        # Entities disabled in the registry were never added to HA and so never report
        # their removal; a restore must be able to create them again.
        tracker.forget_room(room_id)

    for room in coordinator.rooms.active_rooms():
        add_room(room)
    entry.async_on_unload(
        async_dispatcher_connect(coordinator.hass, SIGNAL_ROOM_ADDED, room_added)
    )
    entry.async_on_unload(
        async_dispatcher_connect(coordinator.hass, SIGNAL_ROOM_REMOVED, room_removed)
    )
    entry.async_on_unload(forget_add_entities(runtime, platform))
    return tracker


def forget_add_entities(runtime: Any, platform: str) -> Callable[[], None]:
    """Return an unload callback that drops the stored ``async_add_entities``."""

    def forget() -> None:
        runtime.add_entities.pop(platform, None)

    return forget
