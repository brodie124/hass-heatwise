"""Tado fallback recognizer (09 § Tado-originated changes, TF-1..TF-3; OQ-010).

Spec: ``docs/09-control-logic.md`` § Tado-originated changes (P15); ``docs/04`` § rooms
map (``fallback_schedule_id``) and § schedules map (``kind``); design decision
(2026-11-22): the recognizer ships, recording a fallback schedule is P2.

:meth:`TadoFallbackRecognizer.is_tado_fallback` is true only when **all** hold:

* ``detection.tado_fallback_detection`` is on and the zone profile is ``tado_homekit``;
* the room has a recorded fallback schedule (Store ``fallback_schedule_id`` set, the
  schedule exists and :meth:`ScheduleLookup.scheduled_target` with ``kind=fallback``
  returns a number). **Without a recorded fallback schedule the answer is always
  false** (every Tado-originated change is then a manual change);
* the observed value is a heating setpoint equal to the fallback target at ``t`` within
  ``detection.setpoint_tolerance_c`` (fallback targets are always numeric, so an Off
  reading never matches);
* and one Tado-specific timing condition holds:

  - **TF-1** (lease lapse): ``lease.mode`` in {``renew_same``, ``renew_nudge``}, at least
    one renewal failed or was skipped since ``last_write_ok_at`` (``consecutive_failures
    > 0`` or ``dirty``) and ``t >= last_write_ok_at + lease.timer_min - 5 min``;
  - **TF-2** (known fallback value): ``t`` within +-5 min of a fallback-schedule boundary
    (:meth:`ScheduleLookup.boundary_within`, ``kind=fallback``) or - **in the renewing
    modes only** (decision: in ``aligned``/``disabled`` there is no lease timer, so the
    spec's "``last_write_ok_at + lease.timer_min``" instant is meaningless there) - of
    ``last_write_ok_at + lease.timer_min``;
  - **TF-3** (burst): ``burst_active`` and the value condition (no timing condition).

TF-1 never applies in ``aligned``/``disabled`` mode (09). Hardware assumptions about
what Tado actually does after a lease lapse or an offline period are Unverified:
HV-06 (timer expiry), HV-12 (HA down), HV-13 (internet down, HA up).

Wiring: ``TadoFallbackRecognizer(clock, data, schedules)`` is stateless apart from its
collaborators; the classifier and reconciler share one instance. There is nothing to
start or stop. :meth:`fallback_target` is exposed for reconciliation RM-2 (09
Refinement for missed transitions).
"""

from __future__ import annotations

from datetime import datetime, timedelta

from ..const import (
    HvacCmdMode,
    LeaseMode,
    ScheduleKind,
    ZoneProfile,
)
from ..models import StoreData
from .types import Clock, ScheduleLookup, ZoneRuntimeState
from .units import UNIT_C
from .values import detection_tolerance

__all__ = ["TF_TOLERANCE_S", "TadoFallbackRecognizer"]

# 09 Parameter index: "+-5 min TF tolerance" (constant, not tunable).
TF_TOLERANCE_S = 300.0
_TF_TOLERANCE = timedelta(seconds=TF_TOLERANCE_S)


class TadoFallbackRecognizer:
    """Recognises Tado-originated setpoint changes (see the module docstring)."""

    def __init__(
        self, clock: Clock, data: StoreData, schedules: ScheduleLookup
    ) -> None:
        """Keep the collaborators (``data`` is the live Store object)."""
        self._clock = clock
        self._data = data
        self._schedules = schedules

    def has_fallback_schedule(self, room_id: str) -> bool:
        """Return True when the room has a recorded, existing fallback schedule."""
        room = self._data["rooms"].get(room_id)
        if room is None or room["deleted_at"] is not None:
            return False
        schedule_id = room["fallback_schedule_id"]
        if schedule_id is None:
            return False
        schedule = self._data["schedules"].get(schedule_id)
        return (
            schedule is not None
            and schedule["deleted_at"] is None
            and schedule["kind"] == ScheduleKind.FALLBACK
        )

    def fallback_target(self, room_id: str, at: datetime | None = None) -> float | None:
        """Return the recorded fallback schedule's target at ``at`` (None when unset)."""
        if not self.has_fallback_schedule(room_id):
            return None
        target = self._schedules.scheduled_target(
            room_id, at or self._clock.now(), ScheduleKind.FALLBACK
        )
        if target is None or isinstance(target, str):
            return None  # fallback targets are numeric (09 Schedule model)
        return float(target)

    def is_tado_fallback(
        self,
        zone: ZoneRuntimeState,
        hvac_mode: str | None,
        temperature: float | None,
        at: datetime | None = None,
        *,
        burst_active: bool = False,
        unit: str = UNIT_C,
    ) -> bool:
        """Return True if the observed ``(hvac_mode, temperature)`` is a Tado fallback."""
        settings = self._data["settings"]
        if not settings["detection"]["tado_fallback_detection"]:
            return False
        if zone.profile != ZoneProfile.TADO_HOMEKIT:
            return False
        if hvac_mode != HvacCmdMode.HEAT or temperature is None:
            return False
        now = at or self._clock.now()
        target = self.fallback_target(zone.room_id, now)
        if target is None:
            return False
        tolerance = detection_tolerance(settings, unit)
        if abs(temperature - target) > tolerance + 1e-9:
            return False
        if burst_active:  # TF-3
            return True
        lease = settings["lease"]
        renewing = lease["mode"] in (LeaseMode.RENEW_SAME, LeaseMode.RENEW_NUDGE)
        timer = timedelta(minutes=int(lease["timer_min"]))
        last_ok = zone.last_write_ok_at
        if (  # TF-1
            renewing
            and last_ok is not None
            and (zone.consecutive_failures > 0 or zone.dirty)
            and now >= last_ok + timer - _TF_TOLERANCE
        ):
            return True
        # TF-2
        if self._schedules.boundary_within(
            zone.room_id, now, TF_TOLERANCE_S, ScheduleKind.FALLBACK
        ):
            return True
        return (
            renewing
            and last_ok is not None
            and abs(now - (last_ok + timer)) <= _TF_TOLERANCE
        )
