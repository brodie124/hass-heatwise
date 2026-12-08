"""Presence types (09 § Presence and away; FR-302..FR-314). Pure, no Home Assistant."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Protocol, runtime_checkable

__all__ = [
    "ParticipantLocation",
    "ParticipantObservation",
    "ParticipantState",
    "ParticipantStatus",
    "PresenceSource",
]


class ParticipantState(StrEnum):
    """Per-participant state (09 § Per-phone states)."""

    HOME = "home"
    APPROACHING = "approaching"
    AWAY = "away"
    UNKNOWN = "unknown"


class ParticipantLocation(StrEnum):
    """Where a source says the participant is (source-agnostic, replaces ring events)."""

    HOME = "home"
    APPROACH_ZONE = "approach_zone"
    AWAY = "away"
    UNKNOWN = "unknown"


@dataclass(frozen=True, slots=True)
class ParticipantObservation:
    """One reading from a presence source (e.g. a HA ``person`` entity)."""

    participant_id: str
    name: str
    location: ParticipantLocation
    observed_at: datetime


@dataclass(frozen=True, slots=True)
class ParticipantStatus:
    """The engine's view of a participant.

    ``location`` is the last observed location (needed to tell a *transition* into the
    approach zone from a repeated observation); ``approach_deadline`` is set only
    while ``state`` is ``approaching`` (``approach_timeout_min`` after entering).
    """

    participant_id: str
    name: str
    state: ParticipantState
    state_since: datetime
    stale: bool = False
    location: ParticipantLocation = ParticipantLocation.UNKNOWN
    approach_deadline: datetime | None = None


@runtime_checkable
class PresenceSource(Protocol):
    """A pluggable per-participant presence source. p3 implements it for HA persons.

    The source reports raw observations only; all state logic lives in the engine.
    """

    def start(self) -> None:
        """Begin observing; the change callback may fire from now on."""

    def stop(self) -> None:
        """Stop observing and release listeners."""

    def observations(self) -> Sequence[ParticipantObservation]:
        """Return the current observation of every participant (a resync snapshot)."""

    def set_change_callback(
        self, callback: Callable[[ParticipantObservation], None] | None
    ) -> None:
        """Register (or clear with ``None``) the callback for a changed observation."""
