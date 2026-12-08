"""Stateful holder of participant statuses (FR-302..FR-310). No I/O; clock passed in."""

from __future__ import annotations

from datetime import datetime

from ...const import HousePresence
from .house import aggregate
from .participant import expire_participant, next_participant_state
from .types import ParticipantObservation, ParticipantState, ParticipantStatus

__all__ = ["PresenceEngine"]


class PresenceEngine:
    """Tracks participants; p3 calls it from the source callback and a deadline timer."""

    def __init__(self, approach_timeout_min: float = 60.0) -> None:
        """Create the engine; ``approach_timeout_min`` is ``presence.approach_timeout_min``."""
        self.approach_timeout_min = approach_timeout_min
        self._statuses: dict[str, ParticipantStatus] = {}
        self._settled: HousePresence | None = None

    @property
    def statuses(self) -> dict[str, ParticipantStatus]:
        """Return a copy of the participant statuses by id."""
        return dict(self._statuses)

    @property
    def settled_house(self) -> HousePresence | None:
        """Last house presence that was home or away (the hold reference), or None."""
        return self._settled

    def update_participant(
        self, obs: ParticipantObservation, now: datetime
    ) -> ParticipantStatus:
        """Apply an observation and return the participant's new status."""
        status = next_participant_state(
            self._statuses.get(obs.participant_id),
            obs,
            now,
            self.approach_timeout_min,
        )
        self._statuses[obs.participant_id] = status
        return status

    def remove_participant(self, participant_id: str) -> None:
        """Forget a participant (removed or no longer counting)."""
        self._statuses.pop(participant_id, None)

    def expire_due(self, now: datetime) -> list[ParticipantStatus]:
        """Move approaching participants past their deadline to away; return those."""
        changed = []
        for pid, status in list(self._statuses.items()):
            new = expire_participant(status, now)
            if new is not status:
                self._statuses[pid] = new
                changed.append(new)
        return changed

    def next_deadline(self) -> datetime | None:
        """Return the earliest approach deadline (to arm one timer), or None."""
        deadlines = [
            s.approach_deadline
            for s in self._statuses.values()
            if s.state is ParticipantState.APPROACHING and s.approach_deadline
        ]
        return min(deadlines) if deadlines else None

    def aggregate(self) -> HousePresence:
        """Return the house presence of the tracked (counting) participants."""
        return aggregate(self._statuses.values())

    def mark_settled(self, house: HousePresence) -> None:
        """Record ``house`` as the hold reference if it is home or away."""
        if house in (HousePresence.HOME, HousePresence.AWAY):
            self._settled = house
