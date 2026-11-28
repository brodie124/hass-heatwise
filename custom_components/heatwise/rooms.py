"""Room operations (04 § Runtime room changes, Operations; ADR-005).

:class:`RoomManager` changes rooms and their schedules in the Store, keeps the engine in
step through the :class:`RoomHost` (the coordinator implements ``RoomLifecycle`` and
more), cleans the entity/device registries and sends the dispatcher signals the entity
platforms listen to:

====================  ==================================================  ================
Operation             Store                                               Signal
====================  ==================================================  ================
create                insert room + schedule, ``config_revision`` +1,     ``SIGNAL_ROOM_ADDED``
                      delayed save
update                fields, ``revision`` +1, delayed save               ``signal_room_updated(id)``
soft delete           ``deleted_at`` on room + schedules, drop override   ``SIGNAL_ROOM_REMOVED``
                      and ``zone_state``, **immediate** save; registry
                      entities and device removed
restore               clear ``deleted_at``, drop zones used elsewhere,    ``SIGNAL_ROOM_ADDED``
                      immediate save
purge                 delete room, schedules (+ ``heating_model``),       none
                      immediate save
reorder               ``sort_order`` (+ ``revision`` of changed rooms)    ``signal_room_updated``
====================  ==================================================  ================

Signal arguments: ``SIGNAL_ROOM_ADDED`` / ``SIGNAL_ROOM_REMOVED`` carry ``(room_id,)``;
``signal_room_updated(room_id)`` carries no arguments (entities re-read the room state);
the coordinator sends it for every room change (update, reorder, disable/enable, schedule
edit, override, zone and sensor state), so entities have one signal to follow.

Split room has no command of its own (04): the UI runs ``update`` then ``create``; the
zone check in :meth:`RoomManager.async_create_room` therefore sees zones released by the
first step as free.

Requirements: FR-101 (room commands), FR-103 (UUID identity, name rules), FR-104 (zone
limits, ``zone_in_use``), FR-107 (profile detection), FR-109/NFR-101 (runtime changes),
FR-110 (soft delete writes nothing), FR-111 (restore), FR-112 (purge, retention),
FR-125 (split via update + create), FR-234 (``room_created`` reconciliation), NFR-102
(unique ids from UUIDs; registry restore keeps ids).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import copy
from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any, Protocol
import uuid

from homeassistant.core import Context, HomeAssistant
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .const import (
    DOMAIN,
    ERR_ENTITY_NOT_ELIGIBLE,
    ERR_NAME_CONFLICT,
    ERR_ZONE_IN_USE,
    ROOM_MAX_ZONES,
    SIGNAL_ROOM_ADDED,
    SIGNAL_ROOM_REMOVED,
    ConfigChangeKind,
    ScheduleKind,
    ZoneProfile,
    ZoneWriteMode,
)
from .engine.errors import (
    EntityNotEligibleError,
    InvalidFormatError,
    InvalidScheduleError,
    NameConflictError,
    RevisionConflictError,
    RoomNotFoundServiceError,
    ZoneInUseError,
)
from .engine.types import Clock
from .engine.units import Units
from .models import Room, Schedule, StoreData, Zone
from .store import from_utc_iso, to_utc_iso
from .validation import expand_week, validate_room, validate_schedule

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry

    from .engine.events import SubscriptionHub
    from .runtime import HeatwiseRuntime

_LOGGER = logging.getLogger(__name__)

__all__ = ["RoomHost", "RoomManager", "RoomManagerListener"]

# Fields ``heatwise/rooms/update`` may change (04 Catalogue: "any updatable field").
# ``id``, ``sort_order`` (reorder), ``schedule_id``, ``fallback_schedule_id``,
# ``revision`` and the timestamps are managed by the integration.
UPDATABLE_FIELDS: frozenset[str] = frozenset(
    {
        "name",
        "enabled",
        "area_id",
        "zones",
        "zone_write_mode",
        "primary_zone",
        "sensors",
        "override_policy",
        "away_temp",
        "presence_enabled",
        "window_enabled",
        "preheat_enabled",
        "preheat_level",
    }
)
# Parameters of ``heatwise/rooms/create`` (04 Catalogue).
CREATE_FIELDS: frozenset[str] = frozenset(
    {
        "name",
        "zones",
        "sensors",
        "area_id",
        "override_policy",
        "away_temp",
        "presence_enabled",
        "window_enabled",
        "preheat_enabled",
        "schedule",
        "from_suggestion_id",
    }
)

type RoomManagerListener = Callable[[str, Room, dict[str, Any]], None]


class RoomHost(Protocol):
    """What the room manager needs from the coordinator."""

    hub: SubscriptionHub

    def add_room(self, room_id: str) -> None:
        """Add (create/restore/enable) a runtime room and reconcile it."""

    def update_room(self, room_id: str, *, added_zones: Iterable[str] = ()) -> None:
        """Apply a changed room; ``added_zones`` go through reconciliation."""

    def remove_room(self, room_id: str) -> None:
        """Remove (delete/purge/disable) a runtime room; writes nothing."""

    def config_changed(self, what: ConfigChangeKind, ids: list[str]) -> None:
        """Bump ``meta.config_revision`` and push a ``config`` event."""

    def zones_added(self, profiles: Iterable[ZoneProfile]) -> None:
        """Called with the profiles of newly added zones (``tado_settings_check``)."""


class RoomManager:
    """Create, update, soft-delete, restore, purge and reorder rooms."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        runtime: HeatwiseRuntime,
        clock: Clock,
        host: RoomHost,
    ) -> None:
        """Keep the collaborators."""
        self._hass = hass
        self._entry = entry
        self._runtime = runtime
        self._clock = clock
        self._host = host
        self._listeners: list[RoomManagerListener] = []

    # --- helpers -----------------------------------------------------------------------

    @property
    def _data(self) -> StoreData:
        return self._runtime.data

    @property
    def units(self) -> Units:
        """Return the display-unit converter."""
        return Units(self._hass.config.units.temperature_unit)

    def add_listener(self, listener: RoomManagerListener) -> Callable[[], None]:
        """Register ``listener(event, room, extra)``; events: ``created``, ``updated``,
        ``deleted``, ``restored``, ``purged``. ``extra`` carries ``from_suggestion_id``
        for ``created``. Used by the suggestions manager to withdraw a suggestion.
        """
        self._listeners.append(listener)

        def _remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return _remove

    def _emit(self, event: str, room: Room, **extra: Any) -> None:
        for listener in list(self._listeners):
            try:
                listener(event, room, extra)
            except Exception:
                _LOGGER.exception("Room listener failed for %s", event)

    def room_out(self, room: Room) -> Room:
        """Return a copy of ``room`` for a client (temperatures in the display unit)."""
        out = copy.deepcopy(room)
        if out["away_temp"] is not None:
            out["away_temp"] = self.units.to_display(out["away_temp"])
        return out

    def active_rooms(self) -> list[Room]:
        """Return active rooms ordered by ``sort_order`` (then name)."""
        rooms = [r for r in self._data["rooms"].values() if r["deleted_at"] is None]
        return sorted(rooms, key=lambda r: (r["sort_order"], r["name"].casefold()))

    def get_active(self, room_id: str) -> Room:
        """Return the active room or raise ``room_not_found``."""
        room = self._data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            raise RoomNotFoundServiceError(f"room {room_id} not found")
        return room

    def _get_archived(self, room_id: str) -> Room:
        room = self._data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is None:
            raise RoomNotFoundServiceError(f"archived room {room_id} not found")
        return room

    def _check_revision(self, room: Room, expected: int | None) -> None:
        if expected is not None and expected != room["revision"]:
            raise RevisionConflictError(self.room_out(room))

    def _own_entity_ids(self) -> set[str]:
        registry = er.async_get(self._hass)
        return {
            e.entity_id
            for e in er.async_entries_for_config_entry(registry, self._entry.entry_id)
        }

    def _temp_range(self) -> tuple[float, float]:
        general = self._data["settings"]["general"]
        return float(general["temp_min"]), float(general["temp_max"])

    def _now_iso(self) -> str:
        return to_utc_iso(self._clock.now())

    def detect_profile(self, entity_id: str) -> ZoneProfile:
        """Return the default zone profile (04 rooms map, ``zones[].profile``).

        ``tado_homekit`` when the entity's platform is ``homekit_controller`` and its
        device manufacturer contains "tado" (case-insensitive), else ``generic``.
        """
        entry = er.async_get(self._hass).async_get(entity_id)
        if entry is not None and entry.platform == "homekit_controller":
            device = (
                dr.async_get(self._hass).async_get(entry.device_id)
                if entry.device_id
                else None
            )
            if device is not None and "tado" in (device.manufacturer or "").casefold():
                return ZoneProfile.TADO_HOMEKIT
        return ZoneProfile.GENERIC

    def _check_eligible(self, entity_id: str) -> None:
        """Raise ``entity_not_eligible`` for a missing/wrong-domain/disabled/own entity."""
        entry = er.async_get(self._hass).async_get(entity_id)
        if (
            entry is None
            or entry.domain != "climate"
            or entry.disabled_by is not None
            or entry.platform == DOMAIN
        ):
            raise EntityNotEligibleError(
                f"{entity_id} is not an eligible climate entity"
            )

    def _parse_zones(
        self, zones: Any, existing: Iterable[Zone] = ()
    ) -> tuple[list[Zone], list[str]]:
        """Return ``(zones, new_entity_ids)`` from a client ``zones`` list.

        Items are entity ids or ``{entity_id, profile?}``. A zone already in
        ``existing`` keeps its profile unless one is given; a new one gets the detected
        profile. New ids are checked for eligibility.
        """
        if not isinstance(zones, list):
            raise InvalidFormatError("zones must be a list")
        known = {z["entity_id"]: z["profile"] for z in existing}
        out: list[Zone] = []
        new: list[str] = []
        for item in zones:
            if isinstance(item, str):
                entity_id, profile = item, None
            elif isinstance(item, Mapping) and isinstance(item.get("entity_id"), str):
                entity_id, profile = item["entity_id"], item.get("profile")
            else:
                raise InvalidFormatError(
                    "a zone is an entity id or {entity_id, profile}"
                )
            if entity_id not in known:
                self._check_eligible(entity_id)
                new.append(entity_id)
            if profile is None:
                profile = known.get(entity_id) or self.detect_profile(entity_id).value
            out.append({"entity_id": entity_id, "profile": profile})  # type: ignore[typeddict-item]
        return out, new

    def _raise_for_violations(self, violations: list[Any]) -> None:
        if not violations:
            return
        summary = ", ".join(f"{v['field']}:{v['rule']}" for v in violations)
        codes = {v["code"] for v in violations}
        if ERR_ENTITY_NOT_ELIGIBLE in codes:
            raise EntityNotEligibleError(summary)
        if ERR_ZONE_IN_USE in codes:
            raise ZoneInUseError(summary)
        if ERR_NAME_CONFLICT in codes:
            raise NameConflictError(summary)
        raise InvalidFormatError(summary)

    def _check_area(self, area_id: Any) -> None:
        if area_id is None:
            return
        if not isinstance(area_id, str) or (
            ar.async_get(self._hass).async_get_area(area_id) is None
        ):
            raise InvalidFormatError(f"unknown area {area_id!r}")

    def _expand_schedule(self, schedule: Any) -> dict[str, Any]:
        """Convert a client week (or the default) to an expanded, validated Store week."""
        t_min, t_max = self._temp_range()
        if schedule is None:
            days = self._data["settings"]["general"]["default_schedule"]
        else:
            days = self.units.days_from_display(schedule)
        violations = validate_schedule(
            days,
            temp_min=t_min,
            temp_max=t_max,
            kind=ScheduleKind.ROOM,
            allow_copy=True,
        )
        if violations:
            raise InvalidScheduleError(list(violations))
        expanded, _ = expand_week(days)
        return expanded

    # --- create ------------------------------------------------------------------------

    async def async_create_room(
        self, params: Mapping[str, Any], context: Context | None = None
    ) -> Room:
        """Create a room with its schedule (``heatwise/rooms/create``).

        ``params`` are the 04 parameters. Errors: ``zone_in_use``,
        ``entity_not_eligible``, ``name_conflict``, ``invalid_schedule``,
        ``invalid_format``. Reconciliation ``room_created`` starts through the host.
        The suggestions manager calls this too (``from_suggestion_id`` is passed to the
        ``created`` listeners so it can withdraw the suggestion).
        """
        unknown = set(params) - CREATE_FIELDS
        if unknown:
            raise InvalidFormatError(f"unknown parameter(s): {sorted(unknown)}")
        name = params.get("name")
        if not isinstance(name, str):
            raise InvalidFormatError("name is required")
        zones, _ = self._parse_zones(params.get("zones"))
        sensors_in = params.get("sensors") or {}
        if not isinstance(sensors_in, Mapping):
            raise InvalidFormatError("sensors must be an object")
        sensors = {
            "temperature": sensors_in.get("temperature"),
            "humidity": sensors_in.get("humidity"),
            "window_contacts": list(sensors_in.get("window_contacts") or []),
        }
        self._check_area(params.get("area_id"))
        days = self._expand_schedule(params.get("schedule"))
        # Null = inherit the household default at runtime (follows later changes).
        policy = params.get("override_policy") or None
        away = params.get("away_temp")
        if away is not None:
            away = self.units.target_from_display(away)
        now = self._now_iso()
        room_id, schedule_id = str(uuid.uuid4()), str(uuid.uuid4())
        sort_order = max((r["sort_order"] for r in self.active_rooms()), default=-1) + 1
        room: Room = {
            "id": room_id,
            "name": name.strip(),
            "enabled": True,
            "sort_order": sort_order,
            "area_id": params.get("area_id"),
            "zones": zones,
            "zone_write_mode": ZoneWriteMode.ALL.value,  # type: ignore[typeddict-item]
            "primary_zone": None,
            "sensors": sensors,  # type: ignore[typeddict-item]
            "schedule_id": schedule_id,
            "fallback_schedule_id": None,
            "override_policy": (
                None
                if policy is None
                else {
                    "type": policy.get("type"),
                    "duration_min": policy.get("duration_min"),
                }
            ),
            "away_temp": away,
            "presence_enabled": params.get("presence_enabled", True),
            "window_enabled": params.get(
                "window_enabled", bool(sensors["window_contacts"])
            ),
            "preheat_enabled": params.get("preheat_enabled", False),
            "preheat_level": "comfort",
            "revision": 1,
            "created_at": now,
            "updated_at": now,
            "deleted_at": None,
        }
        t_min, t_max = self._temp_range()
        self._raise_for_violations(
            validate_room(
                room,
                other_rooms=self.active_rooms(),
                owned_entity_ids=self._own_entity_ids(),
                temp_min=t_min,
                temp_max=t_max,
            )
        )
        schedule: Schedule = {
            "id": schedule_id,
            "room_id": room_id,
            "kind": ScheduleKind.ROOM.value,  # type: ignore[typeddict-item]
            "days": days,
            "revision": 1,
            "updated_at": now,
            "updated_by_user_id": context.user_id if context else None,
            "deleted_at": None,
        }
        self._data["rooms"][room_id] = room
        self._data["schedules"][schedule_id] = schedule
        self._host.config_changed(ConfigChangeKind.ROOMS, [room_id])
        self._runtime.async_schedule_save()
        self._host.add_room(room_id)
        self._host.zones_added(ZoneProfile(z["profile"]) for z in room["zones"])
        async_dispatcher_send(self._hass, SIGNAL_ROOM_ADDED, room_id)
        self._emit("created", room, from_suggestion_id=params.get("from_suggestion_id"))
        return self.room_out(room)

    # --- update ------------------------------------------------------------------------

    async def async_update_room(
        self,
        room_id: str,
        changes: Mapping[str, Any],
        *,
        expected_revision: int | None = None,
        context: Context | None = None,
    ) -> Room:
        """Update fields of an active room (``heatwise/rooms/update``, partial).

        Errors as for create plus ``revision_conflict`` (``data.current``). Zones that
        left the room are left as they are (no write); added zones are reconciled
        (``room_created``) before any write.
        """
        room = self.get_active(room_id)
        self._check_revision(room, expected_revision)
        unknown = set(changes) - UPDATABLE_FIELDS
        if unknown:
            raise InvalidFormatError(f"cannot update field(s): {sorted(unknown)}")
        draft: dict[str, Any] = copy.deepcopy(dict(room))
        for field, value in changes.items():
            if field == "zones":
                draft["zones"], _new_zone_ids = self._parse_zones(value, room["zones"])
            elif field == "name":
                if not isinstance(value, str):
                    raise InvalidFormatError("name must be a string")
                draft["name"] = value.strip()
            elif field == "sensors":
                if not isinstance(value, Mapping):
                    raise InvalidFormatError("sensors must be an object")
                draft["sensors"] = {**draft["sensors"], **copy.deepcopy(dict(value))}
            elif field == "away_temp":
                draft["away_temp"] = self.units.target_from_display(value)
            elif field == "area_id":
                self._check_area(value)
                draft["area_id"] = value
            else:
                draft[field] = copy.deepcopy(value)
        if draft["zone_write_mode"] == ZoneWriteMode.ALL.value and (
            "zone_write_mode" in changes and "primary_zone" not in changes
        ):
            draft["primary_zone"] = None
        t_min, t_max = self._temp_range()
        self._raise_for_violations(
            validate_room(
                draft,
                other_rooms=self.active_rooms(),
                owned_entity_ids=self._own_entity_ids(),
                temp_min=t_min,
                temp_max=t_max,
            )
        )
        if draft == dict(room):
            return self.room_out(room)  # nothing changed: no revision bump
        draft["revision"] = room["revision"] + 1
        draft["updated_at"] = self._now_iso()
        old_zone_ids = {z["entity_id"] for z in room["zones"]}
        # Zones in the room now that were not before (also zones moved from a split).
        added = [
            z["entity_id"] for z in draft["zones"] if z["entity_id"] not in old_zone_ids
        ]
        was_enabled = room["enabled"]
        old_name, old_area = room["name"], room["area_id"]
        self._data["rooms"][room_id] = draft  # type: ignore[assignment]
        self._drop_orphan_zone_state(
            old_zone_ids - {z["entity_id"] for z in draft["zones"]}
        )
        self._host.config_changed(ConfigChangeKind.ROOMS, [room_id])
        self._runtime.async_schedule_save()
        if was_enabled and not draft["enabled"]:
            self._host.remove_room(room_id)
        elif not was_enabled and draft["enabled"]:
            self._host.add_room(room_id)
        else:
            self._host.update_room(room_id, added_zones=added)
        new_profiles = [
            ZoneProfile(z["profile"]) for z in draft["zones"] if z["entity_id"] in added
        ]
        if new_profiles:
            self._host.zones_added(new_profiles)
        if draft["name"] != old_name or draft["area_id"] != old_area:
            self._update_device(room_id, draft["name"], draft["area_id"], old_area)
        self._emit("updated", draft)  # type: ignore[arg-type]
        return self.room_out(draft)  # type: ignore[arg-type]

    def _drop_orphan_zone_state(self, entity_ids: Iterable[str]) -> None:
        """Delete ``zone_state`` of zones that are no longer in any active room."""
        in_use = {z["entity_id"] for r in self.active_rooms() for z in r["zones"]}
        for entity_id in entity_ids:
            if entity_id not in in_use:
                self._data["zone_state"].pop(entity_id, None)

    def _update_device(
        self, room_id: str, name: str, area_id: str | None, old_area: str | None
    ) -> None:
        """Follow a rename/area change on the room's service device (04 Update room)."""
        device_registry = dr.async_get(self._hass)
        device = device_registry.async_get_device_by_identifier(
            (DOMAIN, room_id), self._entry.entry_id
        )
        if device is None:
            return
        kwargs: dict[str, Any] = {"name": name}
        if area_id != old_area:
            kwargs["area_id"] = area_id
        device_registry.async_update_device(device.id, **kwargs)

    # --- delete / restore / purge ------------------------------------------------------

    def _room_schedules(self, room_id: str) -> list[Schedule]:
        return [s for s in self._data["schedules"].values() if s["room_id"] == room_id]

    def _remove_registry_entries(self, room_id: str) -> None:
        """Remove the room's entities, then its device (04 Soft delete)."""
        entity_registry = er.async_get(self._hass)
        for entry in er.async_entries_for_config_entry(
            entity_registry, self._entry.entry_id
        ):
            unique_id = entry.unique_id
            if unique_id == room_id or unique_id.startswith(f"{room_id}_"):
                entity_registry.async_remove(entry.entity_id)
        device_registry = dr.async_get(self._hass)
        device = device_registry.async_get_device_by_identifier(
            (DOMAIN, room_id), self._entry.entry_id
        )
        if device is not None:
            device_registry.async_remove_device(device.id)

    async def async_delete_room(
        self, room_id: str, context: Context | None = None
    ) -> Room:
        """Soft-delete (archive) a room (``heatwise/rooms/delete``). Writes nothing.

        Sets ``deleted_at`` on the room and its schedules, drops its override and
        ``zone_state``, stops its timers, removes its entities and device, saves
        immediately and sends ``SIGNAL_ROOM_REMOVED``.
        """
        room = self.get_active(room_id)
        now = self._now_iso()
        zone_ids = {z["entity_id"] for z in room["zones"]}
        room["deleted_at"] = now
        room["updated_at"] = now
        room["revision"] += 1
        for schedule in self._room_schedules(room_id):
            schedule["deleted_at"] = now
        self._host.remove_room(room_id)  # override dropped, timers/queue cancelled
        self._drop_orphan_zone_state(zone_ids)
        self._host.config_changed(ConfigChangeKind.ROOMS, [room_id])
        await self._runtime.async_save_now()
        self._remove_registry_entries(room_id)
        async_dispatcher_send(self._hass, SIGNAL_ROOM_REMOVED, room_id)
        self._emit("deleted", room)
        return self.room_out(room)

    async def async_restore_room(
        self,
        room_id: str,
        zones: Any = None,
        context: Context | None = None,
    ) -> tuple[Room, list[str]]:
        """Restore an archived room (``heatwise/rooms/restore``).

        Zones now used by another active room are dropped and reported; ``zones`` may
        replace the original zone list. A room left without zones is restored disabled.
        Errors: ``room_not_found``, ``name_conflict``, ``entity_not_eligible``.
        Returns ``(room, dropped_zones)``.
        """
        room = self._get_archived(room_id)
        folded = room["name"].strip().casefold()
        if any(r["name"].strip().casefold() == folded for r in self.active_rooms()):
            raise NameConflictError(f"room name {room['name']!r} is in use")
        if zones is not None:
            wanted, _ = self._parse_zones(zones, room["zones"])
        else:
            wanted = copy.deepcopy(room["zones"])
        taken = {
            z["entity_id"]
            for r in self.active_rooms()
            if r["id"] != room_id
            for z in r["zones"]
        }
        kept = [z for z in wanted if z["entity_id"] not in taken][:ROOM_MAX_ZONES]
        dropped = [z["entity_id"] for z in wanted if z["entity_id"] in taken]
        now = self._now_iso()
        room["zones"] = kept
        if not kept:
            room["enabled"] = False
        primary = room["primary_zone"]
        if room["zone_write_mode"] == ZoneWriteMode.PRIMARY.value and primary not in {
            z["entity_id"] for z in kept
        }:
            room["zone_write_mode"] = ZoneWriteMode.ALL.value  # type: ignore[typeddict-item]
            room["primary_zone"] = None
        room["deleted_at"] = None
        room["updated_at"] = now
        room["revision"] += 1
        room["sort_order"] = (
            max(
                (r["sort_order"] for r in self.active_rooms() if r["id"] != room_id),
                default=-1,
            )
            + 1
        )
        for schedule in self._room_schedules(room_id):
            schedule["deleted_at"] = None
        self._host.config_changed(ConfigChangeKind.ROOMS, [room_id])
        await self._runtime.async_save_now()
        if room["enabled"]:
            self._host.add_room(room_id)
            self._host.zones_added(ZoneProfile(z["profile"]) for z in kept)
        async_dispatcher_send(self._hass, SIGNAL_ROOM_ADDED, room_id)
        self._emit("restored", room)
        return self.room_out(room), dropped

    async def async_purge_room(self, room_id: str) -> None:
        """Permanently delete an archived room (``heatwise/rooms/purge``)."""
        room = self._get_archived(room_id)
        self._data["rooms"].pop(room_id, None)
        for schedule_id in [s["id"] for s in self._room_schedules(room_id)]:
            self._data["schedules"].pop(schedule_id, None)
        # ``heating_model`` is P3 and absent from the MVP Store; purge it if present.
        model = self._data.get("heating_model")  # type: ignore[attr-defined]
        if isinstance(model, dict):
            model.pop(room_id, None)
        self._host.config_changed(ConfigChangeKind.ROOMS, [room_id])
        await self._runtime.async_save_now()
        self._remove_registry_entries(room_id)  # nothing left normally; idempotent
        self._emit("purged", room)

    async def async_purge_expired(self) -> list[str]:
        """Purge rooms archived longer than ``general.archive_retention_days`` (FR-112)."""
        days = int(self._data["settings"]["general"]["archive_retention_days"])
        cutoff = self._clock.now() - timedelta(days=days)
        due = [
            r["id"]
            for r in self._data["rooms"].values()
            if r["deleted_at"] is not None and from_utc_iso(r["deleted_at"]) <= cutoff
        ]
        for room_id in due:
            await self.async_purge_room(room_id)
        return due

    # --- reorder -----------------------------------------------------------------------

    async def async_reorder_rooms(self, room_ids: Any) -> list[Room]:
        """Set the display order (``heatwise/rooms/reorder``).

        ``room_ids`` must list every active room exactly once, else ``invalid_format``.
        """
        active = {r["id"] for r in self.active_rooms()}
        if (
            not isinstance(room_ids, list)
            or len(room_ids) != len(set(room_ids))
            or set(room_ids) != active
        ):
            raise InvalidFormatError(
                "room_ids must list every active room exactly once"
            )
        now = self._now_iso()
        changed: list[str] = []
        for index, room_id in enumerate(room_ids):
            room = self._data["rooms"][room_id]
            if room["sort_order"] != index:
                room["sort_order"] = index
                room["revision"] += 1
                room["updated_at"] = now
                changed.append(room_id)
        if changed:
            self._host.config_changed(ConfigChangeKind.ROOMS, changed)
            self._runtime.async_schedule_save()
            for room_id in changed:
                self._host.update_room(room_id)
        return [self.room_out(r) for r in self.active_rooms()]
