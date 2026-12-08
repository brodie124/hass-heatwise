"""Pure presence engine (09 § Presence and away; FR-302..FR-314). No ``hass``, no I/O.

Inputs come from a pluggable :class:`PresenceSource` (HA ``person`` entities and zones
via p3) instead of phone webhooks. Public API for the coordinator wiring (p3):

* ``PresenceEngine(approach_timeout_min)``
    * ``update_participant(obs, now) -> ParticipantStatus`` - apply an observation.
    * ``expire_due(now) -> list[ParticipantStatus]`` - approach deadlines passed.
    * ``next_deadline() -> datetime | None`` - arm one timer for ``expire_due``.
    * ``aggregate() -> HousePresence`` and ``remove_participant(id)``.
    * ``settled_house`` / ``mark_settled(house)`` - the last home/away house value.
* ``aggregate(statuses)`` (FR-310) - house presence from counting participants.
* ``decide_mode(mode, mode_source, previous_house, new_house, auto_mode=...)``
  -> ``ModeDecision(new_mode, new_source, reason_text_key)`` (FR-311, FR-312); pass the
  ``settled_house`` as ``previous_house`` (read it *before* ``mark_settled``).
* ``arrival_lift_active(mode, mode_source, house, auto_mode=...)`` (D4) - hand this to
  ``EffectiveTargetEngine(..., arrival_lift=lambda: ...)``.
* ``next_participant_state`` / ``expire_participant`` - the pure state functions.
"""

from __future__ import annotations

from .engine import PresenceEngine
from .house import (
    ModeDecision,
    aggregate,
    arrival_lift_active,
    decide_mode,
    reason_text_key,
)
from .participant import (
    approach_deadline,
    expire_participant,
    next_participant_state,
)
from .types import (
    ParticipantLocation,
    ParticipantObservation,
    ParticipantState,
    ParticipantStatus,
    PresenceSource,
)

__all__ = [
    "ModeDecision",
    "ParticipantLocation",
    "ParticipantObservation",
    "ParticipantState",
    "ParticipantStatus",
    "PresenceEngine",
    "PresenceSource",
    "aggregate",
    "approach_deadline",
    "arrival_lift_active",
    "decide_mode",
    "expire_participant",
    "next_participant_state",
    "reason_text_key",
]
