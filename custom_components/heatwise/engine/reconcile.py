"""Reconciliation: compare before write (09 § Reconciliation, ADR-017). Implements
:class:`Reconciler`.

Spec: ``docs/09-control-logic.md`` § Reconciliation (Triggers, Startup procedure,
Reconnect, Refinement for missed transitions RM-1/RM-2), § Zone readings (settle
window), § Write rules (``reconcile_pending`` gating); ADR-017; ``docs/04`` § zone_state
map, § Repairs (``zones_unavailable_<room_id>``, ``all_zones_unavailable``).

Coordinator wiring (wave 3)
---------------------------
1. Build the writer, lease manager and classifier first, then
   ``Reconciler(hass, clock, runtime.data, writer, target_engine,
   overrides=overrides, fallback=fallback, lease=lease, classifier=classifier,
   notice=..., config_entry_id=...)``.
2. ``await reconciler.async_start()`` (starts the unavailability-issue tracking).
3. At ``async_at_started`` call ``reconcile_room(room_id, ReconcileTrigger.STARTUP)``
   for every enabled room (rooms reconcile in parallel); after a room was created /
   restored / enabled / had zones added call ``writer.sync_zones()`` and then
   ``reconcile_room(room_id, ROOM_CREATED, zone_entity_ids=<added zones or None>)``;
   after an import ``IMPORT`` for the imported rooms.
4. Report every zone availability change with
   ``zone_availability_changed(entity_id, available)`` (from the coordinator's
   ``state_changed`` listener). The reconciler runs the settle window itself and then
   the reconnect (or the late startup) comparison. ``ZoneRuntimeState.available`` means
   "available **and settled**": False at once, True after ``detection.settle_s``.
5. ``await reconciler.async_stop()`` on unload.

How a comparison works (summary of 09)
--------------------------------------
``E0 = effective_target(room, now, exclude_rules={WINDOW})``. A zone that matches *E0*
is in sync (adopt: ``last_cmd`` set to the prepared *E0* when it differs, ``accepted`` =
reading, no write). Otherwise RM-1 (zone matches its persisted ``last_cmd``) or RM-2
(``tado_homekit``, the lease has lapsed, value = recorded fallback target) -> a missed
transition: ``reconcile_write`` of *E0*, **unless** another zone of the room has a real
mismatch. Otherwise a mismatch: one ``reconciled`` override (target = actual of the
mismatching zone with the latest ``last_changed``, sub-source from the trigger, until
next block) via :class:`OverrideApi`, and **no writes** to the room (anything queued by
the override creation is discarded with ``writer.discard_pending``). Compared zones lose
``reconcile_pending``; zones that were unavailable at ``detection.reconcile_timeout_s``
(or showed an implausible reading) stay locked and get a single-zone startup comparison
once available and settled. When no mismatch exists a ``reconcile_write`` evaluation is
requested for the in-sync zones so commands stored during reconciliation (FR-233) take
effect.

Decisions / notes
-----------------
* RM-2's "HA was down longer than ``lease.timer_min``" is approximated by
  ``now >= last_write_ok_at + lease.timer_min`` (no shutdown timestamp is stored; this is
  exactly "the lease has lapsed"). Without ``last_write_ok_at`` RM-2 cannot apply.
* Reconnect (09 Reconnect): match -> no correction (a ``dirty`` zone gets a same-value
  renewal); ``dirty`` zone still holding its accepted value -> write *E*
  (``reconcile_write``); anything else -> Tado fallback re-assert (TF-1..3, no burst
  signal here) or a ``reconciled`` override (sub-source ``reconnect``), nothing written.
* ``BURST`` runs the comparison immediately against *E* (no settle wait, RM off).
* Lease renewals of compared zones are decided by ``lease.arm_zone`` after the
  comparison: unknown/overdue -> renew now (same value, allowed by compare-before-write).
  When a reconciled override was created it passes ``defer_overdue=True`` instead, so
  nothing is written right after the mismatch (09 "NO writes"); the first renewal then
  falls one interval later and re-sends the room's *E* (= the override target), which
  for a multi-zone room also reaches siblings that held *E0* (09 says each zone
  re-sends "the value that zone actually holds"; the writer has no per-zone targets).
  Uncertain - flagged in the commit message.
* ``zones_unavailable_<room_id>`` / ``all_zones_unavailable`` Repairs issues are raised
  here (04 does not name an owner); wave 3's ``repairs.py`` may take that over, the
  issue ids are identical so it is idempotent.
"""

