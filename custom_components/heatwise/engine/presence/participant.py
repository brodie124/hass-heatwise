"""Participant state machine (09 § Per-phone states, Transition table; FR-302..FR-306).

Pure: the clock is passed in. Approaching is entered only by a *transition* from
``away`` into the approach zone; a first observation or resync (previous location
unknown/none) never makes a participant approaching (FR-304). Moving from home into the
approach zone is leaving, so the participant is ``away`` (FR-305).
"""

from __future__ import annotations

from datetime import datetime, timedelta

from .types import (
    ParticipantLocation,
    ParticipantObservation,
    ParticipantState,
    ParticipantStatus,
)

__all__ = ["approach_deadline", "expire_participant", "next_participant_state"]


def approach_deadline(now: datetime, approach_timeout_min: float) -> datetime:
    """Return the instant an approach entered at ``now`` expires (FR-303)."""
    return now + timedelta(minutes=approach_timeout_min)


def _make(
    prev: ParticipantStatus | None,
    obs: ParticipantObservation,
    state: ParticipantState,
    now: datetime,
    deadline: datetime | None = None,
) -> ParticipantStatus:
    since = prev.state_since if prev and prev.state == state else now
    return ParticipantStatus(
        participant_id=obs.participant_id,
        name=obs.name,
        state=state,
        state_since=since,
        stale=False,
        location=obs.location,
        approach_deadline=deadline,
    )


def next_participant_state(
    prev: ParticipantStatus | None,
    obs: ParticipantObservation,
    now: datetime,
    approach_timeout_min: float,
) -> ParticipantStatus:
    """Return the new status after ``obs`` (FR-302..FR-306)."""
    loc = obs.location
    if loc is ParticipantLocation.HOME:
        return _make(prev, obs, ParticipantState.HOME, now)
    if loc is ParticipantLocation.UNKNOWN:
        return _make(prev, obs, ParticipantState.UNKNOWN, now)
    if loc is ParticipantLocation.AWAY:
        return _make(prev, obs, ParticipantState.AWAY, now)

    # Approach zone.
    if prev is None:
        return _make(prev, obs, ParticipantState.AWAY, now)  # first observation
    if prev.state is ParticipantState.APPROACHING:
        # Still in the zone (or re-reported): keep the running deadline.
        return _make(
            prev, obs, ParticipantState.APPROACHING, now, prev.approach_deadline
        )
    if prev.location is ParticipantLocation.AWAY:
        deadline = approach_deadline(now, approach_timeout_min)
        return _make(prev, obs, ParticipantState.APPROACHING, now, deadline)
    # From home (leaving), from unknown (resync), or a timed-out approach re-reported.
    return _make(prev, obs, ParticipantState.AWAY, now)


def expire_participant(status: ParticipantStatus, now: datetime) -> ParticipantStatus:
    """Return ``status`` moved to ``away`` if its approach deadline has passed (FR-303)."""
    if (
        status.state is ParticipantState.APPROACHING
        and status.approach_deadline is not None
        and now >= status.approach_deadline
    ):
        return ParticipantStatus(
            participant_id=status.participant_id,
            name=status.name,
            state=ParticipantState.AWAY,
            state_since=now,
            stale=status.stale,
            location=status.location,
            approach_deadline=None,
        )
    return status
