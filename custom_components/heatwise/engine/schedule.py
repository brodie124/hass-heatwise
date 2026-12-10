"""Schedule lookup (09 § Schedule model, § Scheduled target lookup). Pure, clock-injected.

Implements :class:`~custom_components.heatwise.engine.types.ScheduleLookup` over the Store
``rooms`` / ``schedules`` maps. Nothing here calls a service, writes a zone, listens to an
event or touches the Store (the helpers that *return* changed schedules are pure and
leave the Store write to the WebSocket layer).

Requirements: FR-201 (weekly schedule), FR-203 (Off blocks), FR-204 (local wall-clock
starts, DST rules), FR-205 (copy days), FR-206 (revision), FR-212 (next target-changing
boundary), FR-226/FR-224 (fallback schedule lookup for the TF recognizer).

Public constructors (for the coordinator)
-----------------------------------------
``ScheduleBook.from_runtime(runtime, clock)``
    Reads ``runtime.data`` on every call, so a Store object that is replaced in place
    (import) is followed.
``ScheduleBook.from_data(data, clock)``
    For a fixed ``StoreData`` object (tests).
``ScheduleBook(get_data, clock)``
    ``get_data`` is any ``Callable[[], StoreData]``.

Module-level pure helpers (no Store, no clock)
----------------------------------------------
``resolve_local(naive, tz)``
    DST-aware conversion of a local wall-clock time to a UTC instant (see below).
``next_local_midnight(instant, tz)``
    The next local 00:00 after ``instant`` (used as the cap of ``until_next_block``).
``copy_days(days, from_day, to_days)``
    Atomic copy-days semantics (09 § Copy to other days).
``copied_schedule(schedule, from_day, to_days, *, updated_at, updated_by_user_id)``
    The whole Store schedule object with the copy applied and ``revision`` bumped once.
``revision_matches(current_revision, expected_revision)``
    The ``expected_revision`` check of 04 § Conventions (the WS layer answers
    ``revision_conflict`` itself; this only keeps the comparison in one place).
``off_uses_frost_setpoint(settings, profile)``
    The 09 § Terms "effective Off representation" decision (frost setpoint vs
    ``hvac_mode: off``), for callers that need to know how an Off block will be written.

DST rules (09 § Time zone and DST)
----------------------------------
A block start is a local wall-clock time; its **instant** is computed per local date:

* *Spring forward*: a start inside the skipped hour takes effect at the first valid
  instant after the gap. When several starts fall in the gap they collapse onto that
  instant and only the **last** block's target applies there.
* *Fall back*: a start inside the repeated hour is the instant of its **first**
  occurrence (``fold = 0``) and fires once.

All lookups work on these instants (not on the time of day), so a lookup always agrees
with the timer the coordinator plans for the same boundary.
"""

from __future__ import annotations

from collections.abc import Callable, Collection
import copy
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import TYPE_CHECKING, Any

from ..const import (
    OFF,
    WEEKDAYS,
    LeaseMode,
    OffStrategy,
    ScheduleKind,
    ZoneProfile,
)
from ..models import Days, Room, Schedule, StoreData, Target
from ..validation import parse_hhmm
from .types import Clock, ScheduledChange

if TYPE_CHECKING:
    from ..runtime import HeatwiseRuntime

__all__ = [
    "LOOKAHEAD",
    "DataSource",
    "ScheduleBook",
    "copied_schedule",
    "copy_days",
    "next_local_midnight",
    "off_uses_frost_setpoint",
    "resolve_local",
    "revision_matches",
    "same_target",
]

# 09 next_target_change: "up to 7 days ahead".
LOOKAHEAD = timedelta(days=7)

# A source of the live Store data object (so a replaced object is followed).
type DataSource = Callable[[], StoreData]


# --- Pure helpers ----------------------------------------------------------------------


def same_target(a: Target | None, b: Target | None) -> bool:
    """Return True when two targets are equal (``"off"`` equals ``"off"``; 20 == 20.0)."""
    if a is None or b is None:
        return a is b
    if OFF in (a, b):
        return a == b
    return float(a) == float(b)


