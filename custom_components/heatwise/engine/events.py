"""State payloads and the subscription fan-out (04 § Subscription events).

Two classes:

:class:`StateBuilder`
    Builds ``RoomState``, ``GlobalState`` and the ``snapshot`` exactly as 04 defines them
    (temperatures converted to the display unit, ``unit`` and ``time_zone`` in the
    snapshot). It is read-only and used by the service layer for command results and by
    the hub for events.

:class:`SubscriptionHub`
    The subscription API wave 4's ``heatwise/subscribe`` handler uses (see the usage
    example below), with the per-room throttle of 1 event per second (latest state wins).

Handler usage (wave 4)::

    hub = runtime.coordinator.hub
    sub = hub.subscribe(callback, ServiceUser(user.id, user.name, user.is_admin, can_control))
    connection.subscriptions[msg["id"]] = sub.unsubscribe
    connection.send_result(msg["id"])
    sub.send_snapshot()          # first event; later events follow automatically

``callback(event_type, payload)`` is called on the event loop with ``event_type`` one of
``snapshot``, ``room_state``, ``global_state``, ``config``, ``suggestions``, ``notice``
(``const.EVENT_*``) and ``payload`` the 04 payload; the handler forwards it with
``connection.send_event(msg["id"], {"type": event_type, "data": payload})`` (the wire
envelope is the handler's decision, 04 only defines the payloads). Events that arrive
before :meth:`Subscription.send_snapshot` are dropped, so the client never sees a delta
before its snapshot.

Requirements: FR-109/NFR-101 (runtime changes reach clients), FR-120/FR-123 (state for
the UI), 04 RoomState/GlobalState.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_call_later

from ..const import (
    API_VERSION,
    DOMAIN,
    EVENT_CONFIG,
    EVENT_GLOBAL_STATE,
    EVENT_NOTICE,
    EVENT_ROOM_STATE,
    EVENT_SNAPSHOT,
    EVENT_SUGGESTIONS,
    OFF,
    PLAUSIBLE_TEMP_MAX_C,
    PLAUSIBLE_TEMP_MIN_C,
    SUBSCRIPTION_ROOM_THROTTLE_S,
    ConfigChangeKind,
    GlobalMode,
    HousePresence,
    ModeSource,
    NoticeCode,
    Reason,
    ScheduleKind,
    ZoneWriteState,
)
from ..models import (
    EntityMap,
    GlobalState,
    NextChange,
    NoticeEvent,
    Room,
    RoomState,
    Snapshot,
    SnapshotNotice,
    ZoneLive,
)
from ..repairs import async_active_notices
from ..store import to_utc_iso
from .overrides import override_info
from .presence import ParticipantStatus, reason_text_key
from .types import Clock, OverrideApi, ScheduleLookup, TargetEngine, ZoneWriter
from .units import UNIT_F, Units
from .values import DEFAULT_MAX_TEMP, DEFAULT_MIN_TEMP, read_zone, read_zone_of

if TYPE_CHECKING:
    from ..runtime import HeatwiseRuntime

_LOGGER = logging.getLogger(__name__)

__all__ = ["ServiceUser", "StateBuilder", "Subscription", "SubscriptionHub"]

type EventCallback = Callable[[str, Any], None]

# unique_id suffix -> (platform domain, EntityMap key); the climate entity has no suffix
# (04 Entity catalogue).
_ENTITY_SUFFIXES: tuple[tuple[str, str, str], ...] = (
    ("", "climate", "climate"),
    ("_temperature", "sensor", "temperature"),
    ("_target", "sensor", "target"),
    ("_heating_demand", "sensor", "heating_demand"),
    ("_humidity", "sensor", "humidity"),
    ("_window", "binary_sensor", "window"),
    ("_override", "binary_sensor", "override"),
    ("_heating", "binary_sensor", "heating"),
)


@dataclass(frozen=True, slots=True)
class ServiceUser:
    """The acting HA user as the service layer needs it (from ``connection.user``).

    ``can_control`` is the result of the control-permission check (04 Permissions); the
    handler computes it, the service layer only reports it in ``heatwise/info`` and the
    snapshot.
    """

    id: str | None
    name: str
    is_admin: bool
    can_control: bool


class StateBuilder:
    """Builds the 04 state payloads from the Store and the live engine objects."""

    def __init__(  # noqa: PLR0917
        self,
        hass: HomeAssistant,
        runtime: HeatwiseRuntime,
        clock: Clock,
        schedules: ScheduleLookup,
        overrides: OverrideApi,
        target_engine: TargetEngine,
        writer: ZoneWriter,
    ) -> None:
        """Keep the collaborators."""
        self._hass = hass
        self.runtime = runtime
        self._runtime = runtime
        self._clock = clock
        self._schedules = schedules
        self._overrides = overrides
        self._target_engine = target_engine
        self._writer = writer
        #: Set by the coordinator: ``() -> (house presence, participant statuses)``.
        self.presence_provider: (
            Callable[[], tuple[HousePresence, list[ParticipantStatus]]] | None
        ) = None

    @property
    def units(self) -> Units:
        """Return the converter for HA's current temperature unit."""
        return Units(self._hass.config.units.temperature_unit)

    # --- ranges ------------------------------------------------------------------------

    def room_range(self, room_id: str) -> tuple[float, float] | None:
        """Return the room's selectable range in °C (settings ∩ available zones).

        ``None`` for an unknown room. Used as the override manager's ``range_provider``
        (OV-3) and for ``RoomState.min_target``/``max_target`` (04: "Intersection of
        zone ``min_temp``/``max_temp`` and settings").
        """
        data = self._runtime.data
        room = data["rooms"].get(room_id)
        if room is None:
            return None
        general = data["settings"]["general"]
        low, high = float(general["temp_min"]), float(general["temp_max"])
        for zone in room["zones"]:
            reading = read_zone_of(self._hass, zone["entity_id"])
            if reading.available:
                low, high = max(low, reading.min_temp), min(high, reading.max_temp)
        if low > high:
            return float(general["temp_min"]), float(general["temp_max"])
        return low, high

    # --- registry ----------------------------------------------------------------------

    def entity_map(self, room_id: str) -> EntityMap:
        """Resolve the room's own entity ids through the registry by ``unique_id``."""
        registry = er.async_get(self._hass)
        found: dict[str, str | None] = {}
        for suffix, domain, key in _ENTITY_SUFFIXES:
            found[key] = registry.async_get_entity_id(
                domain, DOMAIN, f"{room_id}{suffix}"
            )
        return found  # type: ignore[return-value]

    # --- sensors -----------------------------------------------------------------------

    def _sensor_celsius(self, entity_id: str | None) -> tuple[float, datetime] | None:
        """Return ``(°C, last_updated)`` of a plausible temperature sensor, else None."""
        if entity_id is None:
            return None
        state = self._hass.states.get(entity_id)
        if state is None:
            return None
        try:
            value = float(state.state)
        except TypeError, ValueError:
            return None
        if state.attributes.get("unit_of_measurement") == UNIT_F:
            value = (value - 32) * 5 / 9
        if not PLAUSIBLE_TEMP_MIN_C <= value <= PLAUSIBLE_TEMP_MAX_C:
            return None
        return value, state.last_updated

    def _humidity(self, entity_id: str | None) -> float | None:
        state = self._hass.states.get(entity_id) if entity_id else None
        if state is None:
            return None
        try:
            value = float(state.state)
        except TypeError, ValueError:
            return None
        return value if 0 <= value <= 100 else None

    def _room_temperature(
        self, room: Room, states: Mapping[str, State | None]
    ) -> tuple[float | None, datetime | None]:
        """Room sensor if plausible, else the mean of plausible zone readings (FR-108)."""
        sensor = self._sensor_celsius(room["sensors"]["temperature"])
        if sensor is not None:
            return sensor
        values: list[float] = []
        stamps: list[datetime] = []
        for state in states.values():
            reading = read_zone(state, self._hass.config.units.temperature_unit)
            if (
                state is not None
                and reading.available
                and reading.current_temperature is not None
                and reading.current_temperature_plausible
            ):
                values.append(reading.current_temperature)
                stamps.append(state.last_updated)
        if not values:
            return None, None
        return sum(values) / len(values), max(stamps)

    # --- RoomState ---------------------------------------------------------------------

    def room_state(self, room_id: str) -> RoomState | None:
        """Return the ``RoomState`` of an active room, or ``None`` (unknown/archived)."""
        data = self._runtime.data
        room = data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            return None
        units = self.units
        now = self._clock.now()
        states = {
            z["entity_id"]: self._hass.states.get(z["entity_id"]) for z in room["zones"]
        }
        unit = self._hass.config.units.temperature_unit
        readings = {e: read_zone(s, unit) for e, s in states.items()}
        any_available = any(r.available for r in readings.values())

        effective = self._target_engine.effective_target(room_id, now)
        scheduled = self._schedules.scheduled_target(room_id, now, ScheduleKind.ROOM)
        if scheduled is None:
            scheduled = OFF
        if room["enabled"] and not any_available:
            # 04: effective_target is null when unknown (no zone available).
            eff_value: Any = None
            reason = Reason.UNAVAILABLE
        else:
            eff_value = effective.target
            reason = effective.reason

        override = self._overrides.get_active(room_id, now)
        override_payload = None
        if override is not None and room["enabled"]:
            override_payload = override_info(override)
            override_payload["target"] = units.target_to_display(override["target"])

        change = self._schedules.next_target_change(room_id, now, ScheduleKind.ROOM)
        next_change: NextChange | None = (
            {
                "at": to_utc_iso(change.at),
                "target": units.target_to_display(change.target),
            }
            if change is not None
            else None
        )

        temp_c, temp_at = self._room_temperature(room, states)
        zone_lives: list[ZoneLive] = []
        heating_count = 0
        for zone in room["zones"]:
            entity_id = zone["entity_id"]
            state, reading = states[entity_id], readings[entity_id]
            zs = self._writer.zone_state(entity_id)
            write_state = ZoneWriteState.OK
            if zs is not None:
                write_state = (
                    ZoneWriteState.PENDING
                    if self._writer.has_pending_write(entity_id)
                    else zs.write_state
                )
            action = state.attributes.get("hvac_action") if state is not None else None
            if reading.available and action == "heating":
                heating_count += 1
            zone_lives.append(
                {
                    "entity_id": entity_id,
                    "name": (state.name if state is not None else entity_id),
                    "available": reading.available,
                    "hvac_mode": reading.hvac_mode,
                    "target": None
                    if reading.target is None
                    else units.to_display(reading.target),
                    "current_temperature": None
                    if reading.current_temperature is None
                    else units.to_display(reading.current_temperature),
                    "hvac_action": action if reading.available else None,
                    "write_state": write_state.value,  # type: ignore[typeddict-item]
                    "lease_due_at": (
                        to_utc_iso(zs.lease_due_at)
                        if zs is not None and zs.lease_due_at is not None
                        else None
                    ),
                }
            )
        available_count = sum(1 for r in readings.values() if r.available)
        low, high = self.room_range(room_id) or (DEFAULT_MIN_TEMP, DEFAULT_MAX_TEMP)
        return {
            "room_id": room_id,
            "name": room["name"],
            "sort_order": room["sort_order"],
            "enabled": room["enabled"],
            "current_temperature": None if temp_c is None else units.to_display(temp_c),
            "current_temperature_at": None if temp_at is None else to_utc_iso(temp_at),
            "humidity": self._humidity(room["sensors"]["humidity"]),
            "effective_target": units.target_to_display(eff_value),
            "scheduled_target": units.target_to_display(scheduled),
            "reason": reason.value,
            "override": override_payload,
            "next_change": next_change,
            "preheat": None,
            "window": None,
            "heating": heating_count > 0,
            "heating_demand": (
                round(100 * heating_count / available_count, 1)
                if available_count
                else 0.0
            ),
            "min_target": units.to_display(low),
            "max_target": units.to_display(high),
            "zones": zone_lives,
            "entities": self.entity_map(room_id),
        }

    def active_rooms(self) -> list[Room]:
        """Return the active rooms ordered by ``sort_order`` (then name)."""
        rooms = [
            r for r in self._runtime.data["rooms"].values() if r["deleted_at"] is None
        ]
        return sorted(rooms, key=lambda r: (r["sort_order"], r["name"].casefold()))

    # --- GlobalState -------------------------------------------------------------------

    def global_state(self) -> GlobalState:
        """Return the ``GlobalState`` (FR-310..FR-313; ``phones`` = HA person participants).

        House presence and participants come from the coordinator's presence engine via
        ``presence_provider`` (runtime only, not persisted); ``reason_text_key`` follows
        :func:`~.presence.reason_text_key`.
        """
        glob = self._runtime.data["global"]
        house, statuses = (
            self.presence_provider()
            if self.presence_provider is not None
            else (HousePresence.UNKNOWN, [])
        )
        mode, source = GlobalMode(glob["mode"]), ModeSource(glob["mode_source"])
        text_key = reason_text_key(mode, source, house)
        if text_key == "set_manually":
            # Only a manual hold that presence could override is worth a caption
            # (FR-311/FR-312, docs/05 S-01): automatic mode on, someone to follow, not Off.
            cfg = self._runtime.data["settings"]["presence"]
            if not (cfg["auto_mode"] and cfg["participants"]):
                text_key = None
        return {
            "mode": glob["mode"],
            "mode_source": glob["mode_source"],
            "changed_at": glob["changed_at"],
            "house_presence": house.value,  # type: ignore[typeddict-item]
            "reason_text_key": text_key,  # type: ignore[typeddict-item]
            "phones": [
                {
                    "device_id": s.participant_id,
                    "name": s.name,
                    "state": s.state.value,
                    "state_since": to_utc_iso(s.state_since),
                    "stale": False,
                }
                for s in statuses
            ],  # type: ignore[typeddict-item]
        }

    # --- Snapshot ----------------------------------------------------------------------

    def notices(self, user: ServiceUser) -> list[SnapshotNotice]:
        """Return ``snapshot.notices[]`` (admins only): data reset + active issues."""
        if not user.is_admin:
            return []
        out: list[SnapshotNotice] = []
        if self._runtime.data["meta"]["data_reset"] is not None:
            out.append({"id": "data_reset", "severity": "critical"})
        out.extend(async_active_notices(self._hass))
        return out

    def snapshot(self, user: ServiceUser) -> Snapshot:
        """Return the ``snapshot`` (first subscription event / ``state/get`` result)."""
        data = self._runtime.data
        rooms: list[RoomState] = []
        for room in self.active_rooms():
            state = self.room_state(room["id"])
            if state is not None:
                rooms.append(state)
        return {
            "config_revision": data["meta"]["config_revision"],
            "server_time": to_utc_iso(self._clock.now()),
            "unit": self.units.unit,  # type: ignore[typeddict-item]
            "time_zone": str(self._hass.config.time_zone),
            "integration_version": self._runtime.integration_version,
            "api_version": API_VERSION,
            "user": {
                "id": user.id or "",
                "is_admin": user.is_admin,
                "can_control": user.can_control,
            },
            "global": self.global_state(),
            "rooms": rooms,
            "pending_suggestions": (
                len(data["suggestions"]["pending"]) if user.is_admin else 0
            ),
            "data_reset": data["meta"]["data_reset"],
            "notices": self.notices(user),
        }


