"""Override lifecycle (09 § Override semantics, § Override policies). Pure, clock-injected.

Implements :class:`~custom_components.heatwise.engine.types.OverrideApi` over the Store
``overrides`` map (04 § overrides map). It never calls a climate service, never writes a
zone and registers no Home Assistant listener. What the Protocol calls "request the
resulting write" is done through **change notifications** (plain Python callbacks): the
coordinator registers one with :meth:`OverrideManager.add_listener`, and for every
:class:`OverrideChange` with a ``write_reason`` it calls
``ZoneWriter.request_write(change.room_id, change.write_reason,
user_initiated=change.user_initiated, ...)``. It also fans out ``room_state`` from the
same notification.

Requirements: FR-210/FR-211 (override creation, always created), FR-212 (end
conditions, absolute ``ends_at``), FR-213 (persistence, discard on restore), FR-214
(Resume, resume all), FR-215 (boost), FR-217 (mode-change clearing), FR-218 (room
policy), FR-240 (per-change ``end``), FR-207 (recompute after schedule edits).

Public constructors (for the coordinator)
-----------------------------------------
``OverrideManager.from_runtime(runtime, clock, schedules, *, range_provider=None)``
    Reads ``runtime.data`` and schedules a delayed Store save through
    ``runtime.async_schedule_save`` after every change (04 § Store mechanics: overrides
    are not in the immediate-save list, so saves are delayed and coalesced).
``OverrideManager(get_data, clock, schedules, *, save=None, range_provider=None)``
    The general form. ``schedules`` is any ``ScheduleLookup`` (``until_next_block``
    uses its ``next_target_change``); ``save`` is called after each mutation;
    ``range_provider(room_id) -> (min, max) | None`` narrows the settings range to the
    room's range (intersection of its zones' ranges, 09 § Zone clamp) for OV-3.

Calls beyond the ``OverrideApi`` Protocol (listed in the commit message)
------------------------------------------------------------------------
``add_listener(callback) -> unsubscribe``, ``start_boost(room_id, ...)``,
``expire_due(at=None)``, ``next_expiry()``, ``active_overrides(at=None)``,
``discard_for_room(room_id)`` (room deleted/disabled, end condition 6), and the module
functions :func:`override_reason`, :func:`override_label_key`, :func:`override_info`,
:func:`resolve_end_spec`, :func:`is_valid_target`.

Errors
------
Invalid input raises a subclass of :class:`OverrideError` whose ``code`` is the 04
domain error code (``invalid_target``, ``room_disabled``, ``room_not_found``,
``invalid_format``); the WebSocket layer answers with that code.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
import logging
import math
from typing import TYPE_CHECKING, Any

from ..const import (
    ERR_INVALID_FORMAT,
    ERR_INVALID_TARGET,
    ERR_ROOM_DISABLED,
    ERR_ROOM_NOT_FOUND,
    EXTERNAL_SUB_SOURCES,
    OFF,
    OVERRIDE_DURATION_DEFAULT_MIN,
    OVERRIDE_DURATION_MAX_MIN,
    OVERRIDE_DURATION_MIN_MIN,
    RECONCILED_SUB_SOURCES,
    TEMP_STEP_C,
    GlobalMode,
    OverrideLabelKey,
    OverridePolicyType,
    OverrideSource,
    OverrideSubSource,
    Reason,
    ScheduleKind,
    WriteReason,
)
from ..models import Override, OverrideInfo, Room, StoreData, Target
from ..store import from_utc_iso, to_utc_iso
from .schedule import DataSource, next_local_midnight
from .types import Clock, OverrideEndSpec, OverrideRequest, ScheduleLookup

if TYPE_CHECKING:
    from ..runtime import HeatwiseRuntime

_LOGGER = logging.getLogger(__name__)

__all__ = [
    "MIN_RECOMPUTE_LEAD",
    "InvalidEndError",
    "InvalidTargetError",
    "OverrideChange",
    "OverrideChangeKind",
    "OverrideError",
    "OverrideManager",
    "RoomDisabledError",
    "RoomNotFoundError",
    "is_valid_target",
    "override_info",
    "override_label_key",
    "override_reason",
    "resolve_end_spec",
]

# 09 End conditions: a schedule edit never ends an override earlier than now + 1 min.
MIN_RECOMPUTE_LEAD = timedelta(minutes=1)


# --- Errors ----------------------------------------------------------------------------


class OverrideError(Exception):
    """Base error; ``code`` is the 04 domain/standard WebSocket error code."""

    code: str = ERR_INVALID_FORMAT


class RoomNotFoundError(OverrideError):
    """The room does not exist or is archived (``room_not_found``)."""

    code = ERR_ROOM_NOT_FOUND


class RoomDisabledError(OverrideError):
    """The room is disabled (``room_disabled``)."""

    code = ERR_ROOM_DISABLED


class InvalidTargetError(OverrideError):
    """OV-3: target off the 0.5 °C step or outside the room range (``invalid_target``)."""

    code = ERR_INVALID_TARGET


class InvalidEndError(OverrideError):
    """A per-change ``end`` that is invalid (``invalid_format``, FR-240)."""

    code = ERR_INVALID_FORMAT


# --- Change notifications --------------------------------------------------------------


class OverrideChangeKind(StrEnum):
    """What happened to a room's override."""

    CREATED = "created"  # no override before
    REPLACED = "replaced"  # a newer override replaced the old one
    RESUMED = "resumed"  # Resume (single or all)
    EXPIRED = "expired"  # ``ends_at`` reached
    CLEARED = "cleared"  # global mode transition (FR-217)
    RECOMPUTED = "recomputed"  # ``ends_at`` moved after a schedule edit
    DISCARDED = "discarded"  # expired while HA was down / room removed