from __future__ import annotations

import asyncio
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import datetime, timedelta
import logging
from typing import Protocol

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_call_later, async_track_point_in_utc_time

from ..const import (
    DOMAIN,
    ISSUE_ALL_ZONES_UNAVAILABLE,
    ISSUE_ZONES_UNAVAILABLE_PREFIX,
    HvacCmdMode,
    LeaseMode,
    NoticeCode,
    OverrideSource,
    WriteReason,
    ZoneProfile,
)
from ..models import Room, StoreData
from .fallback import TadoFallbackRecognizer
from .types import (
    Clock,
    LastCommand,
    OverrideApi,
    OverrideRequest,
    ReconcileTrigger,
    TargetEngine,
    TargetRule,
    ZoneCommand,
    ZoneRuntimeState,
)
from .values import (
    NoticeSink,
    ZoneReading,
    command_matches,
    detection_tolerance,
    lease_renews,
    prepare_command,
    read_zone_of,
    reading_as_target,
    target_matches,
)
from .writer import ZoneWriterControl

_LOGGER = logging.getLogger(__name__)

__all__ = ["HeatwiseReconciler", "LeaseArming"]

# How long to wait before re-reading a zone whose reading was implausible at comparison
# time (module-local design constant, not a setting).
_RECHECK_S = 30.0

_STARTUP_LIKE = frozenset(
    {
        ReconcileTrigger.STARTUP,
        ReconcileTrigger.ROOM_CREATED,
        ReconcileTrigger.IMPORT,
    }
)


class LeaseArming(Protocol):
    """What the reconciler needs from the lease manager."""

    def arm_zone(self, entity_id: str, *, defer_overdue: bool = False) -> None:
        """(Re)arm the zone's renewal timer after it was compared."""


class CandidateCanceller(Protocol):
    """What the reconciler needs from the classifier."""

    def cancel_zone(self, entity_id: str) -> None:
        """Cancel the zone's pending external-change candidate."""


@dataclass(slots=True)
class _Run:
    room_id: str
    trigger: ReconcileTrigger
    zones: set[str]
    cancels: list[CALLBACK_TYPE] = field(default_factory=list)
    done: bool = False


