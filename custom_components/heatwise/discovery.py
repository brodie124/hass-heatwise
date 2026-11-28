"""Candidate discovery: eligible climate entities, areas and sensors.

Spec: ``docs/04-ha-integration.md`` § Config flow (``Candidate discovery``, the
``import_areas`` step labels), § WebSocket commands (``heatwise/entities/candidates``)
and § New-device detection; design decision "Area handling" (devices without an area
are offered too, as ``area_id`` null). Requirement refs: NFR-104 (only standard
``climate`` behaviour: a candidate is any ``climate`` registry entry, never a
vendor-specific entity type), FR-113, FR-124.

Reused by the config flow (area import), the ``heatwise/entities/candidates`` command,
the suggestion manager (``suggestions.py``) and room validation. Everything here reads
the HA registries (and states for display names) and never writes anything.

Rules (04 Candidate discovery)
------------------------------
1. A candidate climate entity is an entity-registry entry with ``domain == "climate"``,
   ``disabled_by is None`` and ``platform != "heatwise"`` (the integration's own room
   climate entities are never adopted). Entities that are a zone of an *active* room
   (``rooms[*].deleted_at is None``) are *used*: :func:`zones_in_use` builds the map, the
   ``assigned`` / ``unused`` split follows from it.
2. The area of an entity is ``er.async_get_effective_area_id(hass, entry)``: the
   entity's own area, else its device's effective area (child devices inherit the
   parent's area). Verified present in HA 2026.11 core
   (``homeassistant/helpers/entity_registry.py``).
3. Pre-filled sensors per area use the same rule, skip disabled entries and entries
   owned by ``heatwise``: temperature = ``sensor`` with ``device_class: temperature``
   (first by name; sensors whose *device* is one of the area's thermostat devices are
   the valves' own readings and are skipped), humidity likewise, window contacts =
   ``binary_sensor`` with ``device_class`` in ``window``, ``door``, ``opening``.
4. Room name = area name; room ``area_id`` = the area. Climates without an effective
   area belong to no candidate area (:func:`async_discover` returns them separately).

Public API
----------
``zones_in_use(data)``
    ``{entity_id: room_id}`` for every zone of an active room.
``async_discover(hass, used_zones)`` -> :class:`Discovery`
    ``areas`` (:class:`AreaCandidate`, only areas with at least one unused eligible
    climate, sorted by name) and ``no_area`` (unused eligible climates without area).
``async_entities_candidates(hass, used_zones, area_id=None)``
    The ``heatwise/entities/candidates`` result (04 shape).

``async_*`` functions are synchronous ``@callback``-style helpers that must run in the
event loop (HA naming convention); none of them awaits.
``candidate_for_entry(hass, entry, used_zones)`` -> :class:`ClimateCandidate` | ``None``
    Eligibility + display data of one registry entry (used by the suggestion manager).
``area_prefill(hass, area_id, zone_entity_ids)``
    Pre-filled ``sensors`` for a room in that area.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Final

from homeassistant.core import HomeAssistant
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

from .const import DOMAIN, ZoneProfile
from .models import StoreData

CLIMATE_DOMAIN: Final = "climate"
SENSOR_DOMAIN: Final = "sensor"
BINARY_SENSOR_DOMAIN: Final = "binary_sensor"
DEVICE_CLASS_TEMPERATURE: Final = "temperature"
DEVICE_CLASS_HUMIDITY: Final = "humidity"
WINDOW_DEVICE_CLASSES: Final = frozenset({"window", "door", "opening"})
HOMEKIT_PLATFORM: Final = "homekit_controller"
TADO_MANUFACTURER_MARKER: Final = "tado"
_DASH: Final = chr(0x2013)  # en dash and middle dot of the 04 import_areas labels
_MIDDOT: Final = chr(0x00B7)


@dataclass(frozen=True, slots=True)
class ClimateCandidate:
    """One eligible climate entity (04 ``heatwise/entities/candidates`` ``climates[]``)."""

    entity_id: str
    name: str
    device_name: str
    area_id: str | None
    area_name: str | None
    platform: str
    suggested_profile: str
    assigned_room_id: str | None

    def as_dict(self) -> dict[str, Any]:
        """Return the 04 JSON shape."""
        return {
            "entity_id": self.entity_id,
            "name": self.name,
            "device_name": self.device_name,
            "area_id": self.area_id,
            "area_name": self.area_name,
            "platform": self.platform,
            "suggested_profile": self.suggested_profile,
            "assigned_room_id": self.assigned_room_id,
        }


@dataclass(frozen=True, slots=True)
class SensorCandidate:
    """A temperature/humidity sensor or window contact (``entities/candidates``)."""

    entity_id: str
    name: str
    device_name: str | None
    area_id: str | None
    area_name: str | None

    def as_dict(self) -> dict[str, Any]:
        """Return the JSON shape (04 leaves the item shape open: same fields as climates)."""
        return {
            "entity_id": self.entity_id,
            "name": self.name,
            "device_name": self.device_name,
            "area_id": self.area_id,
            "area_name": self.area_name,
        }


@dataclass(frozen=True, slots=True)
class AreaCandidate:
    """A suggested room: one HA area with its unused thermostats (config-flow import).

    ``sensors`` is the pre-fill (:func:`area_prefill`); ``label`` is the English
    ``import_areas`` option text: area name, device names, sensor counts.
    """

    area_id: str
    name: str
    climates: tuple[ClimateCandidate, ...]
    sensors: Mapping[str, Any]

    @property
    def device_names(self) -> list[str]:
        """Return the thermostats' device display names, in order."""
        return [c.device_name for c in self.climates]

    @property
    def label(self) -> str:
        """Return e.g. ``Living room - TRV left, TRV right . 1 temperature sensor``."""
        counts: list[str] = []
        if self.sensors["temperature"]:
            counts.append("1 temperature sensor")
        if self.sensors["humidity"]:
            counts.append("1 humidity sensor")
        windows = len(self.sensors["window_contacts"])
        if windows:
            counts.append(f"{windows} window contact{'s' if windows != 1 else ''}")
        devices = ", ".join(self.device_names)
        text = f"{self.name} {_DASH} {devices}"
        if counts:
            text += f" {_MIDDOT} {', '.join(counts)}"
        return text