@dataclass(frozen=True, slots=True)
class OverrideChange:
    """One change of a room's override, passed to listeners.

    ``write_reason`` is the reason the coordinator should hand to
    ``ZoneWriter.request_write`` (the writer decides whether anything must really be
    written); ``None`` means no write follows (reconciled overrides write nothing;
    ``ends_at`` recomputation, startup discard and room removal change no target).
    ``user_initiated`` is the writer's ``user_initiated`` flag. ``exclude_zone`` is the
    zone that already holds the value (``external`` overrides: the origin zone), so the
    write only propagates to the other zones (``override_propagate``, OV-5).
    ``previous`` / ``current`` are the Store objects before/after (``None`` = none).
    """

    room_id: str
    kind: OverrideChangeKind
    previous: Override | None
    current: Override | None
    write_reason: WriteReason | None = None
    user_initiated: bool = False
    exclude_zone: str | None = None
    context_id: str | None = None


type OverrideListener = Callable[[OverrideChange], None]


# --- Labels and reason codes (09 § Sources and labels) ---------------------------------


def override_label_key(
    source: OverrideSource | str, sub_source: OverrideSubSource | str | None = None
) -> OverrideLabelKey:
    """Return the ``RoomState.override.label_key`` for an override's source."""
    source = OverrideSource(source)
    if source == OverrideSource.APP:
        return OverrideLabelKey.MANUAL
    if source == OverrideSource.ENTITY:
        return OverrideLabelKey.MANUAL_IN_HA
    if source == OverrideSource.BOOST:
        return OverrideLabelKey.BOOST
    if source == OverrideSource.RECONCILED:
        return OverrideLabelKey.MANUAL_FOUND_ON_DEVICE
    # external: device -> "Manual - set on device"; other HA user/automation -> in HA.
    if sub_source is None or OverrideSubSource(sub_source) == OverrideSubSource.DEVICE:
        return OverrideLabelKey.MANUAL_ON_DEVICE
    return OverrideLabelKey.MANUAL_IN_HA


def override_reason(
    source: OverrideSource | str, sub_source: OverrideSubSource | str | None = None
) -> Reason:
    """Return the effective-target reason code of an override (09 § Reason codes).

    ``boost`` -> ``boost``; ``manual_on_device`` for a device change and for a
    reconciled override; ``override`` for app, entity and another HA user/automation.
    """
    source = OverrideSource(source)
    if source == OverrideSource.BOOST:
        return Reason.BOOST
    if source == OverrideSource.RECONCILED:
        return Reason.MANUAL_ON_DEVICE
    if source == OverrideSource.EXTERNAL and (
        sub_source is None or OverrideSubSource(sub_source) == OverrideSubSource.DEVICE
    ):
        return Reason.MANUAL_ON_DEVICE
    return Reason.OVERRIDE


