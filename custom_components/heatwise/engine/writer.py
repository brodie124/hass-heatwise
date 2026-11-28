"""The single zone writer (09 § Write rules). Implements :class:`ZoneWriter`.

Spec: ``docs/09-control-logic.md`` § Write rules (When writes happen, Value
preparation, Write sequence, Off writes, Verification and retry, Queue/pacing/budgets,
Hardware profiles), § Per-zone tracking, § Lease pattern (nudge, aligned delay);
``docs/04-ha-integration.md`` § ``zone_state`` map and § Repairs (``write_failing_*``).

Coordinator wiring (wave 3)
---------------------------
1. ``writer = HeatwiseZoneWriter(hass, clock, runtime.data, target_engine,
   save=runtime.async_schedule_save, config_entry_id=entry.entry_id,
   notice=<notice sink>)``
2. ``await writer.async_start()`` (builds the per-zone runtime state from the Store's
   ``zone_state``; every zone starts ``reconcile_pending`` and is never written until
   the reconciler cleared it).
3. After a room/zone is added, changed or removed in the Store: ``writer.sync_zones()``
   (and ``writer.discard_pending(room_id)`` when a room is removed or disabled).
4. ``await writer.async_stop()`` on unload (cancels all timers, the running job and the
   queue; nothing is written to the zones).

Extras beyond the :class:`ZoneWriter` Protocol (all public): ``async_start``,
``async_stop``, ``sync_zones``, ``discard_pending``, ``persist_zone``,
``add_listener`` (write events for the lease manager and notices) and
``zone_ids_for_room``.

Behaviour notes / decisions
---------------------------
* Triggers are **coalesced per room** for ``writes.coalesce_s``; ``aligned`` lease mode
  delays ``transition`` triggers by a further ``lease.aligned_write_delay_s`` (09 Lease
  modes). ``coalesce_s = 0`` evaluates on the next loop iteration.
* All service calls run one at a time through one FIFO queue (user-initiated jobs are
  inserted ahead of automatic ones), with at least ``writes.spacing_ms`` between calls
  (spacing is gated with HA timers, never ``asyncio.sleep``). ``spacing_ms <= 0`` turns
  the gate off (tests only; the Store bounds are 100-5000).
* "Automatic" = not ``user_initiated``. The per-zone budget counts every write attempt
  in the last rolling hour; automatic jobs over ``writes.max_per_zone_per_hour`` are
  *deferred* (zone ``write_state = deferred``, warning logged) until the oldest counted
  write leaves the window. A deferred job keeps its force flag and executes with reason
  ``deferred`` (09 Queue: the reason enum value exists for this).
* A zone that is ``reconcile_pending`` is skipped **without** ``dirty`` (09 Startup
  procedure); an unavailable (or not yet settled, see below) zone is skipped and marked
  ``dirty`` (09 Verification and retry). ``ZoneRuntimeState.available`` is "available
  *and settled*": the reconciler sets it False at once and True only after
  ``detection.settle_s``; the writer additionally checks the raw HA state.
* ``override_propagate`` never writes a zone whose actual state already equals the
  prepared value (it just adopts it into ``last_cmd``); this avoids a redundant
  same-value write to the zone where an external change was observed (09 Decision
  after debounce: propagate to the *other* zones).
* Failure accounting: service-call failures are retried ``writes.retries`` times after
  5 s and 30 s (staying ``pending``); after that the zone is ``dirty``, ``write_state =
  failed``, ``consecutive_failures`` +1 and a ``write_failed`` notice is emitted. A
  verification mismatch retries once (``verify_retry``) and then fails the same way.
  ``consecutive_failures`` is reset to 0 by a *verified* write (not by a successful
  call, so a series of verification failures can reach 3). From 3 failures in a row
  (non-lease writes) the Repairs issue ``write_failing_<entity_id>`` is raised; lease
  renewals use ``lease_renewal_failing_*`` (raised by the lease manager) instead.
* ``consecutive_failures`` and the issues are not re-evaluated at start (documented gap).
* Hardware assumptions: the P12 Off-state revert and whether HomeKit actually sends the
  mode characteristic are Unverified - HV-07; same-value re-send renewing Tado's timer -
  HV-03; setpoint resolution/rounding by the valve - HV-09.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable, Collection
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
import logging
from typing import Any, Protocol

from homeassistant.core import CALLBACK_TYPE, Context, HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_call_later

from ..const import (
    DOMAIN,
    ISSUE_WRITE_FAILING_PREFIX,
    OWN_CONTEXT_MAX_AGE_S,
    OWN_CONTEXT_MAX_IDS,
    HvacCmdMode,
    LeaseMode,
    NoticeCode,
    WriteReason,
    ZoneProfile,
    ZoneWriteMode,
    ZoneWriteState,
)
from ..models import Room, StoreData
from .types import (
    Clock,
    LastCommand,
    TargetEngine,
    ZoneCommand,
    ZoneRuntimeState,
    ZoneWriter,
)
from .values import (
    NoticeSink,
    command_matches,
    compute_lease_due,
    detection_tolerance,
    lease_renews,
    new_own_context,
    prepare_command,
    read_zone_of,
    to_service_temperature,
)

_LOGGER = logging.getLogger(__name__)

__all__ = [
    "WRITE_FAILING_ISSUE_AFTER",
    "HeatwiseZoneWriter",
    "WriterEvent",
    "WriterEventKind",
    "ZoneWriterControl",
]

# 09 Verification and retry / Parameter index: "after 3 in a row, Repairs issue".
WRITE_FAILING_ISSUE_AFTER = 3
# 09 Verification and retry: service-call retries after 5 s and 30 s.
_SERVICE_RETRY_DELAYS_S = (5.0, 30.0)
_BUDGET_WINDOW = timedelta(hours=1)

_LEASE_REASONS = frozenset({WriteReason.LEASE, WriteReason.LEASE_NUDGE})
# Triggers that may correct a zone whose actual state differs from E (09 When writes
# happen, rule (b)): reconnect of a dirty zone / missed transition (reconcile_write),
# verification retry, re-assert, propagation.
_RELEASE_REASONS = frozenset(
    {
        WriteReason.TRANSITION,
        WriteReason.OVERRIDE,
        WriteReason.RESUME,
        WriteReason.MODE_CHANGE,
    }
)
_CORRECTIVE_REASONS = frozenset(
    {
        WriteReason.RECONCILE_WRITE,
        WriteReason.VERIFY_RETRY,
        WriteReason.TADO_FALLBACK_REASSERT,
        WriteReason.OVERRIDE_PROPAGATE,
        WriteReason.DEFERRED,
    }
)


class WriterEventKind(StrEnum):
    """Kinds of :class:`WriterEvent`."""

    WRITE_OK = "write_ok"  # the service call(s) succeeded (lease clock restarted)
    VERIFIED = "verified"  # verification matched (failures reset)
    WRITE_FAILED = "write_failed"  # failed after retries / verification retry
    SKIPPED_UNAVAILABLE = "skipped_unavailable"  # zone unavailable: marked dirty


@dataclass(frozen=True, slots=True)
class WriterEvent:
    """A write-path event for listeners (lease manager, coordinator notices)."""

    kind: WriterEventKind
    entity_id: str
    room_id: str
    reason: WriteReason
    consecutive_failures: int
    at: datetime


class ZoneWriterControl(ZoneWriter, Protocol):
    """:class:`ZoneWriter` plus the extras the reconciler and lease manager use."""

    def sync_zones(self) -> None:
        """Rebuild the runtime zone map from the Store's rooms."""

    def discard_pending(self, room_id: str) -> None:
        """Drop coalesced triggers and queued/waiting jobs of a room."""

    def persist_zone(self, entity_id: str) -> None:
        """Write the zone's persisted fields into the Store and request a save."""

    def add_listener(self, listener: Callable[[WriterEvent], None]) -> CALLBACK_TYPE:
        """Register a :class:`WriterEvent` listener; returns its unsubscribe."""

    def zone_ids_for_room(self, room_id: str) -> list[str]:
        """Return the zone entity ids the room's write mode allows writing."""


