"""Home Assistant ``person`` presence source (ADR-021; FR-330..FR-333).

Implements :class:`~.types.PresenceSource` over the HA state machine: the chosen
``presence.participants`` (``person.*``) and the optional approach zone. The source only
maps raw HA state to a :class:`~.types.ParticipantLocation`; all state logic (approach
transitions, timeout, resync) lives in the pure engine.

Mapping (FR-331): person ``home`` -> home; person inside the approach zone (zone
``persons`` attribute, else the person's coordinates within the zone radius) ->
approach zone; any other state -> away; ``unknown``/``unavailable``/missing entity ->
unknown.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from datetime import datetime
from typing import TYPE_CHECKING

from homeassistant.const import STATE_HOME, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, State, callback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import location as location_util

from .types import ParticipantLocation, ParticipantObservation

if TYPE_CHECKING:
    from ..types import Clock

__all__ = ["HaPersonSource"]


class HaPersonSource:
    """Observe HA ``person`` entities against HA zones (a ``PresenceSource``)."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        participants: Iterable[str],
        approach_zone: str | None,
    ) -> None:
        """Create the source for ``participants`` and the approach zone (or ``None``)."""
        self._hass = hass
        self._clock = clock
        self._participants = list(participants)
        self._zone = approach_zone
        self._callback: Callable[[ParticipantObservation], None] | None = None
        self._unsub: CALLBACK_TYPE | None = None
        self._last: dict[str, tuple[ParticipantLocation, str]] = {}

    # --- PresenceSource ----------------------------------------------------------------

    def set_change_callback(
        self, callback_: Callable[[ParticipantObservation], None] | None
    ) -> None:
        """Register (or clear) the callback for a changed observation."""
        self._callback = callback_

    def start(self) -> None:
        """Subscribe to the participants and the approach zone."""
        self.stop()
        self._last = {o.participant_id: _key(o) for o in self.observations()}
        entities = list(self._participants)
        if self._zone:
            entities.append(self._zone)
        if entities:
            self._unsub = async_track_state_change_event(
                self._hass, entities, self._on_state
            )

    def stop(self) -> None:
        """Release the state listener."""
        if self._unsub is not None:
            self._unsub()
            self._unsub = None

    def observations(self) -> Sequence[ParticipantObservation]:
        """Return the current observation of every participant (a resync snapshot)."""
        now = self._clock.now()
        return [self._observe(pid, now) for pid in self._participants]

    # --- mapping -----------------------------------------------------------------------

    def _observe(self, entity_id: str, now: datetime) -> ParticipantObservation:
        state = self._hass.states.get(entity_id)
        name = (
            str(state.attributes.get("friendly_name") or entity_id)
            if state is not None
            else entity_id
        )
        return ParticipantObservation(entity_id, name, self._location(state), now)

    def _location(self, state: State | None) -> ParticipantLocation:
        if state is None or state.state in (STATE_UNKNOWN, STATE_UNAVAILABLE):
            return ParticipantLocation.UNKNOWN
        if state.state == STATE_HOME:
            return ParticipantLocation.HOME
        if self._in_approach_zone(state):
            return ParticipantLocation.APPROACH_ZONE
        return ParticipantLocation.AWAY

    def _in_approach_zone(self, person: State) -> bool:
        if not self._zone:
            return False
        zone = self._hass.states.get(self._zone)
        if zone is None:
            return False
        persons = zone.attributes.get("persons")
        if persons is not None:
            return person.entity_id in persons
        lat = person.attributes.get("latitude")
        lon = person.attributes.get("longitude")
        z_lat = zone.attributes.get("latitude")
        z_lon = zone.attributes.get("longitude")
        radius = zone.attributes.get("radius")
        if None in (lat, lon, z_lat, z_lon, radius):
            return False
        dist = location_util.distance(lat, lon, z_lat, z_lon)
        return dist is not None and dist <= float(radius)

    # --- change handling ---------------------------------------------------------------

    @callback
    def _on_state(self, event: Event) -> None:
        """A person or the zone changed: report observations whose location changed."""
        entity_id = event.data["entity_id"]
        ids = self._participants if entity_id == self._zone else [entity_id]
        now = self._clock.now()
        for pid in ids:
            if pid not in self._participants:
                continue
            obs = self._observe(pid, now)
            if self._last.get(pid) == _key(obs):
                continue
            self._last[pid] = _key(obs)
            if self._callback is not None:
                self._callback(obs)


def _key(obs: ParticipantObservation) -> tuple[ParticipantLocation, str]:
    return obs.location, obs.name
