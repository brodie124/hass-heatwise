"""The service layer: every MVP command of 04 § WebSocket commands as a Python call.

Wave 4's WebSocket handlers and entity platforms call these methods and nothing else, so
no control logic is re-implemented in them. Reach the service through
``entry.runtime_data.coordinator.service`` (:class:`HeatwiseService`); the room operations
live in :class:`~custom_components.heatwise.rooms.RoomManager`
(``coordinator.rooms``) and the subscription API in
:class:`~custom_components.heatwise.engine.events.SubscriptionHub`
(``coordinator.hub``).

Conventions
-----------
* **Permissions are the handler's job** (``require_admin`` / control check, 04
  Permissions); the service takes the acting user only where a payload depends on it.
* Every mutating call takes ``context: Context | None``, the *caller's* HA context
  (``connection.context(msg)`` for a WebSocket command, ``self._context`` of an entity
  service call). Its ``user_id`` is stored for audit and its id becomes the ``parent_id``
  of the writer's own context (NFR-012).
* Temperatures cross this boundary in HA's display unit and are converted to °C here
  (04 Conventions); results carry ``unit`` where they contain temperatures.
* Every error is a :class:`~custom_components.heatwise.engine.errors.ServiceError`
  subclass carrying the 04 ``code`` (and ``data`` for ``revision_conflict`` /
  ``invalid_schedule`` / ``invalid_setting``).

Method index (04 command -> method; all return the 04 result object as a ``dict``)
-----------------------------------------------------------------------------------
==============================  =====================================================
``heatwise/info``               :meth:`HeatwiseService.info` ``(user)``
``heatwise/state/get``          :meth:`HeatwiseService.state_get` ``(user)``
``heatwise/rooms/list``         :meth:`HeatwiseService.list_rooms` ``(include_archived)``
``heatwise/rooms/get``          :meth:`HeatwiseService.get_room` ``(room_id)``
``heatwise/rooms/create``       ``async`` :meth:`HeatwiseService.create_room` ``(params, context)``
``heatwise/rooms/update``       ``async`` :meth:`HeatwiseService.update_room`
                                ``(room_id, changes, expected_revision, context)``
``heatwise/rooms/delete``       ``async`` :meth:`HeatwiseService.delete_room`
``heatwise/rooms/restore``      ``async`` :meth:`HeatwiseService.restore_room`
``heatwise/rooms/purge``        ``async`` :meth:`HeatwiseService.purge_room`
``heatwise/rooms/reorder``      ``async`` :meth:`HeatwiseService.reorder_rooms`
``heatwise/entities/candidates``:meth:`HeatwiseService.entity_candidates` (provider hook,
                                set by the discovery code, see the method)
``heatwise/schedules/get``      :meth:`HeatwiseService.get_schedule`
``heatwise/schedules/set``      :meth:`HeatwiseService.set_schedule`
``heatwise/schedules/copy_days``:meth:`HeatwiseService.copy_days`
``heatwise/rooms/override/set`` :meth:`HeatwiseService.set_override` (``source=APP`` or
                                ``ENTITY`` for the room climate entity)
``.../override/resume``         :meth:`HeatwiseService.resume`
``heatwise/overrides/resume_all`` :meth:`HeatwiseService.resume_all`
``heatwise/rooms/boost/start``  :meth:`HeatwiseService.start_boost`
``heatwise/mode/set``           :meth:`HeatwiseService.set_mode`
``heatwise/mode/auto``          :meth:`HeatwiseService.set_mode_auto`
``heatwise/settings/get``       :meth:`HeatwiseService.get_settings`
``heatwise/settings/set``       :meth:`HeatwiseService.set_settings`
``heatwise/notices/ack``        :meth:`HeatwiseService.ack_notice`
``heatwise/notices/reset``      :meth:`HeatwiseService.unack_notice` (``tado_settings`` only)
``heatwise/subscribe``          ``coordinator.hub.subscribe(callback, user)`` (see ``events``)
==============================  =====================================================

Not here: ``export``/``import`` (wave 4), the suggestions commands (p9; the suggestions
manager creates rooms with :meth:`HeatwiseService.create_room`, or
``coordinator.rooms.async_create_room``), ``boost/start_all`` and devices (P2), and
``schedules/copy_to_rooms`` / ``events/list`` (Backlog).

Requirements: FR-101..FR-112 (rooms), FR-201..FR-208 (schedules), FR-210..FR-218,
FR-240 (overrides), FR-301 (global mode), FR-206 (revision), NFR-011/NFR-012.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
import copy
from typing import TYPE_CHECKING, Any

from homeassistant.const import __version__ as HA_VERSION
from homeassistant.core import Context, HomeAssistant

from ..const import (
    API_VERSION,
    INFO_PHASES,
    MIN_CLIENT_API_VERSION,
    ConfigChangeKind,
    GlobalMode,
    HousePresence,
    ModeSource,
    NoticeId,
    OverridePolicyType,
    OverrideSource,
    ScheduleKind,
)
from ..models import Room, Schedule
from ..repairs import async_clear_tado_settings_check
from ..store import to_utc_iso
from ..validation import apply_settings_update, expand_week, validate_schedule
from .errors import (
    InvalidFormatError,
    InvalidScheduleError,
    InvalidSettingError,
    InvalidTargetServiceError,
    NotLoadedError,
    PhaseDisabledError,
    RevisionConflictError,
    RoomDisabledServiceError,
    RoomNotFoundServiceError,
    ServiceError,
)
from .events import ServiceUser
from .overrides import (
    InvalidTargetError,
    OverrideError,
    RoomDisabledError,
    RoomNotFoundError,
    is_valid_target,
    resolve_end_spec,
)
from .schedule import copy_days, revision_matches
from .types import OverrideEndSpec, OverrideRequest

if TYPE_CHECKING:
    from .coordinator import HeatwiseCoordinator

__all__ = ["HeatwiseService"]

type CandidatesProvider = Callable[[str | None], dict[str, Any]]


def _convert_override_error(err: OverrideError) -> ServiceError:
    """Map a p4 override error to the service error with the same 04 code."""
    if isinstance(err, RoomNotFoundError):
        return RoomNotFoundServiceError(str(err))
    if isinstance(err, RoomDisabledError):
        return RoomDisabledServiceError(str(err))
    if isinstance(err, InvalidTargetError):
        return InvalidTargetServiceError(str(err))
    return InvalidFormatError(str(err))


class HeatwiseService:
    """All MVP commands of 04 § Catalogue (see the module docstring)."""

    def __init__(self, hass: HomeAssistant, coordinator: HeatwiseCoordinator) -> None:
        """Keep the coordinator (the owner of every engine object)."""
        self._hass = hass
        self._c = coordinator
        self.candidates_provider: CandidatesProvider | None = None

    # --- shortcuts ---------------------------------------------------------------------

    @property
    def _data(self) -> Any:
        return self._c.runtime.data

    @property
    def _units(self) -> Any:
        return self._c.builder.units

    def _uid(self, context: Context | None) -> str | None:
        return context.user_id if context is not None else None

    def _now_iso(self) -> str:
        return to_utc_iso(self._c.clock.now())

    def _active_room(self, room_id: str) -> Room:
        return self._c.rooms.get_active(room_id)

    def _room_state(self, room_id: str) -> dict[str, Any]:
        state = self._c.builder.room_state(room_id)
        if state is None:
            raise RoomNotFoundServiceError(f"room {room_id} not found")
        return dict(state)

    def _schedule_out(self, schedule: Schedule | None) -> dict[str, Any] | None:
        if schedule is None:
            return None
        out = copy.deepcopy(dict(schedule))
        out["days"] = self._units.days_to_display(schedule["days"])
        return out

    # --- info and state ----------------------------------------------------------------

    def info(self, user: ServiceUser) -> dict[str, Any]:
        """``heatwise/info``."""
        return {
            "integration_version": self._c.runtime.integration_version,
            "api_version": API_VERSION,
            "min_client_api_version": MIN_CLIENT_API_VERSION,
            "ha_version": HA_VERSION,
            "phases": list(INFO_PHASES),
            "user": {
                "id": user.id or "",
                "name": user.name,
                "is_admin": user.is_admin,
                "can_control": user.can_control,
            },
            "unit": self._units.unit,
            "time_zone": str(self._hass.config.time_zone),
        }

    def state_get(self, user: ServiceUser) -> dict[str, Any]:
        """``heatwise/state/get``: one ``snapshot`` object."""
        return dict(self._c.builder.snapshot(user))

    # --- rooms (configuration) ---------------------------------------------------------

    def list_rooms(self, include_archived: bool = False) -> dict[str, Any]:
        """``heatwise/rooms/list`` (``include_archived`` is admin-only: handler checks)."""
        rooms = self._c.rooms.active_rooms()
        if include_archived:
            archived = sorted(
                (
                    r
                    for r in self._data["rooms"].values()
                    if r["deleted_at"] is not None
                ),
                key=lambda r: r["deleted_at"],
            )
            rooms = [*rooms, *archived]
        return {
            "rooms": [self._c.rooms.room_out(r) for r in rooms],
            "unit": self._units.unit,
        }

    def get_room(self, room_id: str) -> dict[str, Any]:
        """``heatwise/rooms/get``: ``{room, schedule, entities}`` (``room_not_found``)."""
        room = self._active_room(room_id)
        return {
            "room": self._c.rooms.room_out(room),
            "schedule": self._schedule_out(self._c.schedules.schedule(room_id)),
            "entities": dict(self._c.builder.entity_map(room_id)),
            "unit": self._units.unit,
        }

    async def create_room(
        self, params: Mapping[str, Any], context: Context | None = None
    ) -> dict[str, Any]:
        """``heatwise/rooms/create`` -> ``{room}``."""
        room = await self._c.rooms.async_create_room(params, context)
        return {"room": room, "unit": self._units.unit}

    async def update_room(
        self,
        room_id: str,
        changes: Mapping[str, Any],
        expected_revision: int | None = None,
        context: Context | None = None,
    ) -> dict[str, Any]:
        """``heatwise/rooms/update`` -> ``{room}`` (partial ``changes``)."""
        room = await self._c.rooms.async_update_room(
            room_id,
            changes,
            expected_revision=expected_revision,
            context=context,
        )
        return {"room": room, "unit": self._units.unit}

    async def delete_room(
        self, room_id: str, context: Context | None = None
    ) -> dict[str, Any]:
        """``heatwise/rooms/delete`` -> ``{room}`` with ``deleted_at`` (soft delete)."""
        return {
            "room": await self._c.rooms.async_delete_room(room_id, context),
            "unit": self._units.unit,
        }

    async def restore_room(
        self,
        room_id: str,
        zones: Any = None,
        context: Context | None = None,
    ) -> dict[str, Any]:
        """``heatwise/rooms/restore`` -> ``{room, dropped_zones}``."""
        room, dropped = await self._c.rooms.async_restore_room(room_id, zones, context)
        return {"room": room, "dropped_zones": dropped, "unit": self._units.unit}

    async def purge_room(self, room_id: str) -> dict[str, Any]:
        """``heatwise/rooms/purge`` -> ``{}`` (archived rooms only)."""
        await self._c.rooms.async_purge_room(room_id)
        return {}

    async def reorder_rooms(self, room_ids: Any) -> dict[str, Any]:
        """``heatwise/rooms/reorder`` -> ``{rooms}``."""
        rooms = await self._c.rooms.async_reorder_rooms(room_ids)
        return {"rooms": rooms, "unit": self._units.unit}

    def entity_candidates(self, area_id: str | None = None) -> dict[str, Any]:
        """``heatwise/entities/candidates``: delegated to the discovery code.

        The candidate rules (04 Config flow, "Candidate discovery") belong to the
        discovery/suggestions package (p9). It registers its function here:
        ``service.candidates_provider = discovery.async_candidates_for(hass, entry)``
        (``(area_id | None) -> {climates, temperature_sensors, humidity_sensors,
        window_contacts, areas}``). Without a provider the command answers
        ``not_loaded``.
        """
        if self.candidates_provider is None:
            raise NotLoadedError("entity discovery is not available")
        return self.candidates_provider(area_id)

    # --- schedules ---------------------------------------------------------------------

    @staticmethod
    def _kind(kind: Any) -> ScheduleKind:
        try:
            return ScheduleKind(kind)
        except ValueError as err:
            raise InvalidFormatError(f"unknown schedule kind {kind!r}") from err

    def get_schedule(
        self, room_id: str, kind: str = ScheduleKind.ROOM.value
    ) -> dict[str, Any]:
        """``heatwise/schedules/get`` -> ``{schedule}`` (``None`` for an unset fallback)."""
        schedule_kind = self._kind(kind)
        self._active_room(room_id)
        return {
            "schedule": self._schedule_out(
                self._c.schedules.schedule(room_id, schedule_kind)
            ),
            "unit": self._units.unit,
        }

    def _room_schedule_for_edit(
        self, room_id: str, expected_revision: int | None
    ) -> Schedule:
        self._active_room(room_id)
        schedule = self._c.schedules.schedule(room_id, ScheduleKind.ROOM)
        if schedule is None:  # a valid Store always has one; never reachable normally
            raise RoomNotFoundServiceError(f"room {room_id} has no schedule")
        if not revision_matches(schedule["revision"], expected_revision):
            raise RevisionConflictError(self._schedule_out(schedule))
        return schedule

    def _store_schedule(
        self, schedule: Schedule, days: dict[str, Any], context: Context | None
    ) -> Schedule:
        """Write the new week into the Store (revision +1) and apply the engine effects."""
        schedule["days"] = days  # type: ignore[typeddict-item]
        schedule["revision"] += 1
        schedule["updated_at"] = self._now_iso()
        schedule["updated_by_user_id"] = self._uid(context)
        self._c.config_changed(ConfigChangeKind.SCHEDULES, [schedule["room_id"]])
        self._c.runtime.async_schedule_save()
        self._c.schedule_changed(schedule["room_id"], context)
        return schedule

    def set_schedule(
        self,
        room_id: str,
        days: Any,
        kind: str = ScheduleKind.ROOM.value,
        expected_revision: int | None = None,
        context: Context | None = None,
    ) -> dict[str, Any]:
        """``heatwise/schedules/set`` -> ``{schedule}``.

        ``kind=fallback`` answers ``phase_disabled`` (design decision of 2026-11-22: the
        recognizer and Store field ship, the command is P2). Errors:
        ``revision_conflict`` (``data.current``), ``invalid_schedule``
        (``data.violations[]``). ``days`` may use ``"copy:<day>"``. After the edit the
        engine recomputes the end of an ``until_next_block`` override, re-plans the
        transition timer and writes only if the effective target changed (FR-207).
        """
        if self._kind(kind) == ScheduleKind.FALLBACK:
            raise PhaseDisabledError("fallback schedules are not available in the MVP")
        schedule = self._room_schedule_for_edit(room_id, expected_revision)
        general = self._data["settings"]["general"]
        week = self._units.days_from_display(days)
        violations = validate_schedule(
            week,
            temp_min=float(general["temp_min"]),
            temp_max=float(general["temp_max"]),
            kind=ScheduleKind.ROOM,
            allow_copy=True,
        )
        if violations:
            raise InvalidScheduleError(list(violations))
        expanded, _ = expand_week(week)
        stored = self._store_schedule(schedule, expanded, context)
        return {"schedule": self._schedule_out(stored), "unit": self._units.unit}

    def copy_days(
        self,
        room_id: str,
        from_day: str,
        to_days: Any,
        expected_revision: int | None = None,
        context: Context | None = None,
    ) -> dict[str, Any]:
        """``heatwise/schedules/copy_days`` -> ``{schedule}`` (atomic, one revision bump)."""
        schedule = self._room_schedule_for_edit(room_id, expected_revision)
        if not isinstance(to_days, list) or not all(
            isinstance(d, str) for d in to_days
        ):
            raise InvalidFormatError("to_days must be a list of day keys")
        try:
            week = copy_days(schedule["days"], from_day, to_days)
        except ValueError as err:
            raise InvalidFormatError(str(err)) from err
        # One revision bump, equivalent to a ``schedules/set`` with the copied week.
        stored = self._store_schedule(schedule, week, context)
        return {"schedule": self._schedule_out(stored), "unit": self._units.unit}

    # --- control -----------------------------------------------------------------------

    @staticmethod
    def _parse_end(end: Any) -> OverrideEndSpec | None:
        if end is None:
            return None
        if not isinstance(end, Mapping):
            raise InvalidFormatError("end must be an object {type, duration_min?}")
        try:
            end_type = OverridePolicyType(end.get("type"))
        except ValueError as err:
            raise InvalidFormatError(f"invalid end type {end.get('type')!r}") from err
        duration = end.get("duration_min")
        if duration is not None and (
            isinstance(duration, bool) or not isinstance(duration, int)
        ):
            raise InvalidFormatError("duration_min must be an integer")
        return OverrideEndSpec(end_type, duration)

    def set_override(
        self,
        room_id: str,
        target: Any,
        end: Any = None,
        *,
        context: Context | None = None,
        source: OverrideSource = OverrideSource.APP,
    ) -> dict[str, Any]:
        """``heatwise/rooms/override/set`` -> ``{room_state}``.

        ``target`` is a number in the display unit or ``"off"``; ``end`` an optional
        ``{type, duration_min?}`` (FR-240), otherwise the room policy decides. The room
        climate entity passes ``source=OverrideSource.ENTITY`` (no per-change ``end``).
        Errors: ``invalid_target``, ``room_disabled``, ``room_not_found``,
        ``invalid_format`` (invalid ``end``). While the room is still being reconciled
        the command is validated now and applied right after the reconciliation (FR-233),
        so the returned ``room_state`` may not show the override yet.
        """
        spec = self._parse_end(end)
        if source not in (OverrideSource.APP, OverrideSource.ENTITY):
            raise InvalidFormatError("only app and entity overrides are set by users")
        request = OverrideRequest(
            room_id=room_id,
            source=source,
            target=self._units.target_from_display(target),
            end=spec if source == OverrideSource.APP else None,
            created_by_user_id=self._uid(context),
            context_id=context.id if context is not None else None,
        )
        self._validate_override(request)
        self._control(room_id, lambda: self._c.overrides.create(request), context)
        return {"room_state": self._room_state(room_id)}

    def _validate_override(self, request: OverrideRequest) -> None:
        """Raise the 04 error an override request would hit (OV-3, FR-240)."""
        room = self._active_room(request.room_id)
        if not room["enabled"]:
            raise RoomDisabledServiceError(f"room {request.room_id} is disabled")
        low, high = self._c.builder.room_range(request.room_id) or (0.0, 0.0)
        if not is_valid_target(request.target, low, high):
            raise InvalidTargetServiceError(f"invalid target {request.target!r}")
        try:
            resolve_end_spec(
                room.get("override_policy"),
                self._data["settings"]["general"],
                request.source,
                request.end,
            )
        except OverrideError as err:
            raise _convert_override_error(err) from err

    def _control(
        self,
        room_id: str | None,
        action: Callable[[], Any],
        context: Context | None,
    ) -> None:
        """Run a control ``action`` with the caller's context (deferred while reconciling)."""

        def run() -> None:
            with self._c.command_context(context):
                action()

        try:
            self._c.run_or_defer(room_id, run)
        except OverrideError as err:
            raise _convert_override_error(err) from err

    def resume(self, room_id: str, context: Context | None = None) -> dict[str, Any]:
        """``heatwise/rooms/override/resume`` -> ``{room_state}`` (no-op without override)."""
        self._active_room(room_id)
        self._control(room_id, lambda: self._c.overrides.resume(room_id), context)
        return {"room_state": self._room_state(room_id)}

    def resume_all(self, context: Context | None = None) -> dict[str, Any]:
        """``heatwise/overrides/resume_all`` -> ``{resumed: [room_id]}``.

        While rooms are still being reconciled the resume is applied afterwards; the
        result then lists the rooms that currently hold an override.
        """
        resumed: list[str] = []

        def action() -> None:
            resumed.extend(self._c.overrides.resume_all())

        self._control(None, action, context)
        if not resumed:
            resumed = list(self._c.overrides.active_overrides())
        return {"resumed": resumed}

    def start_boost(
        self, room_id: str, context: Context | None = None
    ) -> dict[str, Any]:
        """``heatwise/rooms/boost/start`` -> ``{room_state}`` (restarts a running boost)."""
        room = self._active_room(room_id)
        if not room["enabled"]:
            raise RoomDisabledServiceError(f"room {room_id} is disabled")
        self._control(
            room_id,
            lambda: self._c.overrides.start_boost(
                room_id,
                created_by_user_id=self._uid(context),
                context_id=context.id if context is not None else None,
            ),
            context,
        )
        return {"room_state": self._room_state(room_id)}

    def set_mode(self, mode: Any, context: Context | None = None) -> dict[str, Any]:
        """``heatwise/mode/set`` -> ``{global_state}`` (``mode_source = manual``).

        ``away`` is accepted since the HA-person presence work (ADR-021). Every manual
        set is a manual hold (FR-312, ``mode_source = manual``), so no arrival lift
        applies afterwards. Off clears every override (FR-217) and Home -> Away clears
        the short overrides (FR-304); the engine then recomputes every room's target and
        writes where it changed.
        """
        try:
            new = GlobalMode(mode)
        except ValueError as err:
            raise InvalidFormatError(f"unknown mode {mode!r}") from err

        def apply() -> None:
            glob = self._data["global"]
            old = GlobalMode(glob["mode"])
            lift_before = self._c.arrival_lift()
            glob["mode_source"] = ModeSource.MANUAL.value
            glob["changed_by_user_id"] = self._uid(context)
            if old != new:
                glob["mode"] = new.value
                glob["changed_at"] = self._now_iso()
                self._c.runtime.async_schedule_save()
                self._c.overrides.clear_for_mode_change(old, new)
                self._c.mode_changed(context)
            else:
                self._c.runtime.async_schedule_save()
                if lift_before:  # a manual hold ends the arrival lift (FR-312)
                    self._c.mode_changed(context)
                else:
                    self._c.hub.global_changed()

        # While rooms are still being reconciled the change waits for them (FR-233).
        self._control(None, apply, context)
        return {"global_state": dict(self._c.builder.global_state())}

    def set_mode_auto(self, context: Context | None = None) -> dict[str, Any]:
        """``heatwise/mode/auto`` -> ``{global_state}`` (``mode_source = presence``).

        Ends a manual hold (FR-312) and hands the mode back to presence. The mode is
        what presence would pick now: Away when the house is away (or arriving while
        already Away, which the arrival lift then handles), else Home. Off is left
        by this too: automatic means following who is home. A no-op when the mode is
        already presence-driven.
        """

        def apply() -> None:
            glob = self._data["global"]
            if glob["mode_source"] == ModeSource.PRESENCE.value:
                return
            old = GlobalMode(glob["mode"])
            house = self._c.house_presence
            away = house is HousePresence.AWAY or (
                house is HousePresence.ARRIVING and old is GlobalMode.AWAY
            )
            new = GlobalMode.AWAY if away else GlobalMode.HOME
            glob["mode_source"] = ModeSource.PRESENCE.value
            glob["changed_by_user_id"] = self._uid(context)
            if old != new:
                glob["mode"] = new.value
                glob["changed_at"] = self._now_iso()
                self._c.runtime.async_schedule_save()
                self._c.overrides.clear_for_mode_change(old, new)
            else:
                self._c.runtime.async_schedule_save()
            # The arrival lift may start now (presence-sourced Away while arriving).
            self._c.mode_changed(context)

        self._control(None, apply, context)
        return {"global_state": dict(self._c.builder.global_state())}

    def presence_candidates(self) -> dict[str, Any]:
        """``heatwise/presence/candidates`` -> ``{persons, zones}`` (04, S-05d).

        Every ``person.*`` (with its state string) and every ``zone.*`` (``zone.home``
        included, radius in metres; the UI hides it) for the participants checklist
        and the approach-zone select (ADR-021).
        """
        states = self._hass.states

        def name(state: Any) -> str:
            return str(state.attributes.get("friendly_name") or state.entity_id)

        persons = [
            {"entity_id": s.entity_id, "name": name(s), "state": s.state}
            for s in sorted(states.async_all("person"), key=lambda s: s.entity_id)
        ]
        zones = [
            {
                "entity_id": s.entity_id,
                "name": name(s),
                "radius_m": float(s.attributes.get("radius") or 0),
            }
            for s in sorted(states.async_all("zone"), key=lambda s: s.entity_id)
        ]
        return {"persons": persons, "zones": zones}

    # --- settings and notices ----------------------------------------------------------

    def get_settings(self) -> dict[str, Any]:
        """``heatwise/settings/get`` -> ``{settings}`` (display unit)."""
        return {
            "settings": self._units.settings_to_display(self._data["settings"]),
            "unit": self._units.unit,
        }

    def set_settings(
        self, update: Any, context: Context | None = None
    ) -> dict[str, Any]:
        """``heatwise/settings/set`` -> ``{settings}`` (partial, validated as a whole).

        Applied in memory at once (no reload): lease timers are re-armed (which also
        re-checks ``lease_config_invalid``) and rooms are re-evaluated when ``general``
        or ``lease`` changed. Error: ``invalid_setting`` (``data.violations[]``).
        """
        current = self._data["settings"]
        merged, violations = apply_settings_update(
            current, self._units.settings_from_display(update)
        )
        if violations:
            raise InvalidSettingError(list(violations))
        changed = {group for group in merged if merged.get(group) != current.get(group)}
        if changed:
            self._data["settings"] = merged
            self._c.config_changed(ConfigChangeKind.SETTINGS, sorted(changed))
            self._c.runtime.async_schedule_save()
            self._c.settings_changed(changed, context)
        return self.get_settings()

    def ack_notice(self, notice: Any, context: Context | None = None) -> dict[str, Any]:
        """``heatwise/notices/ack`` -> ``{}`` (``data_reset`` or ``tado_settings``)."""
        try:
            notice_id = NoticeId(notice)
        except ValueError as err:
            raise InvalidFormatError(f"unknown notice {notice!r}") from err
        meta = self._data["meta"]
        meta["acknowledged_notices"][notice_id.value] = self._now_iso()
        if notice_id == NoticeId.DATA_RESET:
            meta["data_reset"] = None
        else:
            async_clear_tado_settings_check(self._hass)
        self._c.runtime.async_schedule_save()
        self._c.hub.snapshot_changed()  # the notice list is not incremental
        return {}

    def unack_notice(
        self, notice: Any, context: Context | None = None
    ) -> dict[str, Any]:
        """``heatwise/notices/reset`` -> ``{}``: show a reminder again (``tado_settings`` only).

        Pops the acknowledgement and re-evaluates the issues, which re-raises the Repairs
        issue only when a ``tado_homekit`` room exists.
        """
        try:
            notice_id = NoticeId(notice)
        except ValueError as err:
            raise InvalidFormatError(f"unknown notice {notice!r}") from err
        if notice_id != NoticeId.TADO_SETTINGS:
            raise InvalidFormatError(f"notice {notice!r} cannot be reset")
        self._data["meta"]["acknowledged_notices"].pop(notice_id.value, None)
        self._c.evaluate_issues()
        self._c.runtime.async_schedule_save()
        self._c.hub.snapshot_changed()
        return {}