@dataclass(slots=True)
class _Trigger:
    reason: WriteReason
    zones: frozenset[str] | None
    user_initiated: bool
    context: Context | None


@dataclass(slots=True)
class _Job:
    entity_id: str
    room_id: str
    reason: WriteReason
    user_initiated: bool = False
    force: bool = False
    context: Context | None = None
    attempt: int = 0
    verify_retry: bool = False
    deferred: bool = False


@dataclass(slots=True)
class _Timers:
    """Cancel callbacks of every timer the writer owns, by kind and key."""

    coalesce: dict[tuple[str, float], CALLBACK_TYPE] = field(default_factory=dict)
    verify: dict[str, CALLBACK_TYPE] = field(default_factory=dict)
    retry: dict[str, tuple[_Job, CALLBACK_TYPE]] = field(default_factory=dict)
    deferred: dict[str, tuple[_Job, CALLBACK_TYPE]] = field(default_factory=dict)
    nudge: dict[str, CALLBACK_TYPE] = field(default_factory=dict)


class HeatwiseZoneWriter:
    """Implementation of :class:`ZoneWriter` (see the module docstring)."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        data: StoreData,
        target_engine: TargetEngine,
        *,
        save: Callable[[], None],
        config_entry_id: str | None = None,
        notice: NoticeSink | None = None,
    ) -> None:
        """Store the collaborators; nothing runs until :meth:`async_start`."""
        self._hass = hass
        self._clock = clock
        self._data = data
        self._target_engine = target_engine
        self._save = save
        self._config_entry_id = config_entry_id
        self._notice = notice
        self._zones: dict[str, ZoneRuntimeState] = {}
        self._pending: dict[tuple[str, float], list[_Trigger]] = {}
        self._timers = _Timers()
        self._queue: list[_Job] = []
        self._queued: dict[str, _Job] = {}
        self._running: _Job | None = None
        self._task: asyncio.Task[None] | None = None
        self._spacing_blocked = False
        self._spacing_cancel: CALLBACK_TYPE | None = None
        self._gate_waiters: list[asyncio.Future[None]] = []
        self._idle_waiters: list[tuple[str | None, asyncio.Future[None]]] = []
        self._write_times: dict[str, deque[datetime]] = {}
        self._listeners: list[Callable[[WriterEvent], None]] = []
        self._started = False
        self._stopped = False

    # --- lifecycle ---------------------------------------------------------------------

    async def async_start(self) -> None:
        """Build the runtime zone map (all zones ``reconcile_pending``)."""
        self._stopped = False
        self._started = True
        self.sync_zones()

    async def async_stop(self) -> None:
        """Cancel every timer, the queue and the running job. Writes nothing."""
        self._stopped = True
        for cancel in list(self._timers.coalesce.values()):
            cancel()
        for cancel in list(self._timers.verify.values()):
            cancel()
        for _job, cancel in list(self._timers.retry.values()):
            cancel()
        for _job, cancel in list(self._timers.deferred.values()):
            cancel()
        for cancel in list(self._timers.nudge.values()):
            cancel()
        self._timers = _Timers()
        self._pending.clear()
        self._queue.clear()
        self._queued.clear()
        if self._spacing_cancel is not None:
            self._spacing_cancel()
            self._spacing_cancel = None
        self._spacing_blocked = False
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._task = None
        self._running = None
        for fut in self._gate_waiters:
            if not fut.done():
                fut.cancel()
        self._gate_waiters.clear()
        self._check_idle()

    def add_listener(self, listener: Callable[[WriterEvent], None]) -> CALLBACK_TYPE:
        """Register a write-event listener; returns the unsubscribe callback."""
        self._listeners.append(listener)

        def _remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return _remove

    def _emit(
        self, kind: WriterEventKind, zs: ZoneRuntimeState, reason: WriteReason
    ) -> None:
        event = WriterEvent(
            kind,
            zs.entity_id,
            zs.room_id,
            reason,
            zs.consecutive_failures,
            self._clock.now(),
        )
        for listener in list(self._listeners):
            try:
                listener(event)
            except Exception:
                _LOGGER.exception("Writer listener failed for %s", event)

    # --- zones -------------------------------------------------------------------------

    def sync_zones(self) -> None:
        """Create/refresh the runtime state of every zone of every active room.

        New zones start ``reconcile_pending`` (04 zone_state map); persisted fields are
        restored from the Store. Zones that left every room lose their queued work.
        """
        wanted: dict[str, tuple[str, ZoneProfile]] = {}
        for room_id, room in self._data["rooms"].items():
            if room["deleted_at"] is not None:
                continue
            for zone in room["zones"]:
                wanted[zone["entity_id"]] = (room_id, ZoneProfile(zone["profile"]))
        for entity_id, (room_id, profile) in wanted.items():
            zs = self._zones.get(entity_id)
            if zs is None:
                raw = self._data["zone_state"].get(entity_id)
                zs = (
                    ZoneRuntimeState.from_store(entity_id, raw, profile)
                    if raw is not None
                    else ZoneRuntimeState(entity_id, room_id, profile)
                )
                zs.room_id = room_id
                zs.available = read_zone_of(self._hass, entity_id).available
                self._zones[entity_id] = zs
            else:
                zs.room_id = room_id
                zs.profile = profile
        for entity_id in [e for e in self._zones if e not in wanted]:
            self._drop_zone_work(entity_id)
            del self._zones[entity_id]
        self._check_idle()

    def _drop_zone_work(self, entity_id: str) -> None:
        job = self._queued.pop(entity_id, None)
        if job is not None and job in self._queue:
            self._queue.remove(job)
        for store in (self._timers.retry, self._timers.deferred):
            entry = store.pop(entity_id, None)
            if entry is not None:
                entry[1]()
        for store2 in (self._timers.verify, self._timers.nudge):
            cancel = store2.pop(entity_id, None)
            if cancel is not None:
                cancel()

    def zone_state(self, entity_id: str) -> ZoneRuntimeState | None:
        """Return the zone's runtime state, or ``None`` for an unknown zone."""
        return self._zones.get(entity_id)

    def zone_ids_for_room(self, room_id: str) -> list[str]:
        """Return the zones the room's ``zone_write_mode`` allows writing."""
        room = self._room(room_id)
        return self._write_zone_ids(room) if room is not None else []

    def persist_zone(self, entity_id: str) -> None:
        """Copy the zone's persisted fields into the Store and request a delayed save."""
        zs = self._zones.get(entity_id)
        if zs is None:
            return
        self._data["zone_state"][entity_id] = zs.to_store()
        self._save()

    def _room(self, room_id: str) -> Room | None:
        room = self._data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            return None
        return room

    @staticmethod
    def _write_zone_ids(room: Room) -> list[str]:
        if room["zone_write_mode"] == ZoneWriteMode.PRIMARY and room["primary_zone"]:
            return [room["primary_zone"]]
        return [z["entity_id"] for z in room["zones"]]

    # --- Protocol: requests ------------------------------------------------------------

    def request_write(
        self,
        room_id: str,
        reason: WriteReason,
        *,
        zone_entity_ids: Collection[str] | None = None,
        user_initiated: bool = False,
        context: Context | None = None,
    ) -> None:
        """Coalesce a trigger for ``room_id`` (non-blocking; see the module docstring)."""
        if self._stopped:
            return
        room = self._room(room_id)
        if room is None or not room["enabled"]:
            return
        settings = self._data["settings"]
        delay = float(settings["writes"]["coalesce_s"])
        if (
            reason == WriteReason.TRANSITION
            and settings["lease"]["mode"] == LeaseMode.ALIGNED
            and any(
                z["profile"] == ZoneProfile.TADO_HOMEKIT
                and (zone_entity_ids is None or z["entity_id"] in zone_entity_ids)
                for z in room["zones"]
            )
        ):
            delay += float(settings["lease"]["aligned_write_delay_s"])
        key = (room_id, delay)
        self._pending.setdefault(key, []).append(
            _Trigger(
                reason,
                None if zone_entity_ids is None else frozenset(zone_entity_ids),
                user_initiated,
                context,
            )
        )
        if key not in self._timers.coalesce:
            self._timers.coalesce[key] = self._schedule(
                delay, lambda: self._fire_coalesced(key)
            )

    def _schedule(self, delay: float, action: Callable[[], None]) -> CALLBACK_TYPE:
        """Run ``action`` after ``delay`` s (HA timer; next loop iteration when <= 0)."""
        if delay <= 0:
            handle = self._hass.loop.call_soon(action)
            return handle.cancel

        @callback
        def _fire(_now: datetime) -> None:
            action()

        return async_call_later(self._hass, delay, _fire)

    def _fire_coalesced(self, key: tuple[str, float]) -> None:
        self._timers.coalesce.pop(key, None)
        triggers = self._pending.pop(key, [])
        room = self._room(key[0])
        if room is not None and room["enabled"] and not self._stopped:
            allowed = self._write_zone_ids(room)
            for trigger in triggers:
                for entity_id in allowed:
                    if trigger.zones is not None and entity_id not in trigger.zones:
                        continue
                    self._consider(
                        entity_id,
                        trigger.reason,
                        user_initiated=trigger.user_initiated,
                        context=trigger.context,
                    )
        self._pump()
        self._check_idle()

    def discard_pending(self, room_id: str) -> None:
        """Drop coalesced triggers and queued/waiting jobs of ``room_id``.

        Used by the reconciler after it created a ``reconciled`` override (09 Startup
        procedure: "NO writes to R's zones") and by room removal. The job whose
        service call is running is left alone.
        """
        for key in [k for k in self._pending if k[0] == room_id]:
            self._pending.pop(key, None)
            cancel = self._timers.coalesce.pop(key, None)
            if cancel is not None:
                cancel()
        for entity_id, zs in self._zones.items():
            if zs.room_id != room_id:
                continue
            zs.user_pending = False
            job = self._queued.pop(entity_id, None)
            if job is not None and job in self._queue:
                self._queue.remove(job)
            for store in (self._timers.retry, self._timers.deferred):
                entry = store.pop(entity_id, None)
                if entry is not None:
                    entry[1]()
            if zs.write_state in (ZoneWriteState.PENDING, ZoneWriteState.DEFERRED) and (
                self._running is None or self._running.entity_id != entity_id
            ):
                zs.write_state = ZoneWriteState.OK
        self._check_idle()

    # --- Protocol: queries -------------------------------------------------------------

    def has_pending_write(self, entity_id: str) -> bool:
        """Return True while a write is coalescing, queued, retrying or running."""
        if entity_id in self._queued or entity_id in self._timers.retry:
            return True
        if self._running is not None and self._running.entity_id == entity_id:
            return True
        zs = self._zones.get(entity_id)
        if zs is None:
            return False
        return any(
            key[0] == zs.room_id
            and any(t.zones is None or entity_id in t.zones for t in triggers)
            for key, triggers in self._pending.items()
        )

    def room_write_state(self, room_id: str) -> ZoneWriteState:
        """Return the room's aggregate state: pending > failed > deferred > ok."""
        if any(key[0] == room_id for key in self._pending):
            return ZoneWriteState.PENDING
        states = [
            ZoneWriteState.PENDING
            if self.has_pending_write(zs.entity_id)
            else zs.write_state
            for zs in self._zones.values()
            if zs.room_id == room_id
        ]
        for state in (
            ZoneWriteState.PENDING,
            ZoneWriteState.FAILED,
            ZoneWriteState.DEFERRED,
        ):
            if state in states:
                return state
        return ZoneWriteState.OK

    def is_own_context(self, entity_id: str, context_id: str) -> bool:
        """Return True if the writer created ``context_id`` for this zone (<= 10 min)."""
        zs = self._zones.get(entity_id)
        if zs is None:
            return False
        created = zs.own_context_ids.get(context_id)
        if created is None:
            return False
        return (self._clock.now() - created).total_seconds() <= OWN_CONTEXT_MAX_AGE_S

    async def async_wait_idle(self, room_id: str | None = None) -> None:
        """Wait until nothing is coalescing, queued, retrying or running (for ``room_id``)."""
        if self._is_idle(room_id):
            return
        fut: asyncio.Future[None] = self._hass.loop.create_future()
        self._idle_waiters.append((room_id, fut))
        await fut

    def _is_idle(self, room_id: str | None) -> bool:
        def mine(rid: str) -> bool:
            return room_id is None or rid == room_id

        if any(mine(key[0]) for key in self._pending):
            return False
        if any(mine(job.room_id) for job in self._queue):
            return False
        if self._running is not None and mine(self._running.room_id):
            return False
        return not any(mine(job.room_id) for job, _c in self._timers.retry.values())

    def _check_idle(self) -> None:
        remaining: list[tuple[str | None, asyncio.Future[None]]] = []
        for room_id, fut in self._idle_waiters:
            if fut.done():
                continue
            if self._is_idle(room_id):
                fut.set_result(None)
            else:
                remaining.append((room_id, fut))
        self._idle_waiters = remaining

    # --- decisions ---------------------------------------------------------------------

    def _settings(self) -> Any:
        return self._data["settings"]

    def _zone_usable(self, zs: ZoneRuntimeState) -> bool:
        return zs.available and read_zone_of(self._hass, zs.entity_id).available

    def _command_for(self, zs: ZoneRuntimeState) -> ZoneCommand | None:
        """Return the prepared command for the room's current *E* (None: no target)."""
        effective = self._target_engine.effective_target(zs.room_id)
        if effective.target is None:
            return None
        reading = read_zone_of(self._hass, zs.entity_id)
        return prepare_command(
            effective.target,
            profile=zs.profile,
            settings=self._settings(),
            min_temp=reading.min_temp,
            max_temp=reading.max_temp,
        )

    def _actual_matches(self, zs: ZoneRuntimeState, cmd: ZoneCommand) -> bool:
        reading = read_zone_of(self._hass, zs.entity_id)
        if not reading.available:
            return False
        tolerance = detection_tolerance(
            self._settings(), self._hass.config.units.temperature_unit
        )
        return command_matches(cmd, reading.hvac_mode, reading.target, tolerance)

    def _needs_write(
        self,
        zs: ZoneRuntimeState,
        cmd: ZoneCommand,
        reason: WriteReason,
        force: bool,
    ) -> bool:
        """09 When writes happen: rules (a) E != last_cmd, (b) corrective, (c) lease."""
        if force or reason in _LEASE_REASONS:
            return True
        last = zs.last_cmd
        if (
            last is None
            or last.hvac_mode != cmd.hvac_mode
            or (
                (last.target is None) != (cmd.target is None)
                or (
                    last.target is not None
                    and cmd.target is not None
                    and abs(last.target - cmd.target) > 1e-9
                )
            )
        ):
            return True
        if reason in _CORRECTIVE_REASONS:
            return not self._actual_matches(zs, cmd)
        # 09 Resume / override end: when an external (device) override ends, E is back at
        # the value Heatwise last commanded, but the originating zone still holds the
        # dial value (propagation skips it), so "E differs from last_cmd" alone would
        # leave it there. A zone whose actual state is not E gets the write.
        return (
            reason in _RELEASE_REASONS
            and not zs.in_flight
            and not self._actual_matches(zs, cmd)
        )

    def _consider(
        self,
        entity_id: str,
        reason: WriteReason,
        *,
        user_initiated: bool,
        context: Context | None,
        force: bool = False,
    ) -> None:
        """Decide whether a zone needs a write for this trigger and queue a job."""
        zs = self._zones.get(entity_id)
        if zs is None:
            return
        if zs.reconcile_pending:
            return  # locked until compared; NOT dirty (09 Startup procedure)
        if not self._zone_usable(zs):
            if user_initiated:
                # The user's target waits for the zone; its reconnect write is the
                # user's write, not an automatic one (09 Queue: never blocked).
                zs.user_pending = True
            self._skip_unavailable(zs, reason)
            return
        if zs.user_pending and reason == WriteReason.RECONCILE_WRITE:
            user_initiated = True
        cmd = self._command_for(zs)
        if cmd is None:
            return
        if not self._needs_write(zs, cmd, reason, force):
            return
        if (
            reason == WriteReason.OVERRIDE_PROPAGATE
            and not force
            and self._actual_matches(zs, cmd)
        ):
            zs.last_cmd = LastCommand(
                cmd.hvac_mode, cmd.target, self._clock.now(), reason
            )
            self.persist_zone(entity_id)
            return
        self._enqueue(
            _Job(
                entity_id,
                zs.room_id,
                reason,
                user_initiated=user_initiated,
                force=force or reason in _LEASE_REASONS,
                context=context,
            )
        )

    def _skip_unavailable(self, zs: ZoneRuntimeState, reason: WriteReason) -> None:
        """Never write an unavailable zone: mark it ``dirty`` (09 Verification/retry)."""
        if not zs.dirty:
            zs.dirty = True
            self.persist_zone(zs.entity_id)
        self._emit(WriterEventKind.SKIPPED_UNAVAILABLE, zs, reason)

    def _enqueue(self, job: _Job) -> None:
        existing = self._queued.get(job.entity_id)
        if existing is not None:
            was_user = existing.user_initiated
            existing.force = existing.force or job.force
            existing.user_initiated = existing.user_initiated or job.user_initiated
            existing.context = job.context or existing.context
            existing.verify_retry = existing.verify_retry or job.verify_retry
            if job.reason not in _LEASE_REASONS or existing.reason in _LEASE_REASONS:
                existing.reason = job.reason
            if existing.user_initiated and not was_user:
                self._queue.remove(existing)
                self._insert(existing)
            return
        zs = self._zones.get(job.entity_id)
        if zs is not None:
            zs.write_state = ZoneWriteState.PENDING
        self._queued[job.entity_id] = job
        self._insert(job)

    def _insert(self, job: _Job) -> None:
        if not job.user_initiated:
            self._queue.append(job)
            return
        index = 0
        while index < len(self._queue) and self._queue[index].user_initiated:
            index += 1
        self._queue.insert(index, job)

    # --- budget ------------------------------------------------------------------------

    def _budget_used(self, entity_id: str, now: datetime) -> int:
        times = self._write_times.get(entity_id)
        if not times:
            return 0
        while times and now - times[0] >= _BUDGET_WINDOW:
            times.popleft()
        return len(times)

    def _try_defer(self, job: _Job, zs: ZoneRuntimeState) -> bool:
        """Defer an automatic job when the hourly budget is used up. True if deferred."""
        if job.user_initiated:
            return False
        limit = int(self._settings()["writes"]["max_per_zone_per_hour"])
        now = self._clock.now()
        if self._budget_used(job.entity_id, now) < limit:
            return False
        oldest = self._write_times[job.entity_id][0]
        delay = max((oldest + _BUDGET_WINDOW - now).total_seconds(), 1.0)
        _LOGGER.warning(
            "Write budget (%s/h) used up for %s; deferring %s by %.0f s",
            limit,
            job.entity_id,
            job.reason,
            delay,
        )
        zs.write_state = ZoneWriteState.DEFERRED
        job.deferred = True
        previous = self._timers.deferred.pop(job.entity_id, None)
        if previous is not None:
            previous[1]()

        def _resume() -> None:
            self._timers.deferred.pop(job.entity_id, None)
            if not self._stopped:
                self._enqueue(job)
                self._pump()

        self._timers.deferred[job.entity_id] = (job, self._schedule(delay, _resume))
        return True

    # --- queue / worker ----------------------------------------------------------------

    def _pump(self) -> None:
        if self._task is not None or self._stopped:
            return
        while self._queue:
            job = self._queue.pop(0)
            self._queued.pop(job.entity_id, None)
            zs = self._zones.get(job.entity_id)
            if zs is None:
                continue
            if self._try_defer(job, zs):
                continue
            self._running = job
            self._task = self._hass.async_create_background_task(
                self._run_job(job), f"heatwise_write_{job.entity_id}"
            )
            self._task.add_done_callback(self._on_job_done)
            return
        self._check_idle()

    def _on_job_done(self, _task: asyncio.Task[None]) -> None:
        self._task = None
        self._running = None
        if not self._stopped:
            self._pump()
        self._check_idle()

    async def _wait_spacing(self) -> None:
        while self._spacing_blocked:
            fut: asyncio.Future[None] = self._hass.loop.create_future()
            self._gate_waiters.append(fut)
            await fut

    def _start_spacing(self) -> None:
        spacing = float(self._settings()["writes"]["spacing_ms"]) / 1000.0
        if spacing <= 0:
            return
        self._spacing_blocked = True

        @callback
        def _unblock(_now: datetime) -> None:
            self._spacing_cancel = None
            self._spacing_blocked = False
            waiters, self._gate_waiters = self._gate_waiters, []
            for fut in waiters:
                if not fut.done():
                    fut.set_result(None)

        self._spacing_cancel = async_call_later(self._hass, spacing, _unblock)

    async def _call(
        self, zs: ZoneRuntimeState, service: str, data: dict[str, Any], ctx: Context
    ) -> None:
        """One ``climate.<service>`` call: spacing gate, timeout, own context."""
        await self._wait_spacing()
        timeout = float(self._settings()["writes"]["service_timeout_s"])
        try:
            async with asyncio.timeout(timeout):
                await self._hass.services.async_call(
                    "climate",
                    service,
                    {"entity_id": zs.entity_id, **data},
                    blocking=True,
                    context=ctx,
                )
        finally:
            self._start_spacing()

    # --- executing one job ---------------------------------------------------------------

    async def _run_job(self, job: _Job) -> None:
        zs = self._zones.get(job.entity_id)
        if zs is None or self._stopped:
            return
        try:
            await self._execute(job, zs)
        except asyncio.CancelledError:
            raise
        except Exception:
            _LOGGER.exception("Unexpected error writing %s", job.entity_id)
            zs.in_flight = False

    async def _execute(self, job: _Job, zs: ZoneRuntimeState) -> None:
        room = self._room(zs.room_id)
        if (
            room is None
            or not room["enabled"]
            or job.entity_id not in self._write_zone_ids(room)
        ):
            zs.write_state = ZoneWriteState.OK
            return
        if zs.reconcile_pending:
            zs.write_state = ZoneWriteState.OK
            return
        if not self._zone_usable(zs):
            zs.write_state = ZoneWriteState.OK
            self._skip_unavailable(zs, job.reason)
            return
        cmd = self._command_for(zs)
        if cmd is None:
            zs.write_state = ZoneWriteState.OK
            return
        if not self._needs_write(zs, cmd, job.reason, job.force):
            zs.write_state = ZoneWriteState.OK
            return

        reason = WriteReason.DEFERRED if job.deferred else job.reason
        send_cmd = cmd
        nudge = (
            job.reason == WriteReason.LEASE_NUDGE
            and cmd.hvac_mode == HvacCmdMode.HEAT
            and cmd.target is not None
        )
        if nudge and cmd.target is not None:
            send_cmd = ZoneCommand(HvacCmdMode.HEAT, self._nudge_value(zs, cmd.target))
            reason = WriteReason.LEASE_NUDGE
        elif job.reason == WriteReason.LEASE_NUDGE:
            reason = WriteReason.LEASE  # an Off renewal cannot be nudged

        if not await self._send(zs, job, send_cmd, reason):
            return
        if nudge:
            self._schedule_nudge_restore(zs, job)

    def _nudge_value(self, zs: ZoneRuntimeState, target: float) -> float:
        lease = self._settings()["lease"]
        delta = float(lease["nudge_delta_c"])
        reading = read_zone_of(self._hass, zs.entity_id)
        value = target - delta
        if value < reading.min_temp - 1e-9:
            value = target + delta
        return round(min(max(value, reading.min_temp), reading.max_temp), 2)

    def _schedule_nudge_restore(self, zs: ZoneRuntimeState, job: _Job) -> None:
        hold = float(self._settings()["lease"]["nudge_hold_s"])
        previous = self._timers.nudge.pop(zs.entity_id, None)
        if previous is not None:
            previous()

        def _restore() -> None:
            self._timers.nudge.pop(zs.entity_id, None)
            if self._stopped:
                return
            self._enqueue(
                _Job(
                    zs.entity_id,
                    zs.room_id,
                    WriteReason.LEASE,
                    user_initiated=False,
                    force=True,
                    context=job.context,
                )
            )
            self._pump()

        self._timers.nudge[zs.entity_id] = self._schedule(hold, _restore)

    async def _send(
        self,
        zs: ZoneRuntimeState,
        job: _Job,
        cmd: ZoneCommand,
        reason: WriteReason,
    ) -> bool:
        """The write sequence of 09 (own context, ``last_cmd`` first). True on success."""
        now = self._clock.now()
        ctx = new_own_context(job.context)
        self._remember_context(zs, ctx.id, now)
        previous = zs.last_cmd
        reading = read_zone_of(self._hass, zs.entity_id)
        zs.pre_write = zs.accepted or (
            ZoneCommand(HvacCmdMode(reading.hvac_mode), reading.target)
            if reading.hvac_mode in (HvacCmdMode.HEAT, HvacCmdMode.OFF)
            else None
        )
        # last_cmd BEFORE the call so a synchronous echo can be matched (09 Per-zone).
        zs.last_cmd = LastCommand(cmd.hvac_mode, cmd.target, now, reason)
        zs.in_flight = True
        zs.write_state = ZoneWriteState.PENDING
        self._write_times.setdefault(zs.entity_id, deque()).append(now)
        self.persist_zone(zs.entity_id)
        try:
            if cmd.hvac_mode == HvacCmdMode.OFF:
                await self._call(zs, "set_hvac_mode", {"hvac_mode": "off"}, ctx)
            else:
                if (
                    zs.profile == ZoneProfile.TADO_HOMEKIT
                    or reading.hvac_mode != HvacCmdMode.HEAT
                    or (previous is not None and previous.hvac_mode == HvacCmdMode.OFF)
                    or zs.dirty
                ):
                    await self._call(zs, "set_hvac_mode", {"hvac_mode": "heat"}, ctx)
                # Service temperatures are in HA's system unit (04 Conventions).
                assert cmd.target is not None
                temperature = to_service_temperature(
                    cmd.target, self._hass.config.units.temperature_unit
                )
                await self._call(
                    zs, "set_temperature", {"temperature": temperature}, ctx
                )
        except asyncio.CancelledError:
            zs.in_flight = False
            raise
        except Exception as err:
            zs.in_flight = False
            _LOGGER.warning(
                "Write to %s failed (attempt %s): %s",
                zs.entity_id,
                job.attempt + 1,
                err,
            )
            self._on_call_failed(zs, job, reason)
            return False
        zs.in_flight = False
        self._on_call_ok(zs, job, reason)
        return True

    def _remember_context(
        self, zs: ZoneRuntimeState, context_id: str, now: datetime
    ) -> None:
        ids = zs.own_context_ids
        ids[context_id] = now
        for old in [
            c
            for c, at in ids.items()
            if (now - at).total_seconds() > OWN_CONTEXT_MAX_AGE_S
        ]:
            del ids[old]
        while len(ids) > OWN_CONTEXT_MAX_IDS:
            del ids[next(iter(ids))]

    def _on_call_ok(self, zs: ZoneRuntimeState, job: _Job, reason: WriteReason) -> None:
        now = self._clock.now()
        settings = self._settings()
        zs.last_write_ok_at = now
        zs.dirty = False
        zs.user_pending = False
        zs.lease_due_at = (
            compute_lease_due(now, settings, zs.entity_id)
            if lease_renews(settings, zs.profile)
            else None
        )
        delay = float(settings["detection"]["verify_delay_s"])
        zs.verify_until = now + timedelta(seconds=delay)
        zs.write_state = ZoneWriteState.OK
        self.persist_zone(zs.entity_id)
        previous = self._timers.verify.pop(zs.entity_id, None)
        if previous is not None:
            previous()
        was_retry = job.verify_retry
        entity_id = zs.entity_id
        self._timers.verify[entity_id] = self._schedule(
            delay, lambda: self._verify(entity_id, was_retry, reason)
        )
        self._emit(WriterEventKind.WRITE_OK, zs, reason)

    def _on_call_failed(
        self, zs: ZoneRuntimeState, job: _Job, reason: WriteReason
    ) -> None:
        retries = int(self._settings()["writes"]["retries"])
        if job.attempt < retries:
            delay = _SERVICE_RETRY_DELAYS_S[min(job.attempt, 1)]
            job.attempt += 1
            job.force = True
            zs.write_state = ZoneWriteState.PENDING

            def _retry() -> None:
                self._timers.retry.pop(job.entity_id, None)
                if not self._stopped:
                    self._enqueue(job)
                    self._pump()

            previous = self._timers.retry.pop(job.entity_id, None)
            if previous is not None:
                previous[1]()
            self._timers.retry[job.entity_id] = (job, self._schedule(delay, _retry))
            return
        self._fail(zs, reason, "service")

    # --- verification --------------------------------------------------------------------

    def _verify(self, entity_id: str, was_retry: bool, reason: WriteReason) -> None:
        """Compare the actual state with ``last_cmd`` after ``verify_delay_s`` (09)."""
        self._timers.verify.pop(entity_id, None)
        zs = self._zones.get(entity_id)
        if zs is None or self._stopped or zs.last_cmd is None:
            return
        reading = read_zone_of(self._hass, entity_id)
        if not reading.available:
            if not zs.dirty:
                zs.dirty = True
                self.persist_zone(entity_id)
            return
        cmd = ZoneCommand(zs.last_cmd.hvac_mode, zs.last_cmd.target)
        tolerance = detection_tolerance(
            self._settings(), self._hass.config.units.temperature_unit
        )
        if command_matches(cmd, reading.hvac_mode, reading.target, tolerance):
            zs.last_verified_at = self._clock.now()
            zs.consecutive_failures = 0
            zs.write_state = ZoneWriteState.OK
            zs.accepted = ZoneCommand(
                HvacCmdMode(reading.hvac_mode),
                reading.target,  # type: ignore[arg-type]
            )
            self.persist_zone(entity_id)
            self._delete_issue(ISSUE_WRITE_FAILING_PREFIX, entity_id)
            self._emit(WriterEventKind.VERIFIED, zs, reason)
            return
        if not was_retry:
            self._enqueue(
                _Job(
                    entity_id,
                    zs.room_id,
                    WriteReason.VERIFY_RETRY,
                    force=True,
                    verify_retry=True,
                )
            )
            self._pump()
            return
        self._fail(zs, reason, "verification")

    def _fail(self, zs: ZoneRuntimeState, reason: WriteReason, why: str) -> None:
        zs.dirty = True
        zs.write_state = ZoneWriteState.FAILED
        zs.consecutive_failures += 1
        self.persist_zone(zs.entity_id)
        _LOGGER.warning(
            "Write to %s failed (%s, reason %s, %s in a row)",
            zs.entity_id,
            why,
            reason,
            zs.consecutive_failures,
        )
        if self._notice is not None:
            self._notice(
                NoticeCode.WRITE_FAILED,
                {
                    "entity_id": zs.entity_id,
                    "room_id": zs.room_id,
                    "reason": reason.value,
                    "cause": why,
                },
            )
        if (
            reason not in _LEASE_REASONS
            and zs.consecutive_failures >= WRITE_FAILING_ISSUE_AFTER
        ):
            self._create_issue(ISSUE_WRITE_FAILING_PREFIX, zs.entity_id)
        self._emit(WriterEventKind.WRITE_FAILED, zs, reason)

    # --- repairs ---------------------------------------------------------------------------

    def _create_issue(self, prefix: str, entity_id: str) -> None:
        ir.async_create_issue(
            self._hass,
            DOMAIN,
            f"{prefix}{entity_id}",
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=prefix.rstrip("_"),
            translation_placeholders={"entity_id": entity_id},
            config_entry_id=self._config_entry_id,
        )

    def _delete_issue(self, prefix: str, entity_id: str) -> None:
        ir.async_delete_issue(self._hass, DOMAIN, f"{prefix}{entity_id}")