class HeatwiseReconciler:
    """Implementation of :class:`Reconciler` (see the module docstring)."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        data: StoreData,
        writer: ZoneWriterControl,
        target_engine: TargetEngine,
        *,
        overrides: OverrideApi,
        fallback: TadoFallbackRecognizer,
        lease: LeaseArming | None = None,
        classifier: CandidateCanceller | None = None,
        notice: NoticeSink | None = None,
        config_entry_id: str | None = None,
    ) -> None:
        """Keep the collaborators; nothing runs until a trigger arrives."""
        self._hass = hass
        self._clock = clock
        self._data = data
        self._writer = writer
        self._target_engine = target_engine
        self._overrides = overrides
        self._fallback = fallback
        self._lease = lease
        self._classifier = classifier
        self._notice = notice
        self._config_entry_id = config_entry_id
        self._runs: dict[str, _Run] = {}
        self._requested: set[str] = set()
        self._reconciled: set[str] = set()
        self._since: dict[str, datetime] = {}
        self._settle_timers: dict[str, CALLBACK_TYPE] = {}
        self._recheck: dict[str, CALLBACK_TYPE] = {}
        self._waiters: list[tuple[str | None, asyncio.Future[None]]] = []
        self._unavailable_since: dict[str, datetime] = {}
        self._issue_timer: CALLBACK_TYPE | None = None
        self._issue_rooms: set[str] = set()
        self._all_issue = False

    # --- lifecycle ---------------------------------------------------------------------

    async def async_start(self) -> None:
        """Start tracking zone unavailability for the Repairs issues."""
        self._refresh_unavailable()

    async def async_stop(self) -> None:
        """Cancel every run, timer and waiter. Writes nothing."""
        for run in list(self._runs.values()):
            self._cancel_run(run)
        self._runs.clear()
        for cancel in list(self._settle_timers.values()):
            cancel()
        self._settle_timers.clear()
        for cancel in list(self._recheck.values()):
            cancel()
        self._recheck.clear()
        if self._issue_timer is not None:
            self._issue_timer()
            self._issue_timer = None
        for _room, fut in self._waiters:
            if not fut.done():
                fut.cancel()
        self._waiters.clear()

    # --- Protocol: queries -------------------------------------------------------------

    def is_reconciled(self, room_id: str) -> bool:
        """Return True once the room's startup/created reconciliation has completed."""
        return room_id in self._reconciled

    async def async_wait_reconciled(self, room_id: str | None = None) -> None:
        """Wait until the room (or every requested room) is reconciled."""
        if self._all_reconciled(room_id):
            return
        fut: asyncio.Future[None] = self._hass.loop.create_future()
        self._waiters.append((room_id, fut))
        await fut

    def _all_reconciled(self, room_id: str | None) -> bool:
        if room_id is not None:
            return room_id in self._reconciled
        return self._requested <= self._reconciled

    def _resolve_waiters(self) -> None:
        remaining: list[tuple[str | None, asyncio.Future[None]]] = []
        for room_id, fut in self._waiters:
            if fut.done():
                continue
            if self._all_reconciled(room_id):
                fut.set_result(None)
            else:
                remaining.append((room_id, fut))
        self._waiters = remaining

    # --- Protocol: mark dirty / availability ---------------------------------------------

    def mark_dirty(self, entity_id: str) -> None:
        """Flag a zone ``dirty`` and persist it (09 Write rules)."""
        zs = self._writer.zone_state(entity_id)
        if zs is None:
            return
        zs.dirty = True
        self._writer.persist_zone(entity_id)

    def zone_availability_changed(self, entity_id: str, available: bool) -> None:
        """Report an availability change (09 Zone readings, Reconnect)."""
        zs = self._writer.zone_state(entity_id)
        if zs is None:
            return
        cancel = self._settle_timers.pop(entity_id, None)
        if cancel is not None:
            cancel()
        if not available:
            zs.available = False
            self._since.pop(entity_id, None)
            if self._classifier is not None:
                self._classifier.cancel_zone(entity_id)
        else:
            self._since[entity_id] = self._clock.now()
            settle = float(self._data["settings"]["detection"]["settle_s"])

            @callback
            def _settled(_now: datetime) -> None:
                self._settle_timers.pop(entity_id, None)
                self._zone_settled(entity_id)

            if settle <= 0:
                self._zone_settled(entity_id)
            else:
                self._settle_timers[entity_id] = async_call_later(
                    self._hass, settle, _settled
                )
        self._refresh_unavailable()

    def _zone_settled(self, entity_id: str) -> None:
        zs = self._writer.zone_state(entity_id)
        if zs is None or not read_zone_of(self._hass, entity_id).available:
            return
        zs.available = True
        run = self._runs.get(zs.room_id)
        if run is not None and entity_id in run.zones:
            self._check_run(run)
            return
        room = self._room(zs.room_id)
        if room is None or not room["enabled"]:
            return
        if zs.reconcile_pending:
            self._compare_startup(
                room, [entity_id], ReconcileTrigger.STARTUP, single=True
            )
        else:
            self._compare_reconnect(room, [entity_id])

    # --- Protocol: reconcile_room ----------------------------------------------------------

    def reconcile_room(
        self,
        room_id: str,
        trigger: ReconcileTrigger,
        *,
        zone_entity_ids: Collection[str] | None = None,
    ) -> None:
        """Start (or restart) a reconciliation (non-blocking; see the module docstring)."""
        room = self._room(room_id)
        if room is None:
            return
        self._writer.sync_zones()
        all_ids = [z["entity_id"] for z in room["zones"]]
        scope = (
            all_ids
            if zone_entity_ids is None
            else [e for e in all_ids if e in zone_entity_ids]
        )
        previous = self._runs.pop(room_id, None)
        if previous is not None:
            self._cancel_run(previous)
        startup_like = trigger in _STARTUP_LIKE
        if startup_like:
            self._requested.add(room_id)
            if len(scope) == len(all_ids):
                self._reconciled.discard(room_id)
            for entity_id in scope:
                zs = self._writer.zone_state(entity_id)
                if zs is not None:
                    zs.reconcile_pending = True
        if not room["enabled"]:
            self._finish_room(room_id, startup_like)
            return
        if trigger == ReconcileTrigger.BURST:
            self._compare_room(room, scope, trigger, exclude_window=False)
            return
        run = _Run(room_id, trigger, set(scope))
        self._runs[room_id] = run
        timeout = float(self._data["settings"]["detection"]["reconcile_timeout_s"])
        if startup_like or trigger == ReconcileTrigger.RECONNECT:

            @callback
            def _timeout(_now: datetime) -> None:
                if self._runs.get(room_id) is run and not run.done:
                    self._complete(run)

            run.cancels.append(async_call_later(self._hass, timeout, _timeout))
        for entity_id in scope:
            self._plan_ready(run, entity_id)
        self._check_run(run)

    def _room(self, room_id: str) -> Room | None:
        room = self._data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            return None
        return room

    def _cancel_run(self, run: _Run) -> None:
        run.done = True
        for cancel in run.cancels:
            cancel()
        run.cancels.clear()

    # --- readiness (available + settled) ---------------------------------------------------

    def _ready_at(self, entity_id: str) -> datetime | None:
        """Return when the zone is settled, or None while it is unavailable."""
        reading = read_zone_of(self._hass, entity_id)
        if not reading.available:
            return None
        since = self._since.get(entity_id) or reading.last_changed
        if since is None:
            return self._clock.now()
        settle = int(self._data["settings"]["detection"]["settle_s"])
        return since + timedelta(seconds=settle)

    def _is_ready(self, entity_id: str) -> bool:
        ready_at = self._ready_at(entity_id)
        return ready_at is not None and self._clock.now() >= ready_at

    def _plan_ready(self, run: _Run, entity_id: str) -> None:
        ready_at = self._ready_at(entity_id)
        if ready_at is None or ready_at <= self._clock.now():
            return

        @callback
        def _check(_now: datetime) -> None:
            self._check_run(run)

        run.cancels.append(async_track_point_in_utc_time(self._hass, _check, ready_at))

    def _check_run(self, run: _Run) -> None:
        if run.done or self._runs.get(run.room_id) is not run:
            return
        if all(self._is_ready(e) for e in run.zones):
            self._complete(run)

    def _complete(self, run: _Run) -> None:
        self._cancel_run(run)
        if self._runs.get(run.room_id) is run:
            del self._runs[run.room_id]
        room = self._room(run.room_id)
        if room is None:
            return
        ready = [e for e in run.zones if self._is_ready(e)]
        if run.trigger == ReconcileTrigger.RECONNECT:
            self._compare_reconnect(room, ready)
        else:
            self._compare_startup(room, ready, run.trigger)
        if run.trigger in _STARTUP_LIKE:
            self._finish_room(run.room_id, True)

    def _finish_room(self, room_id: str, startup_like: bool) -> None:
        if startup_like:
            self._reconciled.add(room_id)
            self._resolve_waiters()

    # --- comparison helpers --------------------------------------------------------------

    def _limits_reading(self, entity_id: str) -> ZoneReading:
        return read_zone_of(self._hass, entity_id)

    def _usable(self, reading: ZoneReading) -> bool:
        return (
            reading.available
            and reading.plausible
            and reading.hvac_mode in (HvacCmdMode.HEAT, HvacCmdMode.OFF)
        )

    @staticmethod
    def _pair(reading: ZoneReading) -> ZoneCommand:
        mode = HvacCmdMode(reading.hvac_mode)
        return ZoneCommand(mode, reading.target if mode == HvacCmdMode.HEAT else None)

    def _emit(self, code: NoticeCode, data: dict[str, str]) -> None:
        if self._notice is not None:
            self._notice(code, data)

    def _compare_room(
        self,
        room: Room,
        zones: Collection[str],
        trigger: ReconcileTrigger,
        *,
        exclude_window: bool,
    ) -> None:
        """BURST path: compare against *E* now, mismatch -> reconciled override."""
        self._compare_startup(
            room,
            [e for e in zones if self._usable(self._limits_reading(e))],
            trigger,
            exclude_window=exclude_window,
            allow_missed=False,
        )

    def _compare_startup(
        self,
        room: Room,
        zones: Collection[str],
        trigger: ReconcileTrigger,
        *,
        single: bool = False,
        exclude_window: bool = True,
        allow_missed: bool = True,
    ) -> None:
        """The startup comparison of 09 (also ROOM_CREATED / IMPORT / late zones)."""
        room_id = room["id"]
        now = self._clock.now()
        settings = self._data["settings"]
        detection = settings["detection"]
        unit = self._hass.config.units.temperature_unit
        tolerance = detection_tolerance(settings, unit)
        effective = self._target_engine.effective_target(
            room_id,
            now,
            exclude_rules=(TargetRule.WINDOW,) if exclude_window else (),
        )
        in_sync: list[str] = []
        missed: list[str] = []
        mismatch: list[str] = []
        unusable: list[str] = []
        for entity_id in zones:
            zs = self._writer.zone_state(entity_id)
            if zs is None:
                continue
            reading = self._limits_reading(entity_id)
            if not self._usable(reading):
                unusable.append(entity_id)
                continue
            if effective.target is None:
                in_sync.append(entity_id)  # disabled/no target: nothing to compare
                continue
            if target_matches(
                effective.target,
                reading.hvac_mode,
                reading.target,
                profile=zs.profile,
                settings=settings,
                min_temp=reading.min_temp,
                max_temp=reading.max_temp,
                unit=unit,
            ):
                in_sync.append(entity_id)
            elif (
                allow_missed
                and trigger in _STARTUP_LIKE
                and detection["reconcile_missed_transitions"]
                and self._is_missed_transition(zs, reading, now, tolerance)
            ):
                missed.append(entity_id)
            else:
                mismatch.append(entity_id)

        has_reconciled_override = False
        if single:
            active = self._overrides.get_active(room["id"], now)
            has_reconciled_override = (
                active is not None and active["source"] == OverrideSource.RECONCILED
            )
        if single and missed and has_reconciled_override:
            mismatch.extend(missed)  # 09: only when R has no reconciled override
            missed = []

        if mismatch:
            self._create_reconciled(room_id, mismatch, trigger)
        elif missed:
            self._writer.request_write(
                room_id, WriteReason.RECONCILE_WRITE, zone_entity_ids=missed
            )

        for entity_id in [*in_sync, *missed, *mismatch]:
            zs = self._writer.zone_state(entity_id)
            if zs is None:
                continue
            reading = self._limits_reading(entity_id)
            zs.accepted = self._pair(reading)
            zs.reconcile_pending = False
            if entity_id in in_sync and effective.target is not None:
                cmd = prepare_command(
                    effective.target,
                    profile=zs.profile,
                    settings=settings,
                    min_temp=reading.min_temp,
                    max_temp=reading.max_temp,
                )
                if zs.last_cmd is None or not command_matches(
                    ZoneCommand(zs.last_cmd.hvac_mode, zs.last_cmd.target),
                    cmd.hvac_mode.value,
                    cmd.target,
                    tolerance,
                ):
                    zs.last_cmd = LastCommand(
                        cmd.hvac_mode, cmd.target, now, WriteReason.RECONCILE_WRITE
                    )
            self._writer.persist_zone(entity_id)
        if not mismatch and in_sync:
            # Stored commands (FR-233) and the window rule (E != E0) take effect now.
            self._writer.request_write(
                room_id, WriteReason.RECONCILE_WRITE, zone_entity_ids=in_sync
            )
        if self._lease is not None:
            for entity_id in [*in_sync, *missed, *mismatch]:
                self._lease.arm_zone(entity_id, defer_overdue=bool(mismatch))
        if unusable:
            self._schedule_recheck(room_id, unusable, trigger)

    def _is_missed_transition(
        self,
        zs: ZoneRuntimeState,
        reading: ZoneReading,
        now: datetime,
        tolerance: float,
    ) -> bool:
        """RM-1 / RM-2 (09 Refinement for missed transitions)."""
        if zs.last_cmd is not None and command_matches(
            ZoneCommand(zs.last_cmd.hvac_mode, zs.last_cmd.target),
            reading.hvac_mode,
            reading.target,
            tolerance,
        ):
            return True  # RM-1
        if zs.profile != ZoneProfile.TADO_HOMEKIT or zs.last_write_ok_at is None:
            return False
        timer = timedelta(minutes=int(self._data["settings"]["lease"]["timer_min"]))
        if now < zs.last_write_ok_at + timer:
            return False
        target = self._fallback.fallback_target(zs.room_id, now)
        return (
            target is not None
            and reading.hvac_mode == HvacCmdMode.HEAT
            and reading.target is not None
            and abs(reading.target - target) <= tolerance + 1e-9
        )  # RM-2

    def _create_reconciled(
        self, room_id: str, mismatch: list[str], trigger: ReconcileTrigger
    ) -> None:
        """One ``reconciled`` override from the latest-changed mismatching zone; no writes."""
        settings = self._data["settings"]
        best: tuple[datetime, str, ZoneReading] | None = None
        for entity_id in mismatch:
            reading = self._limits_reading(entity_id)
            changed = reading.last_changed or self._clock.now()
            if best is None or changed >= best[0]:
                best = (changed, entity_id, reading)
        if best is None:
            return
        _changed, entity_id, reading = best
        zs = self._writer.zone_state(entity_id)
        value = reading_as_target(
            reading.hvac_mode or "",
            reading.target,
            profile=zs.profile if zs else ZoneProfile.GENERIC,
            settings=settings,
            unit=self._hass.config.units.temperature_unit,
        )
        if value is None:
            return
        self._overrides.create(
            OverrideRequest(
                room_id=room_id,
                source=OverrideSource.RECONCILED,
                target=value,
                sub_source=trigger.sub_source,
                origin_zone=entity_id,
            )
        )
        # 09: NO writes to the room's zones after a reconciliation mismatch.
        self._writer.discard_pending(room_id)
        self._emit(
            NoticeCode.RECONCILED_OVERRIDE,
            {
                "room_id": room_id,
                "entity_id": entity_id,
                "sub_source": trigger.sub_source.value,
            },
        )

    def _schedule_recheck(
        self, room_id: str, entity_ids: list[str], trigger: ReconcileTrigger
    ) -> None:
        """Zones with an implausible reading stay pending and are compared again soon."""
        previous = self._recheck.pop(room_id, None)
        if previous is not None:
            previous()

        @callback
        def _again(_now: datetime) -> None:
            self._recheck.pop(room_id, None)
            room = self._room(room_id)
            if room is None or not room["enabled"]:
                return
            pending = [
                e
                for e in entity_ids
                if (zs := self._writer.zone_state(e)) is not None
                and zs.reconcile_pending
                and self._is_ready(e)
            ]
            if pending:
                self._compare_startup(room, pending, trigger, single=True)

        self._recheck[room_id] = async_call_later(self._hass, _RECHECK_S, _again)

    # --- reconnect (09 Reconnect) ------------------------------------------------------------

    def _compare_reconnect(self, room: Room, zones: Collection[str]) -> None:
        room_id = room["id"]
        now = self._clock.now()
        settings = self._data["settings"]
        unit = self._hass.config.units.temperature_unit
        tolerance = detection_tolerance(settings, unit)
        effective = self._target_engine.effective_target(room_id, now)
        for entity_id in zones:
            zs = self._writer.zone_state(entity_id)
            if zs is None:
                continue
            reading = self._limits_reading(entity_id)
            if not self._usable(reading):
                continue
            pair = self._pair(reading)
            if effective.target is None:
                zs.accepted = pair
                continue
            if target_matches(
                effective.target,
                reading.hvac_mode,
                reading.target,
                profile=zs.profile,
                settings=settings,
                min_temp=reading.min_temp,
                max_temp=reading.max_temp,
                unit=unit,
            ):
                # 1. Match: no correction; a dirty zone gets a same-value renewal.
                if zs.dirty:
                    if lease_renews(settings, zs.profile):
                        self._writer.request_write(
                            room_id,
                            WriteReason.LEASE_NUDGE
                            if settings["lease"]["mode"] == LeaseMode.RENEW_NUDGE
                            else WriteReason.LEASE,
                            zone_entity_ids=[entity_id],
                        )
                    else:
                        zs.dirty = False
                zs.accepted = pair
            elif (
                zs.dirty
                and zs.accepted is not None
                and _same_pair(zs.accepted, pair, tolerance)
            ):
                # 2. The integration's own pending write: complete it.
                self._writer.request_write(
                    room_id, WriteReason.RECONCILE_WRITE, zone_entity_ids=[entity_id]
                )
            elif self._fallback.is_tado_fallback(
                zs, reading.hvac_mode, reading.target, now, unit=unit
            ):
                # 3a. Tado fallback (TF-1..TF-3): re-assert.
                zs.accepted = pair
                self._writer.request_write(
                    room_id,
                    WriteReason.TADO_FALLBACK_REASSERT,
                    zone_entity_ids=[entity_id],
                )
                self._emit(
                    NoticeCode.TADO_FALLBACK_REASSERTED,
                    {"room_id": room_id, "entity_id": entity_id},
                )
            else:
                # 3b. Any other mismatch: reconciled override, nothing written.
                zs.accepted = pair
                self._create_reconciled(
                    room_id, [entity_id], ReconcileTrigger.RECONNECT
                )
            self._writer.persist_zone(entity_id)
            if self._lease is not None:
                self._lease.arm_zone(entity_id)

    # --- Repairs: zones unavailable --------------------------------------------------------

    def _refresh_unavailable(self) -> None:
        """Track all-zones-unavailable per room and house-wide (04 Repairs)."""
        now = self._clock.now()
        threshold = timedelta(
            minutes=int(
                self._data["settings"]["detection"]["zones_unavailable_issue_min"]
            )
        )
        rooms = [
            r
            for r in self._data["rooms"].values()
            if r["deleted_at"] is None and r["enabled"] and r["zones"]
        ]
        down: dict[str, datetime] = {}
        for room in rooms:
            if all(
                not read_zone_of(self._hass, z["entity_id"]).available
                for z in room["zones"]
            ):
                down[room["id"]] = self._unavailable_since.get(room["id"], now)
        self._unavailable_since = down
        overdue = {rid for rid, since in down.items() if now - since >= threshold}
        every = bool(rooms) and len(overdue) == len(rooms)
        if self._issue_timer is not None:
            self._issue_timer()
            self._issue_timer = None
        if every:
            ir.async_create_issue(
                self._hass,
                DOMAIN,
                ISSUE_ALL_ZONES_UNAVAILABLE,
                is_fixable=False,
                severity=ir.IssueSeverity.CRITICAL,
                translation_key=ISSUE_ALL_ZONES_UNAVAILABLE,
                config_entry_id=self._config_entry_id,
            )
            self._all_issue = True
            overdue_for_rooms: set[str] = set()  # replaces the per-room issues
        else:
            if self._all_issue:
                ir.async_delete_issue(self._hass, DOMAIN, ISSUE_ALL_ZONES_UNAVAILABLE)
                self._all_issue = False
            overdue_for_rooms = overdue
        for room in rooms:
            issue_id = f"{ISSUE_ZONES_UNAVAILABLE_PREFIX}{room['id']}"
            if room["id"] in overdue_for_rooms:
                ir.async_create_issue(
                    self._hass,
                    DOMAIN,
                    issue_id,
                    is_fixable=False,
                    severity=ir.IssueSeverity.ERROR,
                    translation_key=ISSUE_ZONES_UNAVAILABLE_PREFIX.rstrip("_"),
                    translation_placeholders={"room": room["name"]},
                    config_entry_id=self._config_entry_id,
                )
                self._issue_rooms.add(room["id"])
            elif room["id"] in self._issue_rooms:
                ir.async_delete_issue(self._hass, DOMAIN, issue_id)
                self._issue_rooms.discard(room["id"])
        for room_id in [r for r in self._issue_rooms if r not in overdue_for_rooms]:
            ir.async_delete_issue(
                self._hass, DOMAIN, f"{ISSUE_ZONES_UNAVAILABLE_PREFIX}{room_id}"
            )
            self._issue_rooms.discard(room_id)
        pending_due = [
            since + threshold for rid, since in down.items() if rid not in overdue
        ]
        if pending_due:

            @callback
            def _again(_now: datetime) -> None:
                self._issue_timer = None
                self._refresh_unavailable()

            self._issue_timer = async_track_point_in_utc_time(
                self._hass, _again, min(pending_due)
            )


def _same_pair(a: ZoneCommand, b: ZoneCommand, tolerance: float) -> bool:
    if a.hvac_mode != b.hvac_mode:
        return False
    if a.hvac_mode == HvacCmdMode.OFF:
        return True
    if a.target is None or b.target is None:
        return a.target is b.target
    return abs(a.target - b.target) <= tolerance + 1e-9