def override_info(override: Override) -> OverrideInfo:
    """Return the ``RoomState.override`` payload (Store units, °C) for an override."""
    return {
        "source": override["source"],
        "sub_source": override["sub_source"],
        "label_key": override_label_key(
            override["source"], override["sub_source"]
        ).value,  # type: ignore[typeddict-item]
        "target": override["target"],
        "end_type": override["end"]["type"],
        "ends_at": override["end"]["ends_at"],
    }


# --- Target and end resolution ---------------------------------------------------------


def is_valid_target(target: Any, temp_min: float, temp_max: float) -> bool:
    """OV-3 check: ``"off"`` or a 0.5 °C multiple within ``[temp_min, temp_max]``."""
    if target == OFF:
        return True
    if isinstance(target, bool) or not isinstance(target, int | float):
        return False
    if not math.isfinite(target):
        return False
    steps = target / TEMP_STEP_C
    if abs(steps - round(steps)) > 1e-9:
        return False
    return temp_min - 1e-9 <= target <= temp_max + 1e-9


def _valid_duration(value: Any) -> bool:
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and OVERRIDE_DURATION_MIN_MIN <= value <= OVERRIDE_DURATION_MAX_MIN
    )


def resolve_end_spec(
    room_policy: Mapping[str, Any] | None,
    general: Mapping[str, Any],
    source: OverrideSource,
    end: OverrideEndSpec | None = None,
) -> OverrideEndSpec:
    """Resolve the end condition of a new override (09 § End conditions, § Policies).

    * ``app``: the per-change ``end`` when given (validated, FR-240), else the room
      policy;
    * ``entity`` and ``external``: the room policy (a given ``end`` is ignored: no
      per-change choice, FR-240);
    * ``boost``: ``fixed_duration`` with ``general.boost_duration_min``;
    * ``reconciled``: always ``until_next_block``.

    A ``fixed_duration`` room policy without ``duration_min`` uses the 120 min default.
    Raises :class:`InvalidEndError` for an invalid per-change ``end``.
    """
    if source == OverrideSource.BOOST:
        return OverrideEndSpec(
            OverridePolicyType.FIXED_DURATION, int(general["boost_duration_min"])
        )
    if source == OverrideSource.RECONCILED:
        return OverrideEndSpec(OverridePolicyType.UNTIL_NEXT_BLOCK)
    if source == OverrideSource.APP and end is not None:
        try:
            end_type = OverridePolicyType(end.type)
        except ValueError as err:
            raise InvalidEndError(f"invalid end type {end.type!r}") from err
        if end_type == OverridePolicyType.FIXED_DURATION:
            if not _valid_duration(end.duration_min):
                raise InvalidEndError(
                    f"duration_min must be {OVERRIDE_DURATION_MIN_MIN}-"
                    f"{OVERRIDE_DURATION_MAX_MIN} for fixed_duration"
                )
            return OverrideEndSpec(end_type, end.duration_min)
        return OverrideEndSpec(end_type)
    policy = room_policy or general["default_override_policy"]
    policy_type = OverridePolicyType(policy["type"])
    if policy_type == OverridePolicyType.FIXED_DURATION:
        duration = policy.get("duration_min")
        return OverrideEndSpec(
            policy_type,
            int(duration) if duration is not None else OVERRIDE_DURATION_DEFAULT_MIN,
        )
    return OverrideEndSpec(policy_type)


# --- The manager -----------------------------------------------------------------------


