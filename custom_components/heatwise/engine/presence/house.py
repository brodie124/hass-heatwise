"""House presence, mode automation and arrival lift (09 § House presence, Global mode
automation; FR-310, FR-311, FR-312, FR-313, D3, D4). Pure functions."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from ...const import GlobalMode, HousePresence, ModeSource
from .types import ParticipantState, ParticipantStatus

__all__ = [
    "ModeDecision",
    "aggregate",
    "arrival_lift_active",
    "decide_mode",
    "reason_text_key",
]

REASON_EVERYONE_AWAY = "everyone_away"
REASON_SOMEONE_ARRIVING = "someone_arriving"
REASON_SET_MANUALLY = "set_manually"


def aggregate(statuses: Iterable[ParticipantStatus]) -> HousePresence:
    """Aggregate counting participants into a house presence (FR-310).

    Any home -> home; else any approaching -> arriving; else at least one away ->
    away; else (none, or all unknown) -> unknown. Unknown participants are excluded.
    """
    states = {s.state for s in statuses}
    if ParticipantState.HOME in states:
        return HousePresence.HOME
    if ParticipantState.APPROACHING in states:
        return HousePresence.ARRIVING
    if ParticipantState.AWAY in states:
        return HousePresence.AWAY
    return HousePresence.UNKNOWN


@dataclass(frozen=True, slots=True)
class ModeDecision:
    """Result of :func:`decide_mode`: an optional new mode/source plus a reason key."""

    new_mode: GlobalMode | None
    new_source: ModeSource | None
    reason_text_key: str | None

    @property
    def changed(self) -> bool:
        """Return True when the mode or its source must be updated."""
        return self.new_mode is not None


def reason_text_key(
    mode: GlobalMode, source: ModeSource, house: HousePresence
) -> str | None:
    """Return the status-line reason key for the resulting mode (FR-313)."""
    if mode is GlobalMode.OFF:
        return None
    if source is ModeSource.MANUAL:
        return REASON_SET_MANUALLY
    if mode is GlobalMode.AWAY:
        if house is HousePresence.ARRIVING:
            return REASON_SOMEONE_ARRIVING
        return REASON_EVERYONE_AWAY
    return None


def decide_mode(
    mode: GlobalMode,
    mode_source: ModeSource,
    previous_house: HousePresence | None,
    new_house: HousePresence,
    *,
    auto_mode: bool,
) -> ModeDecision:
    """Decide whether a house-presence change changes the global mode (FR-311, FR-312).

    ``previous_house`` is the last *settled* (home/away) house presence, not merely the
    previous value: a hold ends at a change between home and away and arriving/unknown
    in between do not count (09 manual hold). ``None`` means never settled.
    Never changes Off; ``arriving``/``unknown`` never change the mode (D3/D4). A manual
    Home/Away (``mode_source`` manual) holds until a settled home<->away change, which
    hands control back to presence.
    """

    def keep() -> ModeDecision:
        return ModeDecision(None, None, reason_text_key(mode, mode_source, new_house))

    if not auto_mode or mode is GlobalMode.OFF:
        return keep()
    if new_house not in (HousePresence.HOME, HousePresence.AWAY):
        return keep()

    target = GlobalMode.HOME if new_house is HousePresence.HOME else GlobalMode.AWAY
    if mode_source is ModeSource.MANUAL:
        settled_change = (
            previous_house
            in (
                HousePresence.HOME,
                HousePresence.AWAY,
            )
            and previous_house != new_house
        )
        if not settled_change:
            return keep()
    elif mode is target:
        return keep()

    return ModeDecision(
        target,
        ModeSource.PRESENCE,
        reason_text_key(target, ModeSource.PRESENCE, new_house),
    )


def arrival_lift_active(
    mode: GlobalMode,
    mode_source: ModeSource,
    house: HousePresence,
    *,
    auto_mode: bool = True,
) -> bool:
    """Return True while the arrival lift applies (09 ``arrival_lift()``; D4, FR-312).

    Only a presence-sourced Away is lifted; a manual Away never is.
    """
    return (
        auto_mode
        and mode is GlobalMode.AWAY
        and mode_source is ModeSource.PRESENCE
        and house is HousePresence.ARRIVING
    )