def resolve_local(naive: datetime, tz: tzinfo) -> datetime:
    """Convert a naive local wall-clock time to an aware UTC instant (DST rules of 09).

    * existing time -> its instant; a time that occurs twice (fall back) -> the first
      occurrence (``fold = 0``);
    * a time inside the spring-forward gap -> the first valid instant after the gap.
    """
    instant = naive.replace(tzinfo=tz, fold=0).astimezone(UTC)
    back = instant.astimezone(tz)
    if back.replace(tzinfo=None) == naive:
        return instant
    # Non-existent local time: ``instant`` lies after the transition (fold=0 uses the
    # pre-transition offset) and a day earlier lies before it. Find the first instant
    # with the new offset by bisection (works for any tzinfo, one transition per day).
    offset_after = back.utcoffset()
    low = instant - timedelta(days=1)  # old offset
    high = instant  # new offset
    while (high - low) > timedelta(seconds=1):
        mid = low + timedelta(seconds=int((high - low).total_seconds()) // 2)
        if mid.astimezone(tz).utcoffset() == offset_after:
            high = mid
        else:
            low = mid
    return high


def next_local_midnight(instant: datetime, tz: tzinfo) -> datetime:
    """Return the instant of the next local 00:00 strictly after ``instant``."""
    local = instant.astimezone(tz)
    tomorrow = datetime.combine(local.date() + timedelta(days=1), time(0, 0))
    return resolve_local(tomorrow, tz)


def _day_boundaries(
    days: Days, day: date, tz: tzinfo
) -> list[tuple[datetime, tuple[Target, bool]]]:
    """Return the block starts of local date ``day`` as sorted ``(instant, block)``.

    ``block`` is ``(target, respect_presence)``; a missing flag means ``True``.
    """
    blocks = days.get(WEEKDAYS[day.weekday()]) or []
    result: dict[datetime, tuple[Target, bool]] = {}
    for block in blocks:
        minutes = parse_hhmm(block.get("start"))
        if minutes is None:
            continue
        naive = datetime.combine(day, time(minutes // 60, minutes % 60))
        # A later block that maps to the same instant (spring-forward gap) wins.
        result[resolve_local(naive, tz)] = (
            block["target"],
            block.get("respect_presence", True) is not False,
        )
    return sorted(result.items())


def _boundaries(
    days: Days, first: date, last: date, tz: tzinfo
) -> list[tuple[datetime, tuple[Target, bool]]]:
    """Return the boundaries of local dates ``first`` .. ``last`` (inclusive), sorted."""
    out: list[tuple[datetime, tuple[Target, bool]]] = []
    current = first
    while current <= last:
        out.extend(_day_boundaries(days, current, tz))
        current += timedelta(days=1)
    out.sort(key=lambda item: item[0])
    return out


# --- Copy days (09 § Copy to other days) -----------------------------------------------


def copy_days(days: Days, from_day: str, to_days: Collection[str]) -> Days:
    """Return a new week where each of ``to_days`` is an exact copy of ``from_day``.

    09 § Copy to other days: replaces each target day's block list with a copy of the
    source day's list; no merge; atomic (the input is never modified, and an invalid
    argument raises before anything is returned). Copying a day onto itself is a no-op
    for that day.

    Raises ``ValueError`` for an unknown day key or a missing source day; the WebSocket
    layer maps that to ``invalid_format``.
    """
    if from_day not in WEEKDAYS:
        raise ValueError(f"unknown source day {from_day!r}")
    source = days.get(from_day)
    if not isinstance(source, list):
        raise ValueError(f"source day {from_day!r} has no block list")
    unknown = [d for d in to_days if d not in WEEKDAYS]
    if unknown:
        raise ValueError(f"unknown target day(s) {unknown!r}")
    result: Days = copy.deepcopy(days)
    for day in to_days:
        if day == from_day:
            continue
        result[day] = copy.deepcopy(source)
    return result


def revision_matches(current_revision: int, expected_revision: int | None) -> bool:
    """Return True when the optional ``expected_revision`` agrees (04 § Conventions).

    ``None`` means "no check". A mismatch must be answered with ``revision_conflict``
    carrying the current object (done by the WebSocket layer).
    """
    return expected_revision is None or expected_revision == current_revision


def copied_schedule(
    schedule: Schedule,
    from_day: str,
    to_days: Collection[str],
    *,
    updated_at: str,
    updated_by_user_id: str | None = None,
) -> Schedule:
    """Return ``schedule`` with copy-days applied and ``revision`` bumped **once**.

    Equivalent to a ``schedules/set`` with the copied week (09 § Copy to other days).
    Pure: the caller stores the result and persists it. Raises like :func:`copy_days`.
    """
    new_days = copy_days(schedule["days"], from_day, to_days)
    updated = copy.deepcopy(schedule)
    updated["days"] = new_days
    updated["revision"] = schedule["revision"] + 1
    updated["updated_at"] = updated_at
    updated["updated_by_user_id"] = updated_by_user_id
    return updated


# --- Off representation (09 § Terms and notation) --------------------------------------


def off_uses_frost_setpoint(settings: Any, profile: ZoneProfile | str) -> bool:
    """Return True when an Off target is written as a frost setpoint for this zone.

    09 § Terms: frost setpoint when ``general.off_strategy = frost_setpoint``, or when
    ``lease.mode = renew_nudge`` and the zone profile is ``tado_homekit`` (an Off cannot
    be nudged); otherwise ``hvac_mode: off``. ``settings`` is the Store ``settings``
    object. The write itself belongs to the writer; this is the shared decision.
    """
    general = settings.get("general", {})
    lease = settings.get("lease", {})
    if general.get("off_strategy") == OffStrategy.FROST_SETPOINT.value:
        return True
    return (
        lease.get("mode") == LeaseMode.RENEW_NUDGE.value
        and str(profile) == ZoneProfile.TADO_HOMEKIT.value
    )


# --- The lookup ------------------------------------------------------------------------


class ScheduleBook:
    """Schedule queries over the Store data; implements ``ScheduleLookup``."""

    def __init__(self, get_data: DataSource, clock: Clock) -> None:
        """Create a lookup reading the Store through ``get_data``."""
        self._get_data = get_data
        self._clock = clock

    @classmethod
    def from_data(cls, data: StoreData, clock: Clock) -> ScheduleBook:
        """Create a lookup over a fixed Store data object."""
        return cls(lambda: data, clock)

    @classmethod
    def from_runtime(cls, runtime: HeatwiseRuntime, clock: Clock) -> ScheduleBook:
        """Create a lookup that follows ``runtime.data``."""
        return cls(lambda: runtime.data, clock)

    # --- Store access --------------------------------------------------------------

    def room(self, room_id: str) -> Room | None:
        """Return the active room or ``None`` (unknown or archived)."""
        room = self._get_data()["rooms"].get(room_id)
        if room is None or room.get("deleted_at") is not None:
            return None
        return room

    def schedule(
        self, room_id: str, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> Schedule | None:
        """Return the room's schedule of ``kind``, or ``None`` when there is none."""
        room = self.room(room_id)
        if room is None:
            return None
        schedule_id = (
            room["schedule_id"]
            if kind == ScheduleKind.ROOM
            else room.get("fallback_schedule_id")
        )
        if schedule_id is None:
            return None
        schedule = self._get_data()["schedules"].get(schedule_id)
        if schedule is None or schedule.get("deleted_at") is not None:
            return None
        return schedule

    # --- ScheduleLookup ------------------------------------------------------------

    def scheduled_block(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> tuple[Target, bool] | None:
        """Return ``(target, respect_presence)`` of the block running at ``at``.

        The last block whose start instant is <= ``at``; ``None`` when the room has
        no schedule of that kind. A missing ``respect_presence`` reads as ``True``.
        """
        schedule = self.schedule(room_id, kind)
        if schedule is None:
            return None
        tz = self._clock.time_zone
        local_date = self._clock.to_local(at).date()
        bounds = _boundaries(
            schedule["days"], local_date - timedelta(days=1), local_date, tz
        )
        current: tuple[Target, bool] | None = None
        for instant, block in bounds:
            if instant > at:
                break
            current = block
        if current is None and bounds:  # cannot happen for a valid schedule (SCH-2)
            current = bounds[0][1]
        return current

    def scheduled_target(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> Target | None:
        """Return the target of the last block whose start instant is <= ``at``."""
        block = self.scheduled_block(room_id, at, kind)
        return None if block is None else block[0]

    def respects_presence(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> bool:
        """Return the active block's ``respect_presence`` (``True`` when unknown)."""
        block = self.scheduled_block(room_id, at, kind)
        return True if block is None else block[1]

    def next_target_change(
        self,
        room_id: str,
        at: datetime,
        kind: ScheduleKind = ScheduleKind.ROOM,
        *,
        presence_aware: bool = False,
    ) -> ScheduledChange | None:
        """Return the next boundary after ``at`` (<= 7 days) with a different target.

        With ``presence_aware`` a boundary where only ``respect_presence`` differs
        also counts (the effective target can change there while Away). The default
        keeps "until next block" semantics target-only (09 SCH-7).
        """
        schedule = self.schedule(room_id, kind)
        if schedule is None:
            return None
        current = self.scheduled_block(room_id, at, kind)
        if current is None:
            return None
        tz = self._clock.time_zone
        local_date = self._clock.to_local(at).date()
        horizon = at + LOOKAHEAD
        for instant, (target, respects) in _boundaries(
            schedule["days"], local_date, local_date + timedelta(days=8), tz
        ):
            if instant <= at:
                continue
            if instant > horizon:
                break
            if not same_target(target, current[0]) or (
                presence_aware and respects != current[1]
            ):
                return ScheduledChange(at=instant, target=target)
        return None

    def boundary_within(
        self,
        room_id: str,
        at: datetime,
        tolerance_s: float,
        kind: ScheduleKind = ScheduleKind.ROOM,
    ) -> bool:
        """Return True when any block start lies within +-``tolerance_s`` of ``at``."""
        schedule = self.schedule(room_id, kind)
        if schedule is None:
            return False
        tz = self._clock.time_zone
        local_date = self._clock.to_local(at).date()
        tolerance = timedelta(seconds=tolerance_s)
        return any(
            abs(instant - at) <= tolerance
            for instant, _ in _boundaries(
                schedule["days"],
                local_date - timedelta(days=1),
                local_date + timedelta(days=1),
                tz,
            )
        )

    # --- Extras (not in the Protocol) ----------------------------------------------

    def next_boundary(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> datetime | None:
        """Return the instant of the next block start after ``at`` (any boundary).

        For timer planning that wants every boundary (FR-204: "planned per boundary");
        writes follow only target-changing ones (:meth:`next_target_change`).
        """
        schedule = self.schedule(room_id, kind)
        if schedule is None:
            return None
        tz = self._clock.time_zone
        local_date = self._clock.to_local(at).date()
        for instant, _ in _boundaries(
            schedule["days"], local_date, local_date + timedelta(days=8), tz
        ):
            if instant > at:
                return instant
        return None

    def block_start(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> datetime | None:
        """Return the start instant of the block running at ``at`` (not merged)."""
        schedule = self.schedule(room_id, kind)
        if schedule is None:
            return None
        tz = self._clock.time_zone
        local_date = self._clock.to_local(at).date()
        start: datetime | None = None
        for instant, _ in _boundaries(
            schedule["days"], local_date - timedelta(days=1), local_date, tz
        ):
            if instant > at:
                break
            start = instant
        return start

    def next_midnight(self, at: datetime) -> datetime:
        """Return the next local midnight after ``at`` in HA's time zone."""
        return next_local_midnight(at, self._clock.time_zone)