class OverrideManager:
    """Override lifecycle over the Store ``overrides`` map; implements ``OverrideApi``."""

    def __init__(
        self,
        get_data: DataSource,
        clock: Clock,
        schedules: ScheduleLookup,
        *,
        save: Callable[[], None] | None = None,
        range_provider: Callable[[str], tuple[float, float] | None] | None = None,
    ) -> None:
        """Create the manager (see the module docstring for the arguments)."""
        self._get_data = get_data
        self._clock = clock
        self._schedules = schedules
        self._save = save or (lambda: None)
        self._range_provider = range_provider
        self._listeners: list[OverrideListener] = []

    @classmethod
    def from_runtime(
        cls,
        runtime: HeatwiseRuntime,
        clock: Clock,
        schedules: ScheduleLookup,
        *,
        range_provider: Callable[[str], tuple[float, float] | None] | None = None,
    ) -> OverrideManager:
        """Create a manager over ``runtime.data`` saving via the runtime (delayed)."""
        return cls(
            lambda: runtime.data,
            clock,
            schedules,
            save=runtime.async_schedule_save,
            range_provider=range_provider,
        )

    @classmethod
    def from_data(
        cls,
        data: StoreData,
        clock: Clock,
        schedules: ScheduleLookup,
        *,
        save: Callable[[], None] | None = None,
        range_provider: Callable[[str], tuple[float, float] | None] | None = None,
    ) -> OverrideManager:
        """Create a manager over a fixed Store data object."""
        return cls(
            lambda: data,
            clock,
            schedules,
            save=save,
            range_provider=range_provider,
        )

    # --- Listeners -----------------------------------------------------------------

    def add_listener(self, callback: OverrideListener) -> Callable[[], None]:
        """Register a change listener; return a function that removes it."""
        self._listeners.append(callback)

        def _remove() -> None:
            if callback in self._listeners:
                self._listeners.remove(callback)

        return _remove

    def _notify(self, change: OverrideChange) -> None:
        for listener in list(self._listeners):
            try:
                listener(change)
            except Exception:
                _LOGGER.exception(
                    "Override listener failed for room %s", change.room_id
                )

    # --- Store access --------------------------------------------------------------

    def _overrides(self) -> dict[str, Override]:
        return self._get_data()["overrides"]

    def _active_room(self, room_id: str) -> Room:
        room = self._get_data()["rooms"].get(room_id)
        if room is None or room.get("deleted_at") is not None:
            raise RoomNotFoundError(room_id)
        if not room["enabled"]:
            raise RoomDisabledError(room_id)
        return room

    @staticmethod
    def _expired(override: Override, at: datetime) -> bool:
        ends_at = override["end"]["ends_at"]
        return ends_at is not None and from_utc_iso(ends_at) <= at

    # --- OverrideApi: queries ------------------------------------------------------

    def get_active(self, room_id: str, at: datetime | None = None) -> Override | None:
        """Return the room's override unless its ``ends_at`` has passed at ``at``."""
        override = self._overrides().get(room_id)
        if override is None:
            return None
        if self._expired(override, at or self._clock.now()):
            return None
        return override

    def active_overrides(self, at: datetime | None = None) -> dict[str, Override]:
        """Return every non-expired override by room id."""
        at = at or self._clock.now()
        return {
            room_id: override
            for room_id, override in self._overrides().items()
            if not self._expired(override, at)
        }

    def next_expiry(self) -> datetime | None:
        """Return the earliest ``ends_at`` of any override (for the expiry timer)."""
        ends = [
            from_utc_iso(o["end"]["ends_at"])
            for o in self._overrides().values()
            if o["end"]["ends_at"] is not None
        ]
        return min(ends) if ends else None

    # --- OverrideApi: create -------------------------------------------------------

    def create(self, request: OverrideRequest) -> Override:
        """Create or replace the room's override (09 § Rules for creating overrides).

        Raises :class:`RoomNotFoundError`, :class:`RoomDisabledError`,
        :class:`InvalidTargetError` (OV-3) or :class:`InvalidEndError` (FR-240).
        OV-1: an app/entity override is created even when equal to the schedule.
        """
        data = self._get_data()
        room = self._active_room(request.room_id)
        general = data["settings"]["general"]
        source = OverrideSource(request.source)
        sub_source = self._normalise_sub_source(source, request.sub_source)
        target = self._prepare_target(source, request.target, request.room_id)
        end = resolve_end_spec(
            room.get("override_policy"), general, source, request.end
        )

        now = self._clock.now()
        ends_at = self._compute_end(request.room_id, end, now)
        override: Override = {
            "room_id": request.room_id,
            "source": source.value,  # type: ignore[typeddict-item]
            "sub_source": sub_source.value if sub_source else None,  # type: ignore[typeddict-item]
            "target": target,
            "end": {
                "type": end.type.value,  # type: ignore[typeddict-item]
                "ends_at": to_utc_iso(ends_at) if ends_at else None,
            },
            "created_at": to_utc_iso(now),
            "created_by_user_id": request.created_by_user_id,
            "context_id": request.context_id,
            "origin_zone": request.origin_zone,
            "suppresses_window_episode": request.suppresses_window_episode,
        }
        previous = self._overrides().get(request.room_id)
        self._overrides()[request.room_id] = override
        self._save()

        if source == OverrideSource.RECONCILED:
            write_reason, user_initiated, exclude = None, False, None
        elif source == OverrideSource.EXTERNAL:
            write_reason = WriteReason.OVERRIDE_PROPAGATE
            user_initiated, exclude = False, request.origin_zone
        else:
            write_reason, user_initiated, exclude = WriteReason.OVERRIDE, True, None
        self._notify(
            OverrideChange(
                room_id=request.room_id,
                kind=(
                    OverrideChangeKind.REPLACED
                    if previous is not None
                    else OverrideChangeKind.CREATED
                ),
                previous=previous,
                current=override,
                write_reason=write_reason,
                user_initiated=user_initiated,
                exclude_zone=exclude,
                context_id=request.context_id,
            )
        )
        return override

    def start_boost(
        self,
        room_id: str,
        *,
        created_by_user_id: str | None = None,
        context_id: str | None = None,
    ) -> Override:
        """Start (or restart) a boost: ``general.boost_temp`` for ``boost_duration_min``.

        FR-215: replaces any override; the replaced one does not come back.
        """
        general = self._get_data()["settings"]["general"]
        return self.create(
            OverrideRequest(
                room_id=room_id,
                source=OverrideSource.BOOST,
                target=float(general["boost_temp"]),
                created_by_user_id=created_by_user_id,
                context_id=context_id,
            )
        )

    @staticmethod
    def _normalise_sub_source(
        source: OverrideSource, sub_source: OverrideSubSource | None
    ) -> OverrideSubSource | None:
        if source == OverrideSource.EXTERNAL:
            sub = OverrideSubSource(sub_source or OverrideSubSource.DEVICE)
            if sub not in EXTERNAL_SUB_SOURCES:
                raise InvalidEndError(f"sub_source {sub.value!r} invalid for external")
            return sub
        if source == OverrideSource.RECONCILED:
            if sub_source is None or OverrideSubSource(sub_source) not in (
                RECONCILED_SUB_SOURCES
            ):
                raise InvalidEndError(
                    "reconciled override needs a reconcile sub_source"
                )
            return OverrideSubSource(sub_source)
        return None  # app, entity, boost carry no sub_source

    def _prepare_target(
        self, source: OverrideSource, target: Target, room_id: str
    ) -> Target:
        """Validate (app/entity/boost, OV-3) or round (external/reconciled) a target."""
        if source in (OverrideSource.EXTERNAL, OverrideSource.RECONCILED):
            if target == OFF:
                return OFF
            if (
                isinstance(target, bool)
                or not isinstance(target, int | float)
                or not math.isfinite(target)
            ):
                raise InvalidTargetError(str(target))
            return round(float(target), 1)  # observed value, 0.1 °C (OV-3)
        general = self._get_data()["settings"]["general"]
        temp_min, temp_max = float(general["temp_min"]), float(general["temp_max"])
        # Boost: only the step and settings-range sanity bounds. The room (zone) range
        # is not applied: 09 § Boost says the zone clamp lowers the boost target at
        # write time, so a boost_temp above a zone maximum is valid here.
        provider = None if source == OverrideSource.BOOST else self._range_provider
        if provider is not None:
            room_range = provider(room_id)
            if room_range is not None:
                temp_min, temp_max = (
                    max(temp_min, room_range[0]),
                    min(temp_max, room_range[1]),
                )
        if not is_valid_target(target, temp_min, temp_max):
            raise InvalidTargetError(str(target))
        return target if target == OFF else float(target)

    def _compute_end(
        self, room_id: str, end: OverrideEndSpec, now: datetime
    ) -> datetime | None:
        """Return the absolute ``ends_at`` (OV-4), or ``None`` for ``until_resumed``."""
        if end.type == OverridePolicyType.UNTIL_RESUMED:
            return None
        if end.type == OverridePolicyType.FIXED_DURATION:
            assert end.duration_min is not None
            return now + timedelta(minutes=end.duration_min)  # real elapsed time
        return self._next_block_end(room_id, now)

    def _next_block_end(self, room_id: str, now: datetime) -> datetime:
        """``until_next_block``: next target-changing boundary, else next local midnight."""
        change = self._schedules.next_target_change(room_id, now, ScheduleKind.ROOM)
        if change is not None:
            return change.at
        return next_local_midnight(now, self._clock.time_zone)

    # --- OverrideApi: ending overrides ---------------------------------------------

    def _remove(
        self,
        room_id: str,
        kind: OverrideChangeKind,
        write_reason: WriteReason | None,
        *,
        user_initiated: bool = False,
    ) -> bool:
        previous = self._overrides().pop(room_id, None)
        if previous is None:
            return False
        self._save()
        self._notify(
            OverrideChange(
                room_id=room_id,
                kind=kind,
                previous=previous,
                current=None,
                write_reason=write_reason,
                user_initiated=user_initiated,
            )
        )
        return True

    def resume(self, room_id: str) -> bool:
        """Delete the room's override (FR-214); False (a no-op) when there is none."""
        return self._remove(
            room_id,
            OverrideChangeKind.RESUMED,
            WriteReason.RESUME,
            user_initiated=True,
        )

    def resume_all(self) -> list[str]:
        """Resume every room that has an override; return their room ids."""
        return [r for r in list(self._overrides()) if self.resume(r)]

    def expire_due(self, at: datetime | None = None) -> list[str]:
        """Remove overrides whose ``ends_at`` has been reached; return their rooms.

        The coordinator calls this from a timer planned for :meth:`next_expiry`. The
        notification asks for a ``transition`` write so the room returns to *E*.
        """
        at = at or self._clock.now()
        due = [r for r, o in self._overrides().items() if self._expired(o, at)]
        return [
            r
            for r in due
            if self._remove(r, OverrideChangeKind.EXPIRED, WriteReason.TRANSITION)
        ]

    def discard_for_room(self, room_id: str) -> bool:
        """Drop the room's override without a write (room deleted/disabled, end 6)."""
        return self._remove(room_id, OverrideChangeKind.DISCARDED, None)

    def clear_for_mode_change(self, old: GlobalMode, new: GlobalMode) -> list[str]:
        """Apply 09 § Global mode transitions and overrides (FR-217).

        * any -> Off: clear all overrides (no change when already Off);
        * Home -> Away: clear ``until_next_block``/``fixed_duration`` overrides and
          boosts, keep ``until_resumed``;
        * every other transition (Away -> Home, Off -> Home/Away): keep overrides.

        Each cleared room is notified with ``write_reason = mode_change``; the
        coordinator recomputes *E* for every room after a mode change anyway.
        """
        old, new = GlobalMode(old), GlobalMode(new)
        if new == GlobalMode.OFF and old != GlobalMode.OFF:
            doomed = list(self._overrides())
        elif old == GlobalMode.HOME and new == GlobalMode.AWAY:
            doomed = [
                room_id
                for room_id, override in self._overrides().items()
                if override["source"] == OverrideSource.BOOST.value
                or override["end"]["type"]
                in (
                    OverridePolicyType.UNTIL_NEXT_BLOCK.value,
                    OverridePolicyType.FIXED_DURATION.value,
                )
            ]
        else:
            return []
        return [
            r
            for r in doomed
            if self._remove(r, OverrideChangeKind.CLEARED, WriteReason.MODE_CHANGE)
        ]

    # --- OverrideApi: schedule edits and restart -----------------------------------

    def recompute_ends(self, room_id: str) -> Override | None:
        """Recompute ``ends_at`` of an ``until_next_block`` override (FR-207).

        New end = next target-changing boundary of the edited schedule (else the next
        local midnight), but never earlier than now + 1 min. Returns the updated
        override, or ``None`` when there is none or its end does not depend on the
        schedule. No write follows (the target did not change).
        """
        override = self._overrides().get(room_id)
        if (
            override is None
            or override["end"]["type"] != OverridePolicyType.UNTIL_NEXT_BLOCK.value
        ):
            return None
        now = self._clock.now()
        new_end = max(self._next_block_end(room_id, now), now + MIN_RECOMPUTE_LEAD)
        previous = override
        updated: Override = {
            **override,
            "end": {"type": override["end"]["type"], "ends_at": to_utc_iso(new_end)},
        }
        self._overrides()[room_id] = updated
        self._save()
        self._notify(
            OverrideChange(
                room_id=room_id,
                kind=OverrideChangeKind.RECOMPUTED,
                previous=previous,
                current=updated,
            )
        )
        return updated

    def restore_persisted(self) -> list[str]:
        """Discard persisted overrides that expired while HA was down (FR-213).

        Run on load before reconciliation; the others are kept with their absolute
        ``ends_at``. Returns the rooms whose override was discarded.
        """
        now = self._clock.now()
        stale = [r for r, o in self._overrides().items() if self._expired(o, now)]
        return [r for r in stale if self._remove(r, OverrideChangeKind.DISCARDED, None)]