class Subscription:
    """One ``heatwise/subscribe`` subscription (see the module docstring)."""

    def __init__(
        self, hub: SubscriptionHub, callback_: EventCallback, user: ServiceUser
    ) -> None:
        """Create an inactive subscription; it becomes active at :meth:`send_snapshot`."""
        self._hub = hub
        self._callback = callback_
        self.user = user
        self.active = False

    def send_snapshot(self) -> None:
        """Send the ``snapshot`` as the first event and start delivering deltas."""
        self.active = True
        self.deliver(EVENT_SNAPSHOT, self._hub.builder.snapshot(self.user))

    def deliver(self, event_type: str, payload: Any) -> None:
        """Call the callback (errors are logged, never raised into the engine)."""
        try:
            self._callback(event_type, payload)
        except Exception:
            _LOGGER.exception("Heatwise subscription callback failed")

    def unsubscribe(self) -> None:
        """End the subscription (the handler stores this in ``connection.subscriptions``)."""
        self.active = False
        self._hub.remove(self)


class SubscriptionHub:
    """Fan-out of state events to subscriptions with the per-room 1/s throttle."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        builder: StateBuilder,
        throttle_s: float = SUBSCRIPTION_ROOM_THROTTLE_S,
    ) -> None:
        """Create the hub."""
        self._hass = hass
        self._clock = clock
        self.builder = builder
        self._throttle_s = throttle_s
        self._subscriptions: list[Subscription] = []
        self._last_sent: dict[str, datetime] = {}
        self._timers: dict[str, CALLBACK_TYPE] = {}
        self._stopped = False

    # --- subscribing -------------------------------------------------------------------

    def subscribe(self, callback_: EventCallback, user: ServiceUser) -> Subscription:
        """Register a subscription; call ``send_snapshot()`` to start it."""
        sub = Subscription(self, callback_, user)
        self._subscriptions.append(sub)
        return sub

    def remove(self, sub: Subscription) -> None:
        """Remove a subscription (idempotent)."""
        if sub in self._subscriptions:
            self._subscriptions.remove(sub)

    @property
    def subscriber_count(self) -> int:
        """Return the number of live subscriptions."""
        return len(self._subscriptions)

    def async_stop(self) -> None:
        """Cancel throttle timers and drop all subscriptions (unload)."""
        self._stopped = True
        for cancel in list(self._timers.values()):
            cancel()
        self._timers.clear()
        for sub in list(self._subscriptions):
            sub.active = False
        self._subscriptions.clear()

    # --- broadcasting ------------------------------------------------------------------

    def _broadcast(
        self, event_type: str, payload: Any, *, admin_only: bool = False
    ) -> None:
        for sub in list(self._subscriptions):
            if not sub.active or (admin_only and not sub.user.is_admin):
                continue
            sub.deliver(event_type, payload)

    def room_changed(self, room_id: str) -> None:
        """Push the room's ``RoomState``, at most once per second (latest state wins).

        The first change is delivered at once; changes inside the throttle window are
        merged into one trailing event at ``last + 1 s`` carrying the latest state.
        """
        if self._stopped or not any(s.active for s in self._subscriptions):
            return
        if room_id in self._timers:
            return  # a trailing event is already planned; it will read the latest state
        now = self._clock.now()
        last = self._last_sent.get(room_id)
        if last is not None:
            wait = self._throttle_s - (now - last).total_seconds()
            if wait > 0:

                @callback
                def _fire(_now: datetime) -> None:
                    self._timers.pop(room_id, None)
                    self._send_room(room_id)

                self._timers[room_id] = async_call_later(self._hass, wait, _fire)
                return
        self._send_room(room_id)

    def _send_room(self, room_id: str) -> None:
        if self._stopped:
            return
        state = self.builder.room_state(room_id)
        if state is None:
            return
        self._last_sent[room_id] = self._clock.now()
        self._broadcast(EVENT_ROOM_STATE, state)

    def forget_room(self, room_id: str) -> None:
        """Drop throttle state of a removed room (cancels a trailing event)."""
        cancel = self._timers.pop(room_id, None)
        if cancel is not None:
            cancel()
        self._last_sent.pop(room_id, None)

    def global_changed(self) -> None:
        """Push ``GlobalState`` (mode or presence changed)."""
        if not self._stopped:
            self._broadcast(EVENT_GLOBAL_STATE, self.builder.global_state())

    def config_changed(
        self, what: ConfigChangeKind | str, ids: list[str] | None = None
    ) -> None:
        """Push a ``config`` event ``{what, ids, config_revision}``."""
        if self._stopped:
            return
        self._broadcast(
            EVENT_CONFIG,
            {
                "what": ConfigChangeKind(what).value,
                "ids": list(ids or []),
                "config_revision": self.builder.runtime.data["meta"]["config_revision"],
            },
        )

    def suggestions_changed(self) -> None:
        """Push ``suggestions`` ``{pending_count}`` (admins)."""
        if self._stopped:
            return
        pending = self.builder.runtime.data["suggestions"]["pending"]
        self._broadcast(
            EVENT_SUGGESTIONS, {"pending_count": len(pending)}, admin_only=True
        )

    def notice(self, code: NoticeCode | str, data: Mapping[str, Any]) -> None:
        """Push a transient ``notice`` ``{code, room_id?, zone?, device_id?, at, data}``.

        The sink signature matches p5's ``NoticeSink``: ``room_id`` and ``entity_id``
        (the zone) are lifted out of ``data`` into the event's own fields.
        """
        if self._stopped:
            return
        rest = dict(data)
        event: NoticeEvent = {
            "code": NoticeCode(code).value,
            "at": to_utc_iso(self._clock.now()),
            "data": rest,
        }
        room_id = rest.pop("room_id", None)
        if room_id is not None:
            event["room_id"] = room_id
        zone = rest.pop("entity_id", None)
        if zone is not None:
            event["zone"] = zone
        device_id = rest.pop("device_id", None)
        if device_id is not None:
            event["device_id"] = device_id
        self._broadcast(
            EVENT_NOTICE,
            event,
            admin_only=NoticeCode(code) == NoticeCode.PAIRING_ALREADY_CONFIRMED,
        )

    def snapshot_changed(self) -> None:
        """Re-send a fresh ``snapshot`` to every subscriber (non-incremental change)."""
        if self._stopped:
            return
        for sub in list(self._subscriptions):
            if sub.active:
                sub.deliver(EVENT_SNAPSHOT, self.builder.snapshot(sub.user))
