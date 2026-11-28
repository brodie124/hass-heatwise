"""External-change classifier (09 § External-change detection, ADR-013).

Spec: ``docs/09-control-logic.md`` § Zones readings and plausibility filter, § Per-zone
tracking, § Classification table (C1-C10), § Debounce, § Decision after debounce,
§ Tado-originated changes (burst), § Detector state per zone.

Feed
----
:meth:`ExternalChangeClassifier.process_state_change` is the explicit feed: it takes the
entity id and the new/old HA ``State`` objects of a zone and returns the
:class:`Classification` (rule ``C1``..``C10``) or ``None`` when the update is not a
classifiable change (unknown zone, or only a reading such as ``current_temperature``
changed). :meth:`async_start` additionally subscribes to ``state_changed`` of every zone
with ``async_track_state_change_event``; the coordinator may use either (not both).
After zones are added/removed call :meth:`refresh_zones`.

Outcome of a debounced change (09 Decision after debounce, in order): returned to the
commanded value -> nothing; equal to the room's *E* -> accepted silently (OV-2); Tado
fallback (:class:`TadoFallbackRecognizer`) -> ``tado_fallback_reassert`` write request
and a ``tado_fallback_reasserted`` notice; burst active -> ``reconciled`` override
(sub-source ``burst``, ``until_next_block``, no write); otherwise an ``external``
override via :class:`OverrideApi` with the classification's sub-source (``device`` /
``ha_user`` / ``ha_automation``); the end condition then comes from the room policy
(``OverrideRequest.end = None``). Propagation to sibling zones is the override API's job
(it requests ``override_propagate`` writes, 09/types.py); the classifier never calls
climate services. The window-episode suppression (09 D2) is P3 and not implemented.

Decisions / notes
-----------------
* Own-context updates that arrive while the writer's service call is **in flight**
  (the intermediate state after ``set_hvac_mode heat``) are write-in-progress (rule C3),
  not external candidates: the verification window starts when the call returns, but the
  synchronous echo of the first call lands before that.
* Inside the verification window a mismatching value is a *write deviation* (C3/C7) only
  if it is Off or equals ``pre_write`` (09 Classification notes); anything else is an
  external candidate. Deviations update ``accepted`` and are left to the writer's
  verification (retry once).
* A zone returning to its ``accepted`` value while a candidate is pending cancels the
  candidate (dial turned back within the debounce window).
* Updates for ``reconcile_pending`` zones are ignored (reconciliation compares the actual
  state itself); the reconciler sets ``accepted`` when it clears the flag.
* Burst: >= max(2, ceil(half)) distinct ``tado_homekit`` zones produce external
  candidates within 120 s -> burst active for 180 s (``const.BURST_*``).
* Hardware assumptions: echo latency / context behaviour (HV-10), reconnect bogus values
  (HV-11), dial intermediate values and sibling propagation (HV-08, HV-10), burst
  threshold (HV-13).
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
import logging
import math

from homeassistant.core import (
    CALLBACK_TYPE,
    Event,
    EventStateChangedData,
    HomeAssistant,
    State,
    callback,
)
from homeassistant.helpers.event import async_call_later, async_track_state_change_event

from ..const import (
    BURST_HOLD_S,
    BURST_MIN_ZONES,
    BURST_WINDOW_S,
    HvacCmdMode,
    NoticeCode,
    OverrideSource,
    OverrideSubSource,
    WriteReason,
    ZoneProfile,
)
from ..models import StoreData
from .fallback import TadoFallbackRecognizer
from .types import (
    Clock,
    OverrideApi,
    OverrideRequest,
    TargetEngine,
    ZoneCommand,
    ZoneRuntimeState,
    ZoneWriter,
)
from .values import (
    NoticeSink,
    ZoneReading,
    command_matches,
    detection_tolerance,
    read_zone,
    read_zone_of,
    reading_as_target,
    target_matches,
)

_LOGGER = logging.getLogger(__name__)

__all__ = ["ChangeClass", "Classification", "ExternalChangeClassifier"]


class ChangeClass(StrEnum):
    """Result kinds of the classification table (09 C1-C10)."""

    IGNORED = "ignored"  # C1
    ECHO = "echo"  # C2
    WRITE_DEVIATION = "write_deviation"  # C3, C7 (and in-flight own updates)
    EXTERNAL_CANDIDATE = "external_candidate"  # C4, C8, C9
    LATE_ECHO = "late_echo"  # C5
    RETURN_TO_COMMANDED = "return_to_commanded"  # C6
    NO_OP = "no_op"  # C10, or back at the accepted value


@dataclass(frozen=True, slots=True)
class Classification:
    """A classification result: the kind and the table rule that produced it."""

    kind: ChangeClass
    rule: str
    sub_source: OverrideSubSource | None = None


@dataclass(slots=True)
class _Detector:
    unavailable: bool = False
    settle_until: datetime | None = None


@dataclass(slots=True)
class _Candidate:
    hvac_mode: str
    target: float | None
    sub_source: OverrideSubSource
    user_id: str | None
    context_id: str | None
    at: datetime


@dataclass(slots=True)
class _State:
    detectors: dict[str, _Detector] = field(default_factory=dict)
    candidates: dict[str, dict[str, _Candidate]] = field(default_factory=dict)
    debounce: dict[str, CALLBACK_TYPE] = field(default_factory=dict)
    burst_events: deque[tuple[datetime, str]] = field(default_factory=deque)
    burst_until: datetime | None = None


class ExternalChangeClassifier:
    """Classifies zone state changes and raises overrides (see the module docstring)."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        data: StoreData,
        writer: ZoneWriter,
        target_engine: TargetEngine,
        *,
        overrides: OverrideApi,
        fallback: TadoFallbackRecognizer,
        notice: NoticeSink | None = None,
    ) -> None:
        """Keep the collaborators; nothing runs until :meth:`async_start`."""
        self._hass = hass
        self._clock = clock
        self._data = data
        self._writer = writer
        self._target_engine = target_engine
        self._overrides = overrides
        self._fallback = fallback
        self._notice = notice
        self._state = _State()
        self._unsub: CALLBACK_TYPE | None = None

    # --- lifecycle ---------------------------------------------------------------------

    async def async_start(self) -> None:
        """Subscribe to the zones' ``state_changed`` events."""
        self.refresh_zones()

    async def async_stop(self) -> None:
        """Cancel the subscription and every debounce timer."""
        if self._unsub is not None:
            self._unsub()
            self._unsub = None
        for cancel in list(self._state.debounce.values()):
            cancel()
        self._state = _State()

    def refresh_zones(self) -> None:
        """(Re)subscribe to the current set of zone entities."""
        if self._unsub is not None:
            self._unsub()
            self._unsub = None
        entity_ids = [
            zone["entity_id"]
            for room in self._data["rooms"].values()
            if room["deleted_at"] is None
            for zone in room["zones"]
        ]
        if entity_ids:
            self._unsub = async_track_state_change_event(
                self._hass, entity_ids, self._on_state_changed
            )

    @callback
    def _on_state_changed(self, event: Event[EventStateChangedData]) -> None:
        self.process_state_change(
            event.data["entity_id"], event.data["new_state"], event.data["old_state"]
        )

    # --- queries -----------------------------------------------------------------------

    @property
    def burst_active(self) -> bool:
        """Return True while a burst of external changes is being held (09)."""
        until = self._state.burst_until
        return until is not None and self._clock.now() < until

    def has_candidate(self, room_id: str) -> bool:
        """Return True while the room has a debouncing candidate."""
        return bool(self._state.candidates.get(room_id))

    def cancel_zone(self, entity_id: str) -> None:
        """Cancel the zone's pending candidate (zone went unavailable, 09 Debounce)."""
        zs = self._writer.zone_state(entity_id)
        if zs is not None:
            self._cancel_candidate(zs.room_id, entity_id)

    # --- the feed ----------------------------------------------------------------------

    def process_state_change(
        self, entity_id: str, new_state: State | None, old_state: State | None = None
    ) -> Classification | None:
        """Classify one zone state update (09 Classification table)."""
        zs = self._writer.zone_state(entity_id)
        if zs is None:
            return None
        now = self._clock.now()
        settings = self._data["settings"]
        detector = self._state.detectors.setdefault(entity_id, _Detector())
        unit = self._hass.config.units.temperature_unit
        reading = read_zone(new_state, unit)

        if (
            not reading.available
        ):  # unavailable/unknown: no classification (09 Zone readings)
            detector.unavailable = True
            detector.settle_until = None
            self._cancel_candidate(zs.room_id, entity_id)
            return None

        was_unavailable = detector.unavailable or (
            old_state is not None and not read_zone(old_state).available
        )
        if was_unavailable:
            detector.unavailable = False
            detector.settle_until = now + timedelta(
                seconds=int(settings["detection"]["settle_s"])
            )
        if detector.settle_until is not None:
            if now < detector.settle_until:
                return Classification(ChangeClass.IGNORED, "C1")  # settle window
            detector.settle_until = None

        if zs.reconcile_pending:
            return Classification(ChangeClass.IGNORED, "C1")
        if not reading.plausible or reading.hvac_mode not in (
            HvacCmdMode.HEAT,
            HvacCmdMode.OFF,
        ):
            return Classification(ChangeClass.IGNORED, "C1")

        pair = _pair(reading)
        if pair is None:
            return Classification(ChangeClass.IGNORED, "C1")
        if old_state is not None and _pair(read_zone(old_state, unit)) == pair:
            return None  # only readings changed (current_temperature, humidity, ...)

        tolerance = detection_tolerance(settings, unit)
        if zs.accepted is not None and _same(zs.accepted, pair, tolerance):
            self._cancel_candidate(zs.room_id, entity_id)  # dial turned back
            return Classification(ChangeClass.NO_OP, "accepted")

        context = new_state.context if new_state is not None else None
        context_id = context.id if context is not None else None
        user_id = context.user_id if context is not None else None
        parent_id = context.parent_id if context is not None else None
        own = context_id is not None and self._writer.is_own_context(
            entity_id, context_id
        )
        last = zs.last_cmd
        last_cmd = ZoneCommand(last.hvac_mode, last.target) if last else None
        match = command_matches(last_cmd, reading.hvac_mode, reading.target, tolerance)
        in_window = zs.in_flight or (
            zs.verify_until is not None and now < zs.verify_until
        )
        echo_window = timedelta(seconds=int(settings["detection"]["echo_window_s"]))

        if own:
            if match:
                zs.accepted = pair  # C2 echo
                return Classification(ChangeClass.ECHO, "C2")
            if zs.in_flight:
                return Classification(ChangeClass.WRITE_DEVIATION, "C3")
            if in_window and self._is_deviation(zs, pair, tolerance):
                zs.accepted = pair
                return Classification(ChangeClass.WRITE_DEVIATION, "C3")
            return self._candidate(
                zs,
                pair,
                OverrideSubSource.DEVICE,
                user_id=user_id,
                context_id=context_id,
                rule="C4",
                now=now,
            )
        if not user_id and not parent_id:
            if match:
                zs.accepted = pair
                if last is not None and now - last.at <= echo_window:
                    return Classification(ChangeClass.LATE_ECHO, "C5")
                self._cancel_candidate(zs.room_id, entity_id)  # C6
                return Classification(ChangeClass.RETURN_TO_COMMANDED, "C6")
            if in_window and self._is_deviation(zs, pair, tolerance):
                zs.accepted = pair
                return Classification(ChangeClass.WRITE_DEVIATION, "C7")
            return self._candidate(
                zs,
                pair,
                OverrideSubSource.DEVICE,
                user_id=user_id,
                context_id=context_id,
                rule="C8",
                now=now,
            )
        if match:
            zs.accepted = pair
            return Classification(ChangeClass.NO_OP, "C10")
        sub_source = (
            OverrideSubSource.HA_USER if user_id else OverrideSubSource.HA_AUTOMATION
        )
        return self._candidate(
            zs,
            pair,
            sub_source,
            user_id=user_id,
            context_id=context_id,
            rule="C9",
            now=now,
        )

    @staticmethod
    def _is_deviation(
        zs: ZoneRuntimeState, pair: ZoneCommand, tolerance: float
    ) -> bool:
        """09 Classification notes: only Off or the pre-write value is a deviation."""
        if pair.hvac_mode == HvacCmdMode.OFF:
            return True
        return zs.pre_write is not None and _same(zs.pre_write, pair, tolerance)

    # --- candidates and debounce -------------------------------------------------------

    def _candidate(
        self,
        zs: ZoneRuntimeState,
        pair: ZoneCommand,
        sub_source: OverrideSubSource,
        *,
        user_id: str | None,
        context_id: str | None,
        rule: str,
        now: datetime,
    ) -> Classification:
        room_cands = self._state.candidates.setdefault(zs.room_id, {})
        room_cands[zs.entity_id] = _Candidate(
            pair.hvac_mode.value, pair.target, sub_source, user_id, context_id, now
        )
        self._note_burst(zs, now)
        previous = self._state.debounce.pop(zs.room_id, None)
        if previous is not None:
            previous()
        debounce = float(self._data["settings"]["detection"]["debounce_s"])
        room_id = zs.room_id

        @callback
        def _expired(_now: datetime) -> None:
            self._state.debounce.pop(room_id, None)
            self._decide(room_id)

        self._state.debounce[room_id] = async_call_later(self._hass, debounce, _expired)
        return Classification(ChangeClass.EXTERNAL_CANDIDATE, rule, sub_source)

    def _cancel_candidate(self, room_id: str, entity_id: str) -> None:
        cands = self._state.candidates.get(room_id)
        if cands is None:
            return
        cands.pop(entity_id, None)
        if not cands:
            self._state.candidates.pop(room_id, None)
            cancel = self._state.debounce.pop(room_id, None)
            if cancel is not None:
                cancel()

    def _note_burst(self, zs: ZoneRuntimeState, now: datetime) -> None:
        """09 Burst detection: >= half of the tado_homekit zones (min 2) in 2 min."""
        if zs.profile != ZoneProfile.TADO_HOMEKIT:
            return
        events = self._state.burst_events
        events.append((now, zs.entity_id))
        horizon = now - timedelta(seconds=BURST_WINDOW_S)
        while events and events[0][0] < horizon:
            events.popleft()
        total = sum(
            1
            for room in self._data["rooms"].values()
            if room["deleted_at"] is None
            for zone in room["zones"]
            if zone["profile"] == ZoneProfile.TADO_HOMEKIT
        )
        needed = max(BURST_MIN_ZONES, math.ceil(total / 2))
        if len({entity for _at, entity in events}) >= needed:
            self._state.burst_until = now + timedelta(seconds=BURST_HOLD_S)

    # --- decision ----------------------------------------------------------------------

    def _decide(self, room_id: str) -> None:
        """09 Decision after debounce (see the module docstring)."""
        candidates = self._state.candidates.pop(room_id, {})
        if not candidates:
            return
        entity_id, cand = max(candidates.items(), key=lambda item: item[1].at)
        zs = self._writer.zone_state(entity_id)
        room = self._data["rooms"].get(room_id)
        if zs is None or room is None or room["deleted_at"] is not None:
            return
        if not room["enabled"]:
            return
        settings = self._data["settings"]
        now = self._clock.now()
        unit = self._hass.config.units.temperature_unit
        tolerance = detection_tolerance(settings, unit)
        pair = ZoneCommand(HvacCmdMode(cand.hvac_mode), cand.target)
        zs.accepted = pair

        last = zs.last_cmd
        if last is not None and command_matches(
            ZoneCommand(last.hvac_mode, last.target),
            cand.hvac_mode,
            cand.target,
            tolerance,
        ):
            return  # returned to commanded
        effective = self._target_engine.effective_target(room_id, now)
        if effective.target is None:
            return
        reading: ZoneReading = read_zone_of(self._hass, entity_id)
        if target_matches(
            effective.target,
            cand.hvac_mode,
            cand.target,
            profile=zs.profile,
            settings=settings,
            min_temp=reading.min_temp,
            max_temp=reading.max_temp,
            unit=unit,
        ):
            return  # OV-2: the device shows what Heatwise wants
        if self._fallback.is_tado_fallback(
            zs,
            cand.hvac_mode,
            cand.target,
            now,
            burst_active=self.burst_active,
            unit=unit,
        ):
            self._writer.request_write(
                room_id,
                WriteReason.TADO_FALLBACK_REASSERT,
                zone_entity_ids=[entity_id],
            )
            self._emit(
                NoticeCode.TADO_FALLBACK_REASSERTED,
                {"room_id": room_id, "entity_id": entity_id},
            )
            return
        value = reading_as_target(
            cand.hvac_mode,
            cand.target,
            profile=zs.profile,
            settings=settings,
            unit=unit,
        )
        if value is None:
            return
        if self.burst_active:
            self._overrides.create(
                OverrideRequest(
                    room_id=room_id,
                    source=OverrideSource.RECONCILED,
                    target=value,
                    sub_source=OverrideSubSource.BURST,
                    origin_zone=entity_id,
                )
            )
            self._emit(
                NoticeCode.RECONCILED_OVERRIDE,
                {"room_id": room_id, "entity_id": entity_id, "sub_source": "burst"},
            )
            return
        self._overrides.create(
            OverrideRequest(
                room_id=room_id,
                source=OverrideSource.EXTERNAL,
                target=value,
                sub_source=cand.sub_source,
                created_by_user_id=cand.user_id,
                context_id=cand.context_id,
                origin_zone=entity_id,
            )
        )

    def _emit(self, code: NoticeCode, data: dict[str, str]) -> None:
        if self._notice is not None:
            self._notice(code, data)


def _pair(reading: ZoneReading) -> ZoneCommand | None:
    """Return the classified ``(mode, target)`` pair (Off has no target); None if n/a."""
    if reading.hvac_mode == HvacCmdMode.HEAT:
        return ZoneCommand(HvacCmdMode.HEAT, reading.target)
    if reading.hvac_mode == HvacCmdMode.OFF:
        return ZoneCommand(HvacCmdMode.OFF, None)
    return None


def _same(a: ZoneCommand, b: ZoneCommand, tolerance: float) -> bool:
    if a.hvac_mode != b.hvac_mode:
        return False
    if a.hvac_mode == HvacCmdMode.OFF:
        return True
    if a.target is None or b.target is None:
        return a.target is b.target
    return abs(a.target - b.target) <= tolerance + 1e-9