@dataclass(slots=True)
class Discovery:
    """Result of :func:`async_discover`."""

    areas: list[AreaCandidate] = field(default_factory=list)
    no_area: list[ClimateCandidate] = field(default_factory=list)


# --- Building blocks -----------------------------------------------------------------


def zones_in_use(data: StoreData) -> dict[str, str]:
    """Return ``{zone entity_id: room_id}`` for all zones of active rooms (04 rooms map)."""
    used: dict[str, str] = {}
    for room_id, room in data["rooms"].items():
        if room.get("deleted_at") is not None:
            continue
        for zone in room["zones"]:
            used.setdefault(zone["entity_id"], room_id)
    return used


def is_candidate_entry(entry: er.RegistryEntry) -> bool:
    """Return whether a registry entry is an eligible climate entity (rule 1, NFR-104).

    Standard ``climate`` domain only; not disabled; not owned by Heatwise. Whether it is
    already a zone is a separate question (:func:`zones_in_use`).
    """
    return (
        entry.domain == CLIMATE_DOMAIN
        and entry.disabled_by is None
        and entry.platform != DOMAIN
    )


def entity_name(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return the entity's display name (state's friendly name, else registry names)."""
    state = hass.states.get(entry.entity_id)
    if state is not None and (friendly := state.attributes.get("friendly_name")):
        return str(friendly)
    return entry.name or entry.original_name or entry.entity_id


def _device_for(
    hass: HomeAssistant, entry: er.RegistryEntry
) -> dr.AnyDeviceEntry | None:
    """Return the entity's device, which may be a child device (HA 2026.11)."""
    if entry.device_id is None:
        return None
    return dr.async_get(hass).async_get(entry.device_id)


def _main_device_for(
    hass: HomeAssistant, entry: er.RegistryEntry
) -> dr.DeviceEntry | None:
    """Return the entity's device, or the parent of its child device.

    ``ChildDeviceEntry`` has no ``manufacturer`` (HA 2026.11 reports a deprecation when a
    custom integration reads it), so hardware facts come from the parent device.
    """
    device = _device_for(hass, entry)
    if isinstance(device, dr.ChildDeviceEntry):
        return dr.async_get(hass).async_get(
            device.parent_device_id, include_child_devices=False
        )
    return device


