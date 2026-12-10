"""Shared engine types and Protocols (definitions only, no implementation).

Wave-2 implementation split:

* **p4** implements :class:`ScheduleLookup`, :class:`TargetEngine` and
  :class:`OverrideApi`.
* **p5** implements :class:`ZoneWriter` (write sequence, queue, lease, classifier,
  reconciliation) and *consumes* the p4 Protocols.

Both packages import only from this module (and ``const``/``models``), so they can be
built in parallel. Every Protocol cites the 09 section it models; 09 is normative.

Conventions
-----------
* Temperatures are °C ("°F" conversion belongs to the WebSocket layer). A *target* is
  a float or the string ``"off"`` (``const.OFF``); see :data:`Target`.
* Instants are timezone-aware :class:`datetime.datetime` objects; implementations
  convert to HA-local wall-clock time only inside the schedule lookup (09 Time zone
  and DST). Store timestamps are ISO strings (``store.to_utc_iso``/``from_utc_iso``).
* All Protocol methods are synchronous and must be called from the event loop unless
  declared ``async``. Triggering a write never blocks: it queues work on the writer.
* Room and zone identity: ``room_id`` is the room UUID string; a zone is identified
  by its climate ``entity_id``.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import datetime, tzinfo
from enum import StrEnum
from typing import TYPE_CHECKING, Protocol, runtime_checkable

from ..const import (
    OFF,
    GlobalMode,
    HvacCmdMode,
    OverridePolicyType,
    OverrideSource,
    OverrideSubSource,
    Reason,
    ScheduleKind,
    WriteReason,
    ZoneProfile,
    ZoneWriteState,
)
from ..models import LastCmd, Override, Target, ZoneState
from ..store import from_utc_iso, to_utc_iso

if TYPE_CHECKING:
    from homeassistant.core import Context

__all__ = [
    "OFF",
    "Clock",
    "EffectiveTarget",
    "LastCommand",
    "OverrideApi",
    "OverrideEndSpec",
    "OverrideRequest",
    "ReconcileTrigger",
    "Reconciler",
    "RoomLifecycle",
    "ScheduleLookup",
    "ScheduledChange",
    "Target",
    "TargetEngine",
    "TargetRule",
    "ZoneCommand",
    "ZoneRuntimeState",
    "ZoneWriter",
]


# --- Clock ----------------------------------------------------------------------------------


@runtime_checkable
class Clock(Protocol):
    """Injectable clock so the engine is testable without freezing real time.

    Every engine component takes a ``Clock`` instead of calling
    ``dt_util.utcnow()``. Production code uses an adapter over Home Assistant's
    clock; tests use ``tests.harness.FakeClock``. Timers still go through HA's
    ``async_track_point_in_time`` (09 Time zone and DST); the clock only answers
    "what time is it".
    """

    def now(self) -> datetime:
        """Return the current instant as an aware UTC datetime."""

    @property
    def time_zone(self) -> tzinfo:
        """Return HA's configured time zone (``dt_util.get_default_time_zone()``)."""

    def to_local(self, instant: datetime) -> datetime:
        """Convert an aware instant to HA-local wall-clock time (DST aware)."""


# --- Effective target (09 Effective target computation) ------------------------------------


class TargetRule(StrEnum):
    """The rows of 09 § Precedence, usable as ``exclude_rules`` of the target engine."""

    DISABLED = "disabled"  # row 0
    WINDOW = "window"  # row 1 (P3)
    OVERRIDE = "override"  # row 2
    GLOBAL_OFF = "global_off"  # row 3
    AWAY = "away"  # row 4 (P2)
    PREHEAT = "preheat"  # row 5 (P3)
    SCHEDULE = "schedule"  # row 6 (cannot be excluded)


@dataclass(frozen=True, slots=True)
class EffectiveTarget:
    """The effective target *E* of a room plus why (09 Effective target computation).

    ``target`` is a number in °C, ``"off"`` (Off), or ``None`` when there is no target
    (room disabled: no writes, reason ``disabled``). The frost floor
    (``general.frost_protection_temp``) has already been applied and, when it raised
    the value, ``reason`` is ``Reason.FROST_FLOOR``. The per-zone clamp is **not**
    applied here (that is write-time value preparation, 09 Value preparation) so *E* is
    identical for every zone of the room (P13).
    """

    target: Target | None
    reason: Reason

    @property
    def is_off(self) -> bool:
        """Return True when the target is Off."""
        return self.target == OFF

    @property
    def is_numeric(self) -> bool:
        """Return True when the target is a number in °C."""
        return self.target is not None and self.target != OFF


