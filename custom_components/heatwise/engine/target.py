"""Effective target computation (09 § Effective target computation). Pure, clock-injected.

Implements :class:`~custom_components.heatwise.engine.types.TargetEngine`: the first
matching row of 09 § Precedence, then the frost floor. The result is the same for every
zone of the room (FR-105); the per-zone clamp is write-time value preparation (p5).

Requirements: FR-209 (precedence and reason codes), FR-210 (an override made during
global Off beats it, D1), FR-241 (frost floor), FR-232/FR-231 (the ``E0`` variant
reconciliation needs, via ``exclude_rules``).

Public constructors (for the coordinator)
-----------------------------------------
``EffectiveTargetEngine.from_runtime(runtime, clock, schedules, overrides)``
``EffectiveTargetEngine.from_data(data, clock, schedules, overrides)``
``EffectiveTargetEngine(get_data, clock, schedules, overrides)``
    ``schedules`` is a ``ScheduleLookup`` (``engine.schedule.ScheduleBook``) and
    ``overrides`` an ``OverrideApi`` (``engine.overrides.OverrideManager``); only
    ``get_active`` is used. The engine is read-only: it never removes an expired
    override (``OverrideManager.expire_due`` does) and never writes.

Rows (09 § Precedence)
----------------------
==  ===========================  ==================================================
0   room disabled                ``(None, disabled)``; cannot be excluded
1   window open                  P3 stub, never applicable
2   override active              override target; reason by source
3   global mode Off              ``(off, global_off)``
4   Away                         P2 stub, never applicable
5   preheat                      P3 stub, never applicable
6   schedule                     scheduled target; cannot be excluded
==  ===========================  ==================================================

Frost floor (09, FR-241): a numeric *E* below ``general.frost_protection_temp`` is
raised to it with reason ``frost_floor``; Off stays Off.
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime
from typing import TYPE_CHECKING

from ..const import OFF, GlobalMode, Reason, ScheduleKind
from ..models import StoreData, Target
from .overrides import override_reason
from .schedule import DataSource
from .types import (
    Clock,
    EffectiveTarget,
    OverrideApi,
    ScheduleLookup,
    TargetRule,
)

if TYPE_CHECKING:
    from ..runtime import HeatwiseRuntime

__all__ = ["EffectiveTargetEngine", "apply_frost_floor"]


def apply_frost_floor(
    target: Target, reason: Reason, frost_protection_temp: float
) -> EffectiveTarget:
    """Apply the frost floor (09 ``floor()``): Off stays Off; low numbers are raised."""
    if target == OFF:
        return EffectiveTarget(OFF, reason)
    if float(target) < frost_protection_temp:
        return EffectiveTarget(frost_protection_temp, Reason.FROST_FLOOR)
    return EffectiveTarget(float(target), reason)


class EffectiveTargetEngine:
    """Effective target *E* of a room; implements ``TargetEngine``."""

    def __init__(
        self,
        get_data: DataSource,
        clock: Clock,
        schedules: ScheduleLookup,
        overrides: OverrideApi,
    ) -> None:
        """Create the engine (see the module docstring for the arguments)."""
        self._get_data = get_data
        self._clock = clock
        self._schedules = schedules
        self._overrides = overrides

    @classmethod
    def from_data(
        cls,
        data: StoreData,
        clock: Clock,
        schedules: ScheduleLookup,
        overrides: OverrideApi,
    ) -> EffectiveTargetEngine:
        """Create an engine over a fixed Store data object."""
        return cls(lambda: data, clock, schedules, overrides)

    @classmethod
    def from_runtime(
        cls,
        runtime: HeatwiseRuntime,
        clock: Clock,
        schedules: ScheduleLookup,
        overrides: OverrideApi,
    ) -> EffectiveTargetEngine:
        """Create an engine that follows ``runtime.data``."""
        return cls(lambda: runtime.data, clock, schedules, overrides)

    def effective_target(
        self,
        room_id: str,
        at: datetime | None = None,
        *,
        exclude_rules: Collection[TargetRule] = (),
    ) -> EffectiveTarget:
        """Return the effective target of ``room_id`` at ``at`` (default: now).

        ``exclude_rules`` skips the named rows as if their condition were false (the
        reconciliation ``E0`` uses ``{TargetRule.WINDOW}``); ``DISABLED`` and
        ``SCHEDULE`` cannot be excluded. A room that is unknown or archived is treated
        as disabled (no target).
        """
        data = self._get_data()
        at = at or self._clock.now()
        excluded = set(exclude_rules)
        frost = float(data["settings"]["general"]["frost_protection_temp"])

        # Row 0: room disabled (cannot be excluded).
        room = data["rooms"].get(room_id)
        if room is None or room.get("deleted_at") is not None or not room["enabled"]:
            return EffectiveTarget(None, Reason.DISABLED)

        # Row 1: window open and episode not suppressed. P3 (window handling): never
        # applicable in the MVP, so ``TargetRule.WINDOW`` has nothing to exclude.

        # Row 2: an active override (expired ones are ignored).
        if TargetRule.OVERRIDE not in excluded:
            override = self._overrides.get_active(room_id, at)
            if override is not None:
                return apply_frost_floor(
                    override["target"],
                    override_reason(override["source"], override["sub_source"]),
                    frost,
                )

        # Row 3: global mode Off.
        if (
            TargetRule.GLOBAL_OFF not in excluded
            and data["global"]["mode"] == GlobalMode.OFF.value
        ):
            return EffectiveTarget(OFF, Reason.GLOBAL_OFF)

        # Row 4: global Away with presence enabled. P2 (presence/away): never applicable
        # in the MVP (``heatwise/mode/set`` answers ``phase_disabled`` for Away).
        # Row 5: preheat active. P3 (preheat): never applicable in the MVP.

        # Row 6: the scheduled target (cannot be excluded).
        scheduled = self._schedules.scheduled_target(room_id, at, ScheduleKind.ROOM)
        if scheduled is None:
            # A valid Store always has a room schedule; stay safe rather than crash.
            return EffectiveTarget(frost, Reason.FROST_FLOOR)
        return apply_frost_floor(scheduled, Reason.SCHEDULE, frost)