def device_name_for(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return the device display name (user name, else name); entity name without device."""
    device = _device_for(hass, entry)
    if device is not None and (name := device.name_by_user or device.name):
        return name
    return entity_name(hass, entry)


def suggested_profile(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return the default zone profile (04 rooms map ``zones[].profile``).

    ``tado_homekit`` when the platform is ``homekit_controller`` and the device
    manufacturer contains "tado" (case-insensitive), else ``generic``.
    """
    if entry.platform == HOMEKIT_PLATFORM:
        device = _main_device_for(hass, entry)
        if (
            device is not None
            and device.manufacturer
            and TADO_MANUFACTURER_MARKER in device.manufacturer.lower()
        ):
            return ZoneProfile.TADO_HOMEKIT.value
    return ZoneProfile.GENERIC.value


def effective_area_id(hass: HomeAssistant, entry: er.RegistryEntry) -> str | None:
    """Return the entity's own area, else its device's effective area (rule 2)."""
    return er.async_get_effective_area_id(hass, entry)


def area_name(hass: HomeAssistant, area_id: str | None) -> str | None:
    """Return the area's name, or ``None`` for no area / an unknown area."""
    if area_id is None:
        return None
    area = ar.async_get(hass).async_get_area(area_id)
    return area.name if area is not None else None


def candidate_for_entry(
    hass: HomeAssistant,
    entry: er.RegistryEntry,
    used_zones: Mapping[str, str],
) -> ClimateCandidate | None:
    """Return the :class:`ClimateCandidate` of ``entry``, or ``None`` if not eligible.

    Entities that are zones of an active room *are* returned, with ``assigned_room_id``
    set; callers that need only unused entities filter on it.
    """
    if not is_candidate_entry(entry):
        return None
    area_id = effective_area_id(hass, entry)
    return ClimateCandidate(
        entity_id=entry.entity_id,
        name=entity_name(hass, entry),
        device_name=device_name_for(hass, entry),
        area_id=area_id,
        area_name=area_name(hass, area_id),
        platform=entry.platform,
        suggested_profile=suggested_profile(hass, entry),
        assigned_room_id=used_zones.get(entry.entity_id),
    )


def _sort_key(name: str, entity_id: str) -> tuple[str, str]:
    return (name.casefold(), entity_id)


def _all_climates(
    hass: HomeAssistant, used_zones: Mapping[str, str]
) -> list[ClimateCandidate]:
    registry = er.async_get(hass)
    found = [
        c
        for entry in registry.entities.values()
        if (c := candidate_for_entry(hass, entry, used_zones)) is not None
    ]
    found.sort(key=lambda c: _sort_key(c.name, c.entity_id))
    return found


def _sensor_entries(
    hass: HomeAssistant, domain: str, device_classes: Iterable[str]
) -> list[er.RegistryEntry]:
    """Return enabled, non-Heatwise registry entries of ``domain`` and device classes."""
    wanted = set(device_classes)
    return [
        entry
        for entry in er.async_get(hass).entities.values()
        if entry.domain == domain
        and entry.disabled_by is None
        and entry.platform != DOMAIN
        and (entry.device_class or entry.original_device_class) in wanted
    ]


def _sensor_candidate(hass: HomeAssistant, entry: er.RegistryEntry) -> SensorCandidate:
    device = _device_for(hass, entry)
    area_id = effective_area_id(hass, entry)
    return SensorCandidate(
        entity_id=entry.entity_id,
        name=entity_name(hass, entry),
        device_name=(device.name_by_user or device.name) if device else None,
        area_id=area_id,
        area_name=area_name(hass, area_id),
    )


def _sensors(
    hass: HomeAssistant, domain: str, device_classes: Iterable[str]
) -> list[SensorCandidate]:
    found = [
        _sensor_candidate(hass, entry)
        for entry in _sensor_entries(hass, domain, device_classes)
    ]
    found.sort(key=lambda s: _sort_key(s.name, s.entity_id))
    return found


def area_prefill(
    hass: HomeAssistant,
    area_id: str,
    zone_entity_ids: Iterable[str],
) -> dict[str, Any]:
    """Return the pre-filled ``sensors`` of a room in ``area_id`` (rule 3).

    ``{"temperature": id | None, "humidity": id | None, "window_contacts": [ids]}``.
    Sensors whose device is a device of one of ``zone_entity_ids`` are the valves'
    own readings and are skipped (08 Entities per Tado device).
    """
    registry = er.async_get(hass)
    zone_devices = {
        entry.device_id
        for entity_id in zone_entity_ids
        if (entry := registry.async_get(entity_id)) is not None
        and entry.device_id is not None
    }

    def in_area(domain: str, classes: Iterable[str], *, skip_zone_devices: bool):
        return sorted(
            (
                _sensor_candidate(hass, entry)
                for entry in _sensor_entries(hass, domain, classes)
                if effective_area_id(hass, entry) == area_id
                and not (skip_zone_devices and entry.device_id in zone_devices)
            ),
            key=lambda s: _sort_key(s.name, s.entity_id),
        )

    temps = in_area(SENSOR_DOMAIN, (DEVICE_CLASS_TEMPERATURE,), skip_zone_devices=True)
    hums = in_area(SENSOR_DOMAIN, (DEVICE_CLASS_HUMIDITY,), skip_zone_devices=True)
    windows = in_area(
        BINARY_SENSOR_DOMAIN, WINDOW_DEVICE_CLASSES, skip_zone_devices=False
    )
    return {
        "temperature": temps[0].entity_id if temps else None,
        "humidity": hums[0].entity_id if hums else None,
        "window_contacts": [w.entity_id for w in windows],
    }


# --- Discovery --------------------------------------------------------------------------


def async_discover(hass: HomeAssistant, used_zones: Mapping[str, str]) -> Discovery:
    """Group the unused eligible climates by effective area (config flow, rule 4).

    ``areas`` holds one :class:`AreaCandidate` per area that has at least one unused
    eligible climate entity (sorted by area name); an area that no longer exists in the
    area registry is skipped. ``no_area`` holds unused eligible climates with no
    effective area: the config flow does not offer them (they are not ignored either);
    new-device detection offers each as a ``new_room`` suggestion (FR-124).
    """
    by_area: dict[str, list[ClimateCandidate]] = {}
    no_area: list[ClimateCandidate] = []
    for candidate in _all_climates(hass, used_zones):
        if candidate.assigned_room_id is not None:
            continue
        if candidate.area_id is None:
            no_area.append(candidate)
        elif candidate.area_name is not None:
            by_area.setdefault(candidate.area_id, []).append(candidate)
    areas = [
        AreaCandidate(
            area_id=area_id,
            name=climates[0].area_name or area_id,
            climates=tuple(climates),
            sensors=area_prefill(hass, area_id, (c.entity_id for c in climates)),
        )
        for area_id, climates in by_area.items()
    ]
    areas.sort(key=lambda a: _sort_key(a.name, a.area_id))
    return Discovery(areas=areas, no_area=no_area)


def async_entities_candidates(
    hass: HomeAssistant,
    used_zones: Mapping[str, str],
    area_id: str | None = None,
) -> dict[str, Any]:
    """Return the ``heatwise/entities/candidates`` result (04 WebSocket commands).

    ``{climates, temperature_sensors, humidity_sensors, window_contacts, areas}`` with the
    climate fields ``entity_id, name, device_name, area_id, area_name, platform,
    suggested_profile, assigned_room_id`` (``area_id``/``area_name`` null for an entity
    with no effective area; ``assigned_room_id`` null when it is not a zone of an active
    room). With ``area_id`` the entity lists are restricted to that area; ``areas`` is
    always every area of the registry (sorted by name). Sensor items carry
    ``entity_id, name, device_name, area_id, area_name`` (04 leaves their shape open).
    """

    def restrict[T: (ClimateCandidate, SensorCandidate)](items: list[T]) -> list[T]:
        if area_id is None:
            return items
        return [i for i in items if i.area_id == area_id]

    areas = sorted(
        ar.async_get(hass).async_list_areas(),
        key=lambda a: _sort_key(a.name, a.id),
    )
    return {
        "climates": [c.as_dict() for c in restrict(_all_climates(hass, used_zones))],
        "temperature_sensors": [
            s.as_dict()
            for s in restrict(
                _sensors(hass, SENSOR_DOMAIN, (DEVICE_CLASS_TEMPERATURE,))
            )
        ],
        "humidity_sensors": [
            s.as_dict()
            for s in restrict(_sensors(hass, SENSOR_DOMAIN, (DEVICE_CLASS_HUMIDITY,)))
        ],
        "window_contacts": [
            s.as_dict()
            for s in restrict(
                _sensors(hass, BINARY_SENSOR_DOMAIN, WINDOW_DEVICE_CLASSES)
            )
        ],
        "areas": [{"area_id": a.id, "name": a.name} for a in areas],
    }
