"""The coordinator: wires the pure engine (p4) and the write path (p5) into a running
integration (04 § Lifecycle; 09 § Write rules, § Reconciliation).

Construction and start order (``async_start``): schedule book -> override manager ->
effective-target engine -> writer -> lease manager -> classifier -> reconciler; the
reconciler's startup comparison runs at HA started (``async_started``, via
``homeassistant.helpers.start.async_at_started`` in ``__init__.py``) and never blocks
setup (NFR-009). ``async_stop`` stops them in reverse order and writes nothing to any
zone (FR-110, 04 ``async_unload_entry``).

Triggers (09 § When writes happen) and who raises them:

=======================================  =========================================
Block transition                         one HA timer at the earliest next boundary
                                         across rooms (``next_boundary``), re-planned
                                         after each firing, schedule edit, room change
                                         and time-zone change (FR-204)
Override created / replaced / ended /    the override manager's change listener ->
Resume / boost / expiry                  ``writer.request_write`` (reason and
                                         ``exclude_zone`` come from the change); a
                                         second timer at ``next_expiry()`` calls
                                         ``expire_due`` (FR-212)
Global mode change                       :meth:`mode_changed`
Settings / schedule edit                 :meth:`settings_changed`, :meth:`schedule_changed`
Zone state / availability                one ``state_changed`` subscription over zones
                                         and room sensors -> reconciler availability
                                         + ``room_state`` fan-out
Room added / changed / removed           :class:`RoomLifecycle` methods below
=======================================  =========================================

Everything a client or entity needs is reached from here: ``coordinator.service`` (the
service layer), ``coordinator.rooms`` (room operations), ``coordinator.hub``
(subscriptions) and ``coordinator.builder`` (state payloads). ``runtime.engine`` holds the
engine objects as an :class:`EngineObjects`.

Requirements: FR-109/NFR-101 (runtime room changes), FR-110 (no zone write on delete or
unload), FR-204 (planned per boundary, no polling), FR-207 (schedule edits), FR-212,
FR-217 (mode change), FR-231..FR-234 (reconciliation triggers), FR-233 (commands stored
during reconciliation: the writer skips ``reconcile_pending`` zones), NFR-009.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
import copy
from dataclasses import dataclass
from datetime import datetime, timedelta
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.core import CALLBACK_TYPE, Context, Event, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import (
    async_track_point_in_utc_time,
    async_track_state_change_event,
    async_track_time_interval,
)

from ..const import (
    ARCHIVE_PURGE_INTERVAL_H,
    SIGNAL_GLOBAL_UPDATED,
    SIGNAL_ROOM_ADDED,
    SIGNAL_ROOM_REMOVED,
    ConfigChangeKind,
    GlobalMode,
    HousePresence,
    ModeSource,
    NoticeCode,
    WriteReason,
    ZoneProfile,
    signal_room_updated,
)
from ..models import Room
from ..repairs import (
    async_clear_tado_settings_check,
    async_clear_zone_missing,
    async_raise_tado_settings_check,
    async_raise_zone_missing,
)
from ..rooms import RoomManager
from .classifier import ExternalChangeClassifier
from .clock import HassClock
from .events import StateBuilder, SubscriptionHub
from .fallback import TadoFallbackRecognizer
from .lease import LeaseManager
from .overrides import OverrideChange, OverrideManager
from .presence import (
    ParticipantObservation,
    ParticipantStatus,
    PresenceEngine,
    arrival_lift_active,
    decide_mode,
)
from .presence.ha_source import HaPersonSource
from .reconcile import HeatwiseReconciler
from .schedule import ScheduleBook
from .service import HeatwiseService
from .target import EffectiveTargetEngine
from .types import Clock, ReconcileTrigger
from .values import read_zone
from .writer import HeatwiseZoneWriter, WriterEvent

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry

    from ..runtime import HeatwiseRuntime

_LOGGER = logging.getLogger(__name__)

__all__ = ["EngineObjects", "HeatwiseCoordinator", "ImportApplyResult"]


@dataclass(slots=True)
class EngineObjects:
    """The engine objects, kept in ``runtime.engine`` for entities and tests."""

    schedules: ScheduleBook
    overrides: OverrideManager
    target: EffectiveTargetEngine
    writer: HeatwiseZoneWriter
    lease: LeaseManager
    fallback: TadoFallbackRecognizer
    classifier: ExternalChangeClassifier
    reconciler: HeatwiseReconciler


@dataclass(slots=True)
class ImportApplyResult:
    """What :meth:`HeatwiseCoordinator.async_apply_import` changed at runtime.

    ``added``/``removed``/``changed`` concern *running* rooms (active and enabled):
    started, stopped (archived, disabled or gone) and running before and after with
    different content (room fields or schedules). ``new_active`` / ``archived`` concern
    active rooms (entities created / removed).
    """

    added: list[str]
    removed: list[str]
    changed: list[str]
    archived: list[str]
    new_active: list[str]


_IMPORT_IGNORED_FIELDS = frozenset({"revision", "created_at", "updated_at"})


def _room_signature(
    room: Mapping[str, Any], schedules: Mapping[str, Any]
) -> tuple[dict[str, Any], Any, Any]:
    """Return the content that matters for a re-evaluation: room fields and week plans."""
    fields = {k: v for k, v in room.items() if k not in _IMPORT_IGNORED_FIELDS}
    plans = tuple(
        (schedules.get(room[key]) or {}).get("days")
        for key in ("schedule_id", "fallback_schedule_id")
        if room.get(key)
    )
    return fields, *plans


class HeatwiseCoordinator:
    """Owns the engine objects, the timers and the HA listeners of one loaded entry."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        runtime: HeatwiseRuntime,
        *,
        clock: Clock | None = None,
    ) -> None:
        """Build (but do not start) every component."""
        self.hass = hass
        self.entry = entry
        self.runtime = runtime
        self.clock: Clock = clock or HassClock()
        data = runtime.data

        self.schedules = ScheduleBook.from_runtime(runtime, self.clock)
        self.overrides = OverrideManager.from_runtime(
            runtime,
            self.clock,
            self.schedules,
            # late-bound: the builder is created after the override manager
            range_provider=lambda room_id: self.builder.room_range(room_id),  # noqa: PLW0108
        )
        self.presence = PresenceEngine(
            data["settings"]["presence"]["approach_timeout_min"]
        )
        self.house_presence = HousePresence.UNKNOWN
        self.target_engine = EffectiveTargetEngine.from_runtime(
            runtime,
            self.clock,
            self.schedules,
            self.overrides,
            arrival_lift=self.arrival_lift,
        )
        self.writer = HeatwiseZoneWriter(
            hass,
            self.clock,
            data,
            self.target_engine,
            save=runtime.async_schedule_save,
            config_entry_id=entry.entry_id,
            notice=self._notice,
        )
        self.fallback = TadoFallbackRecognizer(self.clock, data, self.schedules)
        self.lease = LeaseManager(
            hass,
            self.clock,
            data,
            self.writer,
            config_entry_id=entry.entry_id,
            notice=self._notice,
        )
        self.classifier = ExternalChangeClassifier(
            hass,
            self.clock,
            data,
            self.writer,
            self.target_engine,
            overrides=self.overrides,
            fallback=self.fallback,
            notice=self._notice,
        )
        self.reconciler = HeatwiseReconciler(
            hass,
            self.clock,
            data,
            self.writer,
            self.target_engine,
            overrides=self.overrides,
            fallback=self.fallback,
            lease=self.lease,
            classifier=self.classifier,
            notice=self._notice,
            config_entry_id=entry.entry_id,
        )
        self.builder = StateBuilder(
            hass,
            runtime,
            self.clock,
            self.schedules,
            self.overrides,
            self.target_engine,
            self.writer,
        )
        self.builder.presence_provider = self.presence_view
        self.hub = SubscriptionHub(hass, self.clock, self.builder)
        self.rooms = RoomManager(hass, entry, runtime, self.clock, self)
        self.service = HeatwiseService(hass, self)

        self._stopped = True
        self._started = False
        self._active_context: Context | None = None
        self._unsubs: list[CALLBACK_TYPE] = []
        self._states_unsub: CALLBACK_TYPE | None = None
        self._transition_cancel: CALLBACK_TYPE | None = None
        self._expiry_cancel: CALLBACK_TYPE | None = None
        self._presence_cancel: CALLBACK_TYPE | None = None
        self._presence_source: HaPersonSource | None = None
        self._presence_cfg_key: tuple[Any, ...] = ()
        self._retention_cancel: CALLBACK_TYPE | None = None
        self._boundaries: dict[str, datetime] = {}
        self._deferred: dict[str | None, list[Callable[[], None]]] = {}
        self._entity_rooms: dict[str, set[str]] = {}
        self._zone_ids: set[str] = set()
        self._available: dict[str, bool] = {}

    # --- lifecycle ---------------------------------------------------------------------

    @property
    def engine(self) -> EngineObjects:
        """Return the engine objects (also stored in ``runtime.engine``)."""
        return EngineObjects(
            self.schedules,
            self.overrides,
            self.target_engine,
            self.writer,
            self.lease,
            self.fallback,
            self.classifier,
            self.reconciler,
        )

    async def async_start(self) -> None:
        """Start the engine components and listeners. Never waits for zones (NFR-009).

        Persisted overrides whose end passed while HA was down are discarded first
        (FR-213), then writer, lease, classifier and reconciler start in that order
        (every zone starts ``reconcile_pending``). The startup comparison itself is kicked
        by :meth:`async_started`.
        """
        self._stopped = False
        self.overrides.restore_persisted()
        await self.writer.async_start()
        await self.lease.async_start()
        await self.classifier.async_start()
        await self.reconciler.async_start()
        self._unsubs.append(self.overrides.add_listener(self._on_override_change))
        self._unsubs.append(self.writer.add_listener(self._on_writer_event))
        self._unsubs.append(
            self.hass.bus.async_listen(EVENT_CORE_CONFIG_UPDATE, self._on_core_config)
        )
        self._refresh_entity_listeners()
        self._start_presence()
        self.evaluate_issues()

    @callback
    def async_started(self, _hass: HomeAssistant | None = None) -> None:
        """HA has started (or the entry was set up while running): reconcile and plan.

        04 Lifecycle: per-room reconciliation (waits for zones + settle, compares, no
        write on mismatch; timed-out zones keep ``reconcile_pending``), then the block
        transition and override-expiry timers and the archive retention job.
        """
        if self._stopped or self._started:
            return
        self._started = True
        for room in self.rooms.active_rooms():
            self.reconciler.reconcile_room(room["id"], ReconcileTrigger.STARTUP)
        self._plan_transition_timer()
        self._plan_expiry_timer()
        self._retention_cancel = async_track_time_interval(
            self.hass,
            self._on_retention,
            timedelta(hours=ARCHIVE_PURGE_INTERVAL_H),
        )
        self.entry.async_create_background_task(
            self.hass, self.rooms.async_purge_expired(), "heatwise_archive_purge"
        )

    async def async_stop(self) -> None:
        """Cancel timers and listeners and stop the engine. Writes nothing to zones."""
        self._stopped = True
        self._started = False
        for cancel in (
            self._transition_cancel,
            self._expiry_cancel,
            self._retention_cancel,
            self._states_unsub,
            self._presence_cancel,
        ):
            if cancel is not None:
                cancel()
        self._transition_cancel = None
        self._expiry_cancel = None
        self._retention_cancel = None
        self._states_unsub = None
        self._presence_cancel = None
        self._stop_presence_source()
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()
        self.hub.async_stop()
        await self.reconciler.async_stop()
        await self.classifier.async_stop()
        await self.lease.async_stop()
        await self.writer.async_stop()

    @callback
    def _on_retention(self, _now: datetime) -> None:
        self.entry.async_create_background_task(
            self.hass, self.rooms.async_purge_expired(), "heatwise_archive_purge"
        )

    # --- helpers shared with the room manager and the service -------------------------

    @contextmanager
    def command_context(self, context: Context | None) -> Iterator[None]:
        """Make ``context`` the triggering context of writes requested in the block.

        The override manager notifies synchronously, so the listener reads the caller's
        context from here and hands it to ``writer.request_write`` (NFR-012).
        """
        previous = self._active_context
        self._active_context = context
        try:
            yield
        finally:
            self._active_context = previous

    def _enabled_room_ids(self) -> list[str]:
        return [r["id"] for r in self.rooms.active_rooms() if r["enabled"]]

    def _reconciled(self, room_id: str | None) -> bool:
        """Return True when the room (``None``: every enabled room) is reconciled."""
        rooms = [room_id] if room_id is not None else self._enabled_room_ids()
        return all(self.reconciler.is_reconciled(r) for r in rooms)

    def run_or_defer(self, room_id: str | None, action: Callable[[], None]) -> bool:
        """Run ``action`` now, or after the room's reconciliation has completed.

        FR-233/OV-6: control commands received while a room has not been reconciled are
        accepted and stored, and take effect afterwards. The reconciliation compares each
        zone with the effective target *including* the room's override and would replace
        an override the zone does not hold yet with a ``reconciled`` one, so a command is
        held back and applied right after the room is marked reconciled. ``room_id=None``
        waits for every enabled room (global mode, resume all). Returns True when the
        action was deferred. Validation errors must be raised by the caller *before*
        deferring; an error of a deferred action is logged.
        """
        if self._stopped or self._reconciled(room_id):
            action()
            return False
        pending = self._deferred.setdefault(room_id, [])
        pending.append(action)
        if len(pending) == 1:
            self.entry.async_create_background_task(
                self.hass, self._run_deferred(room_id), "heatwise_deferred_command"
            )
        return True

    async def _run_deferred(self, room_id: str | None) -> None:
        """Wait for the reconciliation, then run the commands held back for it."""
        if room_id is None:
            for target in self._enabled_room_ids():
                await self.reconciler.async_wait_reconciled(target)
        else:
            await self.reconciler.async_wait_reconciled(room_id)
        for action in self._deferred.pop(room_id, []):
            try:
                action()
            except Exception:
                _LOGGER.exception("Deferred Heatwise command failed")

    def _room_changed(self, room_id: str) -> None:
        """Fan a room's change out to subscribers (throttled) and entities."""
        if self._stopped:
            return
        self.hub.room_changed(room_id)
        async_dispatcher_send(self.hass, signal_room_updated(room_id))

    def _notice(self, code: NoticeCode, data: Mapping[str, Any]) -> None:
        self.hub.notice(code, data)

    def config_changed(self, what: ConfigChangeKind, ids: list[str]) -> None:
        """Bump ``meta.config_revision`` and push a ``config`` event (04 meta object)."""
        meta = self.runtime.data["meta"]
        meta["config_revision"] += 1
        self.hub.config_changed(what, ids)

    # --- override, writer and entity events -------------------------------------------

    def _on_override_change(self, change: OverrideChange) -> None:
        """Override created/ended/...: request the write and refresh state and timers."""
        if self._stopped:
            return
        room_id = change.room_id
        if change.write_reason is not None:
            zones: list[str] | None = None
            if change.exclude_zone is not None:
                # External override: the origin zone already holds the value, so only
                # the other zones are written (``override_propagate``, OV-5).
                zones = [
                    z
                    for z in self.writer.zone_ids_for_room(room_id)
                    if z != change.exclude_zone
                ]
            if zones is None or zones:
                self.writer.request_write(
                    room_id,
                    change.write_reason,
                    zone_entity_ids=zones,
                    user_initiated=change.user_initiated,
                    context=self._active_context,
                )
        self._plan_expiry_timer()
        self._room_changed(room_id)

    def _on_writer_event(self, event: WriterEvent) -> None:
        self._room_changed(event.room_id)

    def _refresh_entity_listeners(self) -> None:
        """(Re)subscribe to the zones and room sensors of the active rooms."""
        if self._states_unsub is not None:
            self._states_unsub()
            self._states_unsub = None
        self._entity_rooms = {}
        zone_ids: set[str] = set()
        for room in self.rooms.active_rooms():
            for zone in room["zones"]:
                zone_ids.add(zone["entity_id"])
                self._entity_rooms.setdefault(zone["entity_id"], set()).add(room["id"])
            sensors = room["sensors"]
            for entity_id in (sensors["temperature"], sensors["humidity"]):
                if entity_id:
                    self._entity_rooms.setdefault(entity_id, set()).add(room["id"])
        self._zone_ids = zone_ids
        self._available = {
            e: self._available.get(e, read_zone(self.hass.states.get(e)).available)
            for e in zone_ids
        }
        if self._entity_rooms and not self._stopped:
            self._states_unsub = async_track_state_change_event(
                self.hass, list(self._entity_rooms), self._on_entity_state
            )

    @callback
    def _on_entity_state(self, event: Event) -> None:
        """A zone or room sensor changed: feed availability and refresh room state."""
        if self._stopped:
            return
        entity_id = event.data["entity_id"]
        if entity_id in self._zone_ids:
            available = read_zone(event.data["new_state"]).available
            if self._available.get(entity_id) != available:
                self._available[entity_id] = available
                self.reconciler.zone_availability_changed(entity_id, available)
        for room_id in self._entity_rooms.get(entity_id, ()):
            self._room_changed(room_id)

    # --- timers ------------------------------------------------------------------------

    def _plan_transition_timer(self) -> None:
        """Plan one timer at the earliest next block boundary across rooms (FR-204)."""
        if self._transition_cancel is not None:
            self._transition_cancel()
            self._transition_cancel = None
        if self._stopped or not self._started:
            return
        now = self.clock.now()
        self._boundaries = {}
        for room_id in self._enabled_room_ids():
            at = self.schedules.next_boundary(room_id, now)
            if at is not None:
                self._boundaries[room_id] = at
        if self._boundaries:
            self._transition_cancel = async_track_point_in_utc_time(
                self.hass, self._on_transition, min(self._boundaries.values())
            )

    @callback
    def _on_transition(self, _now: datetime) -> None:
        """A block boundary was reached: evaluate the rooms whose boundary passed."""
        self._transition_cancel = None
        if self._stopped:
            return
        now = self.clock.now()
        for room_id, at in list(self._boundaries.items()):
            if at <= now:
                # The writer writes only if E differs from the zone's last command.
                self.writer.request_write(room_id, WriteReason.TRANSITION)
                self._room_changed(room_id)
        self._plan_transition_timer()

    def _plan_expiry_timer(self) -> None:
        """Plan the timer at the earliest override ``ends_at`` (FR-212)."""
        if self._expiry_cancel is not None:
            self._expiry_cancel()
            self._expiry_cancel = None
        if self._stopped or not self._started:
            return
        at = self.overrides.next_expiry()
        if at is not None:
            self._expiry_cancel = async_track_point_in_utc_time(
                self.hass, self._on_expiry, at
            )

    @callback
    def _on_expiry(self, _now: datetime) -> None:
        """An override ended: the manager notifies, the listener requests the write."""
        self._expiry_cancel = None
        if self._stopped:
            return
        self.overrides.expire_due()
        self._plan_expiry_timer()

    @callback
    def _on_core_config(self, event: Event) -> None:
        """HA's time zone changed: re-plan every timer (09 Time zone and DST).

        Block starts are local wall-clock times, so the scheduled target at this instant
        may differ now; every room is evaluated (the writer writes only on a change).
        """
        if self._stopped:
            return
        if event.data.get("time_zone") is not None:
            self._plan_transition_timer()
            self._plan_expiry_timer()
            for room_id in self._enabled_room_ids():
                self.writer.request_write(room_id, WriteReason.TRANSITION)
                self._room_changed(room_id)

    # --- presence (ADR-021; 09 Presence and away; FR-302..FR-313, FR-330..FR-333) -------

    def arrival_lift(self) -> bool:
        """Return True while the arrival lift applies (FR-313; used by the target engine)."""
        glob = self.runtime.data["global"]
        return arrival_lift_active(
            GlobalMode(glob["mode"]),
            ModeSource(glob["mode_source"]),
            self.house_presence,
            auto_mode=bool(self.runtime.data["settings"]["presence"]["auto_mode"]),
        )

    def presence_view(self) -> tuple[HousePresence, list[ParticipantStatus]]:
        """Return the house presence and the participants (``GlobalState``), in order."""
        order = self.runtime.data["settings"]["presence"]["participants"]
        statuses = self.presence.statuses
        return self.house_presence, [statuses[p] for p in order if p in statuses]

    def _presence_key(self) -> tuple[Any, ...]:
        cfg = self.runtime.data["settings"]["presence"]
        return (
            tuple(cfg["participants"]),
            cfg["approach_zone"],
            cfg["approach_timeout_min"],
        )

    def _stop_presence_source(self) -> None:
        if self._presence_source is not None:
            self._presence_source.stop()
            self._presence_source.set_change_callback(None)
            self._presence_source = None

    def _start_presence(self) -> None:
        """(Re)build the presence engine and source from the settings (a resync).

        The first observation is a resync (FR-304: never ``approaching``); house presence
        is recomputed from Home Assistant, never persisted (04).
        """
        self._stop_presence_source()
        cfg = self.runtime.data["settings"]["presence"]
        self._presence_cfg_key = self._presence_key()
        self.presence = PresenceEngine(cfg["approach_timeout_min"])
        source = HaPersonSource(
            self.hass, self.clock, cfg["participants"], cfg["approach_zone"]
        )
        source.set_change_callback(self._on_presence_observation)
        self._presence_source = source
        source.start()
        now = self.clock.now()
        for obs in source.observations():
            self.presence.update_participant(obs, now)
        self._presence_evaluate()

    @callback
    def _on_presence_observation(self, obs: ParticipantObservation) -> None:
        if self._stopped:
            return
        self.presence.update_participant(obs, self.clock.now())
        self._presence_evaluate()

    @callback
    def _on_presence_deadline(self, _now: datetime) -> None:
        self._presence_cancel = None
        if self._stopped:
            return
        self.presence.expire_due(self.clock.now())
        self._presence_evaluate()

    def _plan_presence_timer(self) -> None:
        if self._presence_cancel is not None:
            self._presence_cancel()
            self._presence_cancel = None
        deadline = self.presence.next_deadline()
        if deadline is not None and not self._stopped:
            self._presence_cancel = async_track_point_in_utc_time(
                self.hass, self._on_presence_deadline, deadline
            )

    def _presence_evaluate(self) -> None:
        """Aggregate, decide the mode (FR-311/312), apply it and refresh clients.

        Status and aggregation run whatever ``presence.auto_mode`` says; only the mode
        change itself is gated (``decide_mode``). Off is never changed (FR-212).
        """
        self._plan_presence_timer()
        data = self.runtime.data
        glob = data["global"]
        lift_before = self.arrival_lift()
        house = self.presence.aggregate()
        decision = decide_mode(
            GlobalMode(glob["mode"]),
            ModeSource(glob["mode_source"]),
            self.presence.settled_house,
            house,
            auto_mode=bool(data["settings"]["presence"]["auto_mode"]),
        )
        self.presence.mark_settled(house)
        self.house_presence = house
        old_mode = GlobalMode(glob["mode"])
        if decision.new_mode is not None:
            glob["mode_source"] = ModeSource.PRESENCE.value
            glob["changed_by_user_id"] = None
            if decision.new_mode != old_mode:
                glob["mode"] = decision.new_mode.value
                glob["changed_at"] = self.clock.now().strftime("%Y-%m-%dT%H:%M:%SZ")
                self.overrides.clear_for_mode_change(old_mode, decision.new_mode)
            self.runtime.async_schedule_save()
        if self._stopped:
            return
        if decision.new_mode is not None and decision.new_mode != old_mode:
            self.mode_changed(None, user_initiated=False)
        else:
            if self.arrival_lift() != lift_before:
                for room_id in self._enabled_room_ids():
                    self.writer.request_write(room_id, WriteReason.MODE_CHANGE)
                    self._room_changed(room_id)
            self.hub.global_changed()
            async_dispatcher_send(self.hass, SIGNAL_GLOBAL_UPDATED)

    # --- RoomLifecycle (engine/types.py) ----------------------------------------------

    def _sync_engine_zones(self) -> None:
        """After a room change: refresh the writer's zones, subscriptions and leases."""
        self.writer.sync_zones()
        self.classifier.refresh_zones()
        self.lease.reschedule_all()
        self._refresh_entity_listeners()
        self.evaluate_issues()
        self._plan_transition_timer()

    def add_room(self, room_id: str) -> None:
        """Add (create, restore or enable) a runtime room and reconcile it (FR-234).

        Zones start ``reconcile_pending``; trigger ``room_created`` compares them with
        the schedule and writes nothing on a mismatch (a ``reconciled`` override instead).
        """
        if self._stopped:
            return
        self._sync_engine_zones()
        self.reconciler.reconcile_room(room_id, ReconcileTrigger.ROOM_CREATED)
        self._room_changed(room_id)

    def update_room(self, room_id: str, *, added_zones: Iterable[str] = ()) -> None:
        """Apply a changed room: removed zones are left alone, added zones reconcile."""
        if self._stopped:
            return
        added = list(added_zones)
        self._sync_engine_zones()
        if added:
            self.reconciler.reconcile_room(
                room_id, ReconcileTrigger.ROOM_CREATED, zone_entity_ids=added
            )
        self._room_changed(room_id)

    def remove_room(self, room_id: str) -> None:
        """Remove (delete, purge or disable) a runtime room. Writes nothing (FR-110)."""
        if self._stopped:
            return
        self.overrides.discard_for_room(room_id)
        self.writer.discard_pending(room_id)
        self._sync_engine_zones()
        self._plan_expiry_timer()
        room = self.runtime.data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            self.hub.forget_room(room_id)
        else:
            self._room_changed(room_id)

    def zones_added(self, profiles: Iterable[ZoneProfile]) -> None:
        """New zones were added: ask for the Tado settings check again (04 Repairs)."""
        if ZoneProfile.TADO_HOMEKIT in set(profiles):
            self.runtime.data["meta"]["acknowledged_notices"].pop("tado_settings", None)
            async_raise_tado_settings_check(self.hass, self.entry.entry_id)

    # --- triggers raised by the service layer -----------------------------------------

    def schedule_changed(self, room_id: str, context: Context | None) -> None:
        """A schedule was edited (FR-207): recompute the override end, re-plan, evaluate."""
        if self._stopped:
            return
        with self.command_context(context):
            self.overrides.recompute_ends(room_id)
            self._plan_transition_timer()
            self.writer.request_write(
                room_id,
                WriteReason.TRANSITION,
                user_initiated=True,
                context=context,
            )
        self._room_changed(room_id)

    def mode_changed(
        self, context: Context | None, *, user_initiated: bool = True
    ) -> None:
        """The global mode changed (FR-217): evaluate every room, tell clients."""
        if self._stopped:
            return
        for room_id in self._enabled_room_ids():
            self.writer.request_write(
                room_id,
                WriteReason.MODE_CHANGE,
                user_initiated=user_initiated,
                context=context,
            )
            self._room_changed(room_id)
        self.hub.global_changed()
        async_dispatcher_send(self.hass, SIGNAL_GLOBAL_UPDATED)

    def settings_changed(self, groups: set[str], context: Context | None) -> None:
        """Settings changed at runtime (no reload, 04 Integration-wide settings)."""
        if self._stopped:
            return
        if "presence" in groups:
            key = self._presence_key()
            if key != self._presence_cfg_key:
                self._start_presence()  # participants/zone/timeout changed: resync
            else:
                self._presence_evaluate()  # e.g. auto_mode flipped
        if "lease" in groups:
            self.lease.reschedule_all()  # also re-checks ``lease_config_invalid``
        suggestions = self.runtime.suggestions
        if "general" in groups and suggestions is not None:
            suggestions.async_sync_issues()  # general.new_device_repairs_issue (FR-116)
        if groups & {"general", "lease"}:
            # Frost floor, Off representation, lease mode: re-evaluate every room; the
            # writer writes only where the prepared command differs from ``last_cmd``.
            for room_id in self._enabled_room_ids():
                self.writer.request_write(
                    room_id,
                    WriteReason.TRANSITION,
                    user_initiated=True,
                    context=context,
                )
        self._plan_transition_timer()
        self._plan_expiry_timer()
        for room_id in self._enabled_room_ids():
            self._room_changed(room_id)
        async_dispatcher_send(self.hass, SIGNAL_GLOBAL_UPDATED)

    # --- JSON import (10 § Import rules, IM-8, IM-10) -----------------------------------

    async def async_apply_import(
        self,
        *,
        settings: Mapping[str, Any] | None,
        rooms: Mapping[str, Any],
        schedules: Mapping[str, Any],
        context: Context | None = None,
    ) -> ImportApplyResult:
        """Swap in the imported Store contents and make the runtime follow (``backup.py``).

        ``rooms`` and ``schedules`` are the *complete* new maps (already validated by
        ``backup.plan_import``; imported rooms that stay are carried over, replaced
        rooms are archived), ``settings`` the complete new settings object or ``None``
        when they stay. The swap is all-or-nothing: the maps are replaced in place, the
        Store is saved **immediately** (04 Store mechanics: import) and, when the save
        fails, the previous contents are put back and the error is raised.

        Afterwards (IM-8, FR-231..FR-234: the import never writes to a device itself):

        * rooms that stopped running (archived, disabled, gone) lose their override and
          queued writes, archived ones their registry entities (``SIGNAL_ROOM_REMOVED``);
        * the writer, classifier, lease timers and entity listeners are refreshed (this
          also re-checks ``lease_config_invalid``) and the issues are re-evaluated;
        * every room that is new, changed or running under changed settings is reconciled
          with trigger ``import`` (the zones are compared, nothing is written on a
          mismatch); new active rooms send ``SIGNAL_ROOM_ADDED`` so the platforms create
          their entities, the others ``signal_room_updated``;
        * ``meta.config_revision`` is bumped and every subscriber gets a fresh
          ``snapshot`` (04: "after any change the client cannot apply incrementally").
        """
        data = self.runtime.data
        old_rooms = copy.deepcopy(dict(data["rooms"]))
        old_schedules = copy.deepcopy(dict(data["schedules"]))
        old_settings = data["settings"]
        old_revision = data["meta"]["config_revision"]

        def running(source: Mapping[str, Any]) -> dict[str, Any]:
            return {
                rid: room
                for rid, room in source.items()
                if room["deleted_at"] is None and room["enabled"]
            }

        def active(source: Mapping[str, Any]) -> set[str]:
            return {rid for rid, room in source.items() if room["deleted_at"] is None}

        before_running = running(old_rooms)
        before_active = active(old_rooms)

        data["rooms"].clear()
        data["rooms"].update(copy.deepcopy(dict(rooms)))
        data["schedules"].clear()
        data["schedules"].update(copy.deepcopy(dict(schedules)))
        if settings is not None:
            data["settings"] = copy.deepcopy(dict(settings))
        data["meta"]["config_revision"] = old_revision + 1
        try:
            await self.runtime.async_save_now()
        except Exception:
            data["rooms"].clear()
            data["rooms"].update(old_rooms)
            data["schedules"].clear()
            data["schedules"].update(old_schedules)
            data["settings"] = old_settings
            data["meta"]["config_revision"] = old_revision
            raise

        after_running = running(data["rooms"])
        after_active = active(data["rooms"])
        result = ImportApplyResult(
            added=sorted(set(after_running) - set(before_running)),
            removed=sorted(set(before_running) - set(after_running)),
            changed=sorted(
                rid
                for rid in set(after_running) & set(before_running)
                if _room_signature(after_running[rid], data["schedules"])
                != _room_signature(before_running[rid], old_schedules)
            ),
            archived=sorted(before_active - after_active),
            new_active=sorted(after_active - before_active),
        )
        if self._stopped:
            return result

        for room_id in result.removed:
            self.overrides.discard_for_room(room_id)
            self.writer.discard_pending(room_id)
        in_use = {z["entity_id"] for r in self.rooms.active_rooms() for z in r["zones"]}
        for room in old_rooms.values():
            for zone in room["zones"]:
                if zone["entity_id"] not in in_use:
                    data["zone_state"].pop(zone["entity_id"], None)
        for room_id in set(after_running) & set(before_running):
            self.overrides.recompute_ends(room_id)

        settings_changed = settings is not None and settings != old_settings
        affected = set(result.added) | set(result.changed)
        if settings_changed:
            affected |= set(after_running)
        # Writer zones first, then the reconciliation: it marks the zones of every
        # affected room ``reconcile_pending`` and a pending zone is never renewed. Only
        # then are the lease timers re-armed, so no zone is written (not even a lease
        # renewal) before its comparison has run (IM-8, FR-233).
        self.writer.sync_zones()
        self.classifier.refresh_zones()
        for room_id in sorted(affected):
            self.reconciler.reconcile_room(room_id, ReconcileTrigger.IMPORT)
        self.lease.reschedule_all()  # also re-checks ``lease_config_invalid``
        self._refresh_entity_listeners()
        self.evaluate_issues()
        self._plan_transition_timer()
        self._plan_expiry_timer()

        for room_id in result.archived:
            self.rooms._remove_registry_entries(
                room_id
            )  # entities come back on restore
            async_dispatcher_send(self.hass, SIGNAL_ROOM_REMOVED, room_id)
        old_zone_ids = {z["entity_id"] for r in old_rooms.values() for z in r["zones"]}
        new_profiles = [
            ZoneProfile(z["profile"])
            for r in after_running.values()
            for z in r["zones"]
            if z["entity_id"] not in old_zone_ids
        ]
        if new_profiles:
            self.zones_added(new_profiles)

        for room_id in result.new_active:
            async_dispatcher_send(self.hass, SIGNAL_ROOM_ADDED, room_id)
        for room_id in sorted(after_active - set(result.new_active)):
            self._room_changed(room_id)
        for room_id in result.archived:
            self.hub.forget_room(room_id)
        if settings_changed:
            async_dispatcher_send(self.hass, SIGNAL_GLOBAL_UPDATED)
        self.hub.snapshot_changed()
        return result

    # --- Repairs re-evaluation ---------------------------------------------------------

    def evaluate_issues(self) -> None:
        """Re-evaluate the issues the coordinator owns (04 Repairs: "at every start").

        * ``tado_settings_check``: a ``tado_homekit`` zone exists and the notice was not
          acknowledged;
        * ``zone_missing_<room_id>``: a zone or room-sensor entity is neither in the
          entity registry nor in the state machine.

        ``lease_config_invalid`` is raised by the lease manager; the unavailability
        issues by the reconciler (they use the ids and keys of ``repairs.py``).
        """
        registry = er.async_get(self.hass)
        meta = self.runtime.data["meta"]
        has_tado = False
        for room in self.rooms.active_rooms():
            referenced = [z["entity_id"] for z in room["zones"]]
            sensors = room["sensors"]
            referenced += [
                e for e in (sensors["temperature"], sensors["humidity"]) if e
            ]
            referenced += list(sensors["window_contacts"])
            missing = [
                e
                for e in referenced
                if registry.async_get(e) is None and self.hass.states.get(e) is None
            ]
            if missing:
                async_raise_zone_missing(
                    self.hass, self.entry.entry_id, room["id"], room["name"], missing
                )
            else:
                async_clear_zone_missing(self.hass, room["id"])
            has_tado = has_tado or any(
                z["profile"] == ZoneProfile.TADO_HOMEKIT.value for z in room["zones"]
            )
        if has_tado and "tado_settings" not in meta["acknowledged_notices"]:
            async_raise_tado_settings_check(self.hass, self.entry.entry_id)
        else:
            async_clear_tado_settings_check(self.hass)

    # --- convenience for entities and tests -------------------------------------------

    def room(self, room_id: str) -> Room | None:
        """Return the active room or ``None``."""
        return self.schedules.room(room_id)

    def global_mode(self) -> GlobalMode:
        """Return the current global mode."""
        return GlobalMode(self.runtime.data["global"]["mode"])