@dataclass(frozen=True, slots=True)
class ScheduledChange:
    """A target-changing schedule boundary (09 Scheduled target lookup)."""

    at: datetime
    target: Target


@runtime_checkable
class ScheduleLookup(Protocol):
    """Schedule queries (09 § Schedule model, § Scheduled target lookup). p4 implements.

    All methods take the *room* id and a schedule ``kind``: ``ScheduleKind.ROOM`` is
    the room's executed schedule, ``ScheduleKind.FALLBACK`` the recorded Tado
    fallback schedule (never executed; used by the TF recognizer and the mirror).
    Block starts are local wall-clock times; boundaries are converted to instants with
    the DST rules of 09 (spring-forward: only the last boundary in the gap applies at
    the first valid instant; fall-back: fires once at ``fold = 0``).
    """

    def scheduled_target(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> Target | None:
        """Return the target of the last block whose start is <= ``at`` (local time).

        09 ``scheduled_target(room, t)``. Returns ``None`` when the room has no
        schedule of that kind (an unset fallback, or an unknown/archived room).
        """

    def respects_presence(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> bool:
        """Return the active block's ``respect_presence`` flag (missing = ``True``).

        ``False`` makes the Away row of the effective target skip that block.
        """

    def next_target_change(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> ScheduledChange | None:
        """Return the next boundary after ``at`` whose target differs from the current.

        09 ``next_target_change(room, t)``: looks up to 7 days ahead and returns
        ``None`` when the schedule is constant for a week or absent. Adjacent blocks
        with the same target are one block (SCH-7), so only target-changing
        boundaries count ("until next block" semantics).
        """

    def boundary_within(
        self,
        room_id: str,
        at: datetime,
        tolerance_s: float,
        kind: ScheduleKind = ScheduleKind.ROOM,
    ) -> bool:
        """Return True when a block boundary lies within +-``tolerance_s`` of ``at``.

        Needed by the Tado fallback recognizer (09 § Tado-originated changes, rule
        TF-2: "within +-5 min of a fallback-schedule boundary"). Any block start of
        the schedule of that ``kind`` counts, including midnight (the day's first
        block), matching how Tado applies its own blocks.
        """


@runtime_checkable
class TargetEngine(Protocol):
    """Effective-target computation (09 § Effective target computation). p4 implements."""

    def effective_target(
        self,
        room_id: str,
        at: datetime | None = None,
        *,
        exclude_rules: Collection[TargetRule] = (),
    ) -> EffectiveTarget:
        """Return the effective target *E* of a room at ``at`` (default: now).

        Applies the first matching row of 09 § Precedence, then the frost floor.
        ``exclude_rules`` skips the named rows as if their condition were false; the
        reconciliation start-up procedure needs ``E0 = effective_target(room, now,
        exclude_rules={TargetRule.WINDOW})`` ("E0 ignoring the window rule", 09 §
        Startup procedure, WIN-8). ``TargetRule.SCHEDULE`` and ``TargetRule.DISABLED``
        cannot be excluded. Expired overrides are ignored (removed by the override
        API, not by this query).
        """


# --- Overrides (09 Override semantics, Override policies) ----------------------------------


@dataclass(frozen=True, slots=True)
class OverrideEndSpec:
    """A per-change end condition (04 ``heatwise/rooms/override/set`` ``end``).

    ``duration_min`` is 5-720 and required for ``fixed_duration``.
    """

    type: OverridePolicyType
    duration_min: int | None = None


@dataclass(frozen=True, slots=True)
class OverrideRequest:
    """Input of :meth:`OverrideApi.create` (09 § Sources and labels).

    ``target`` follows the schedule rules for ``app``/``entity``/``boost`` (0.5 °C step
    within the room range, or ``"off"``; invalid -> ``invalid_target``, OV-3);
    ``external``/``reconciled`` store the observed value rounded to 0.1 °C.
    ``end`` is the per-change end (only ``app`` may send one); when ``None`` the end
    comes from the room policy (``app``/``entity``/``external``), from
    ``general.boost_duration_min`` (``boost``, ``fixed_duration``) or is
    ``until_next_block`` (``reconciled``) (09 § End conditions, § Override policies).
    """

    room_id: str
    source: OverrideSource
    target: Target
    sub_source: OverrideSubSource | None = None
    end: OverrideEndSpec | None = None
    created_by_user_id: str | None = None
    context_id: str | None = None
    origin_zone: str | None = None
    suppresses_window_episode: bool = False


@runtime_checkable
class OverrideApi(Protocol):
    """Override lifecycle (09 § Override semantics, § Override policies). p4 implements.

    A room has at most one override; a new one replaces the old (including an external
    change during an override or boost). Overrides are persisted in the Store
    ``overrides`` map and survive restarts. Mutations update the Store (delayed save),
    bump nothing but the override itself, notify listeners (``room_state`` fan-out) and
    request the resulting write from the :class:`ZoneWriter` (reason ``override``,
    ``resume``, ``mode_change`` ...). They never call climate services themselves.
    """

    def get_active(self, room_id: str, at: datetime | None = None) -> Override | None:
        """Return the room's active override (Store shape) or ``None``.

        An override whose ``end.ends_at`` has passed at ``at`` is not active.
        """

    def create(self, request: OverrideRequest) -> Override:
        """Create or replace the room's override and return the stored object.

        Rules (09 § Rules for creating overrides): OV-1 an app/entity override is always
        created even when equal to the scheduled target; OV-3 target validation; OV-4
        ``ends_at`` is computed immediately as an absolute instant (``until_next_block``
        = next target-changing boundary, else the next local midnight; ``fixed_duration``
        = creation + duration in real elapsed time; ``until_resumed`` = null). A boost
        replaces any override and its end does not restore the replaced one (09 §
        Boost). Writes to the room's zones are requested with the matching
        :class:`~custom_components.heatwise.const.WriteReason` (propagation to sibling
        zones: ``override_propagate``).
        """

    def resume(self, room_id: str) -> bool:
        """Delete the room's override and recompute *E* (09 § Resume).

        Returns True if an override existed. Resume without an override is a no-op that
        succeeds (returns False). If *E* differs from the zones' last command the writer
        is asked to write at once (reason ``resume``).
        """

    def resume_all(self) -> list[str]:
        """Resume every room that has an override; return their room ids.

        Backs ``heatwise/overrides/resume_all`` (04 Control).
        """

    def clear_for_mode_change(self, old: GlobalMode, new: GlobalMode) -> list[str]:
        """Apply 09 § Global mode transitions and overrides; return cleared room ids.

        any -> Off clears all overrides (including ``until_resumed`` and boost);
        Home -> Away clears ``until_next_block``/``fixed_duration`` overrides and boosts
        and keeps ``until_resumed`` (Away is P2 but the rule belongs to the table);
        Away -> Home and Off -> Home/Away keep overrides.
        """

    def recompute_ends(self, room_id: str) -> Override | None:
        """Recompute ``ends_at`` of an active ``until_next_block`` override.

        Called after a schedule edit (09 § Schedule edits): the new end is never earlier
        than now + 1 min. Returns the updated override or ``None`` when there is none or
        it does not depend on the schedule.
        """

    def restore_persisted(self) -> list[str]:
        """Discard persisted overrides whose ``ends_at`` has passed; return their rooms.

        Run on load before reconciliation (09 § End conditions, Restart): an override
        that expired while HA was down does not come back.
        """


# --- Zone state and writing (09 Write rules, Per-zone tracking, Lease) ---------------------


@dataclass(frozen=True, slots=True)
class ZoneCommand:
    """A command value for a zone: ``(hvac_mode, target)``.

    ``hvac_mode`` is ``heat`` with a numeric ``target``, or ``off`` with ``target``
    ``None``. A frost-setpoint Off (09 § Terms and notation) is ``heat`` with the frost
    temperature, not ``off``.
    """

    hvac_mode: HvacCmdMode
    target: float | None


@dataclass(frozen=True, slots=True)
class LastCommand:
    """``zone_state[].last_cmd``: what was last sent, when and why (04 zone_state map)."""

    hvac_mode: HvacCmdMode
    target: float | None
    at: datetime
    reason: WriteReason

    def to_store(self) -> LastCmd:
        """Return the Store representation."""
        return {
            "hvac_mode": self.hvac_mode.value,
            "target": self.target,
            "at": to_utc_iso(self.at),
            "reason": self.reason.value,
        }

    @classmethod
    def from_store(cls, raw: LastCmd) -> LastCommand:
        """Build from the Store representation."""
        return cls(
            hvac_mode=HvacCmdMode(raw["hvac_mode"]),
            target=raw["target"],
            at=from_utc_iso(raw["at"]),
            reason=WriteReason(raw["reason"]),
        )


@dataclass(slots=True)
class ZoneRuntimeState:
    """Per-zone engine state: the persisted part of 04 ``zone_state`` plus runtime flags.

    Persisted fields (04 zone_state map; use :meth:`to_store`/:meth:`from_store`):
    ``room_id``, ``last_cmd`` (set **before** the service call so a synchronous echo can
    be matched, 09 § Per-zone tracking), ``last_write_ok_at`` (drives the lease),
    ``last_verified_at``, ``lease_due_at`` (``last_write_ok_at + lease.interval_min -
    jitter(zone)``, 09 § Renewal schedule), ``dirty`` (a write was needed after the zone
    had been reconciled while it was unavailable, or a write failed; never set by a
    startup timeout), ``consecutive_failures``.

    Runtime-only fields (never persisted): ``reconcile_pending`` (set for every zone at
    start and for zones added by room create/restore/import; locks the zone against
    writes until it has been compared, 04 zone_state map / 09 § Startup procedure),
    ``write_state`` (``RoomState.zones[].write_state``), ``in_flight``,
    ``verify_until`` and ``pre_write`` (verification window and the accepted value
    just before the last write, 09 § Per-zone tracking), ``user_pending`` (a user write
    waits for the zone to come back), ``accepted`` (last accepted
    ``(mode, target)`` after filtering), ``own_context_ids`` (context id -> creation
    time; the last 32 ids, at most 10 min, 09 § Per-zone tracking), ``available`` and
    ``profile``.
    """

    entity_id: str
    room_id: str
    profile: ZoneProfile = ZoneProfile.GENERIC

    # persisted
    last_cmd: LastCommand | None = None
    last_write_ok_at: datetime | None = None
    last_verified_at: datetime | None = None
    lease_due_at: datetime | None = None
    dirty: bool = False
    consecutive_failures: int = 0

    # runtime only
    reconcile_pending: bool = True
    write_state: ZoneWriteState = ZoneWriteState.OK
    in_flight: bool = False
    verify_until: datetime | None = None
    pre_write: ZoneCommand | None = None
    accepted: ZoneCommand | None = None
    own_context_ids: dict[str, datetime] = field(default_factory=dict)
    available: bool = False
    #: A user-initiated write could not be made because the zone was unavailable or still
    #: settling; the reconnect write that completes it is user-initiated too (09 Queue:
    #: user-initiated writes are never blocked by the budget).
    user_pending: bool = False

    def to_store(self) -> ZoneState:
        """Return the persisted ``zone_state`` object (04 zone_state map)."""
        return {
            "room_id": self.room_id,
            "last_cmd": self.last_cmd.to_store() if self.last_cmd else None,
            "last_write_ok_at": _opt_iso(self.last_write_ok_at),
            "last_verified_at": _opt_iso(self.last_verified_at),
            "lease_due_at": _opt_iso(self.lease_due_at),
            "dirty": self.dirty,
            "consecutive_failures": self.consecutive_failures,
        }

    @classmethod
    def from_store(
        cls,
        entity_id: str,
        raw: ZoneState,
        profile: ZoneProfile = ZoneProfile.GENERIC,
    ) -> ZoneRuntimeState:
        """Build from a persisted ``zone_state`` object; runtime flags start fresh."""
        return cls(
            entity_id=entity_id,
            room_id=raw["room_id"],
            profile=profile,
            last_cmd=LastCommand.from_store(raw["last_cmd"])
            if raw["last_cmd"]
            else None,
            last_write_ok_at=_opt_dt(raw["last_write_ok_at"]),
            last_verified_at=_opt_dt(raw["last_verified_at"]),
            lease_due_at=_opt_dt(raw["lease_due_at"]),
            dirty=raw["dirty"],
            consecutive_failures=raw["consecutive_failures"],
        )


def _opt_iso(value: datetime | None) -> str | None:
    return None if value is None else to_utc_iso(value)


def _opt_dt(value: str | None) -> datetime | None:
    return None if value is None else from_utc_iso(value)


@runtime_checkable
class ZoneWriter(Protocol):
    """The single writer (09 § Write rules). p5 implements.

    One FIFO queue for all zones; own :class:`homeassistant.core.Context` per write;
    ``last_cmd`` set before the service call; coalescing (``writes.coalesce_s``),
    spacing (``writes.spacing_ms``), per-zone budget (``writes.max_per_zone_per_hour``),
    retries (``writes.retries``); numeric writes to ``tado_homekit`` zones send
    ``climate.set_hvac_mode heat`` first (09 § Write sequence, § Hardware profiles).
    It never writes on a timer loop: only the triggers of 09 § When writes happen call
    :meth:`request_write`. It never writes a zone that is ``reconcile_pending`` or
    unavailable (the zone is marked ``dirty`` instead) and never after the room is
    deleted or disabled.
    """

    def request_write(
        self,
        room_id: str,
        reason: WriteReason,
        *,
        zone_entity_ids: Collection[str] | None = None,
        user_initiated: bool = False,
        context: Context | None = None,
    ) -> None:
        """Ask the writer to evaluate (and write only if needed) a room's zones.

        Non-blocking: the trigger is coalesced for ``writes.coalesce_s`` and then
        evaluated once (09 § Queue, pacing and budgets). ``zone_entity_ids`` restricts
        the request to some zones (``None`` = all zones the write mode allows).
        ``user_initiated`` (app, entity, native action, Resume) is queued ahead of
        automatic writes (lease, preheat, re-assert) and is never blocked by the budget.
        ``context`` is the triggering context: the writer creates its own child
        context with ``user_id`` = its user and ``parent_id`` = ``context.id`` so the
        logbook attributes the change correctly (09 § Write sequence).
        """

    def zone_state(self, entity_id: str) -> ZoneRuntimeState | None:
        """Return the zone's runtime state, or ``None`` for an unknown zone."""

    def has_pending_write(self, entity_id: str) -> bool:
        """Return True while a write for the zone is queued or its service call runs.

        The classifier uses this together with ``verify_until`` to tell its own writes
        from external changes (09 § External-change detection).
        """

    def room_write_state(self, room_id: str) -> ZoneWriteState:
        """Return the room's aggregate ``write_state``.

        ``pending`` until all zones of the room are done (09 § Room batching), ``failed``
        if any zone's write failed after retry, ``deferred`` while an automatic write
        waits for the budget, else ``ok``.
        """

    def is_own_context(self, entity_id: str, context_id: str) -> bool:
        """Return True if ``context_id`` was created by the writer for this zone.

        Backs classifier rules C2-C4 (09 § Classification table): the last 32 ids,
        kept at most 10 min.
        """

    async def async_wait_idle(self, room_id: str | None = None) -> None:
        """Wait until the queue (optionally only for one room) is drained.

        Used on unload and by tests; never used by the engine's control flow.
        """


# --- Room lifecycle and reconciliation (04 Runtime room changes; 09 Reconciliation) --------


class ReconcileTrigger(StrEnum):
    """Why a reconciliation runs (09 § Reconciliation, Triggers table).

    The values are exactly the ``sub_source`` values a mismatch found by that trigger
    gets on its ``reconciled`` override (``const.OverrideSubSource``), see
    :attr:`sub_source`.
    """

    # HA start / integration setup or reload (``async_at_started``), all rooms.
    STARTUP = "startup"
    # Room created, restored, or a zone added to a room (that room / zone).
    ROOM_CREATED = "room_created"
    # JSON import completed (imported rooms; 10 IM-8).
    IMPORT = "import"
    # A zone went unavailable -> available at runtime (that zone).
    RECONNECT = "reconnect"
    # Burst of external changes (affected zones; 09 § Tado-originated changes).
    BURST = "burst"

    @property
    def sub_source(self) -> OverrideSubSource:
        """Return the ``reconciled`` override ``sub_source`` for this trigger."""
        return OverrideSubSource(self.value)


@runtime_checkable
class RoomLifecycle(Protocol):
    """Runtime room add/update/remove entry points of the engine (04 § Runtime room
    changes, Operations table: "Engine" column). The coordinator (p6) calls these from
    the WebSocket handlers *after* the Store has been changed and the Store save
    requested; the engine reads rooms/schedules/overrides from ``runtime.data``.
    """

    def add_room(self, room_id: str) -> None:
        """Add a runtime room (create, restore, or enable) and reconcile it.

        04 *Create room* / *Restore*: builds the room's runtime state (zones start with
        ``reconcile_pending``, 04 zone_state map), plans its transition timers and starts
        a reconciliation with trigger ``ReconcileTrigger.ROOM_CREATED`` (09 §
        Reconciliation: nothing is written while the zones differ from the schedule).
        Idempotent for a room that is already running.
        """

    def update_room(self, room_id: str) -> None:
        """Apply a changed room (04 *Update room*).

        Re-evaluates the effective target and re-plans timers. Zones removed from the
        room are left as they are (no write); zones added go through reconciliation
        (``ROOM_CREATED``, scoped to the added zones) before any write.
        """

    def remove_room(self, room_id: str) -> None:
        """Remove a runtime room (soft delete, purge, or disable).

        04 *Soft delete*: cancels the room's timers, pending coalesced writes and
        reconciliation, and **writes nothing** to its zones (they keep their state and
        Tado reverts when the lease lapses, FR-110). The Store side (``deleted_at``,
        dropping the override and ``zone_state`` entries) is done by the caller.
        """


@runtime_checkable
class Reconciler(Protocol):
    """Compare-before-write reconciliation (09 § Reconciliation; ADR-017). p5 implements.

    A zone is never written before it has been compared with its expected state; the
    comparison uses ``E0 = TargetEngine.effective_target(room, now,
    exclude_rules={TargetRule.WINDOW})`` and may create a ``reconciled`` override (via
    :class:`OverrideApi`) or, for RM-1/RM-2 missed transitions, ask the
    :class:`ZoneWriter` for a ``reconcile_write``.
    """

    def reconcile_room(
        self,
        room_id: str,
        trigger: ReconcileTrigger,
        *,
        zone_entity_ids: Collection[str] | None = None,
    ) -> None:
        """Start (or restart) a reconciliation of a room; non-blocking.

        ``zone_entity_ids`` restricts it to some zones (``RECONNECT`` for the zone that
        came back, ``ROOM_CREATED`` for added zones, ``BURST`` for the affected zones);
        ``None`` = every zone of the room. Rooms reconcile in parallel. For ``STARTUP``
        the task waits for the zones to be available (at most
        ``detection.reconcile_timeout_s``) and settled (``detection.settle_s``); zones
        still unavailable keep ``reconcile_pending`` and are compared when they return
        (09 § Startup procedure). Until a room has completed it, control commands are
        stored and their writes happen afterwards (FR-233).
        """

    def is_reconciled(self, room_id: str) -> bool:
        """Return True once the room's (startup/created) reconciliation has completed."""

    async def async_wait_reconciled(self, room_id: str | None = None) -> None:
        """Wait until the room (or all rooms) is reconciled; for tests and unload."""

    def mark_dirty(self, entity_id: str) -> None:
        """Flag a zone ``dirty`` (09 § Write rules; 04 zone_state map).

        Called when a write was needed while the zone was unavailable (including a
        skipped lease renewal) or a write failed. Never called by a startup timeout
        (that sets ``reconcile_pending`` instead). The flag is persisted in
        ``zone_state`` and handled on reconnect after comparison (09 § Reconnect).
        """

    def zone_availability_changed(self, entity_id: str, available: bool) -> None:
        """Report a zone's availability change (09 § Zone readings, Reconnect).

        ``available=True`` after ``unavailable`` starts the settle window
        (``detection.settle_s``) and, once it has elapsed, a ``RECONNECT`` comparison for
        that zone (or the ``STARTUP`` comparison if it is still ``reconcile_pending``);
        ``False`` cancels the zone's debounce candidate (09 § Debounce).
        """
