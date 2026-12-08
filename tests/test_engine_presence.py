"""Pure presence engine (09 § Presence and away; FR-302..FR-313, D3, D4)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from custom_components.heatwise.const import GlobalMode, HousePresence, ModeSource
from custom_components.heatwise.engine.presence import (
    ParticipantLocation as L,
    ParticipantObservation,
    ParticipantState as S,
    PresenceEngine,
    PresenceSource,
    aggregate,
    arrival_lift_active,
    decide_mode,
    expire_participant,
    next_participant_state,
)

T0 = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
H, A, AR, U = (
    HousePresence.HOME,
    HousePresence.AWAY,
    HousePresence.ARRIVING,
    HousePresence.UNKNOWN,
)
M, P = ModeSource.MANUAL, ModeSource.PRESENCE
HOME, AWAY, OFF = GlobalMode.HOME, GlobalMode.AWAY, GlobalMode.OFF


def obs(loc, pid="p1", at=T0):
    return ParticipantObservation(pid, pid, loc, at)


def step(prev, loc, now=T0, timeout=60):
    return next_participant_state(prev, obs(loc, at=now), now, timeout)


def approaching(pid="p1"):
    return next_participant_state(
        next_participant_state(None, obs(L.AWAY, pid), T0, 60),
        obs(L.APPROACH_ZONE, pid),
        T0,
        60,
    )


def test_fr302_home_location_is_home():
    assert step(None, L.HOME).state is S.HOME


def test_fr302_unknown_location_is_unknown():
    assert step(step(None, L.HOME), L.UNKNOWN).state is S.UNKNOWN


def test_fr303_approach_from_away_is_approaching_with_deadline():
    away = step(None, L.AWAY)
    now = T0 + timedelta(minutes=5)
    s = step(away, L.APPROACH_ZONE, now, timeout=30)
    assert s.state is S.APPROACHING
    assert s.approach_deadline == now + timedelta(minutes=30)


def test_fr304_first_observation_in_approach_zone_is_never_approaching():
    assert step(None, L.APPROACH_ZONE).state is S.AWAY


def test_fr304_resync_from_unknown_in_approach_zone_is_not_approaching():
    unknown = step(None, L.UNKNOWN)
    assert step(unknown, L.APPROACH_ZONE).state is S.AWAY


def test_fr305_leaving_home_through_the_approach_zone_is_away():
    home = step(None, L.HOME)
    leaving = step(home, L.APPROACH_ZONE)
    assert leaving.state is S.AWAY
    # Re-reporting the zone does not turn it into an arrival.
    assert step(leaving, L.APPROACH_ZONE).state is S.AWAY


def test_fr303_approach_timeout_expires_to_away():
    s = step(step(None, L.AWAY), L.APPROACH_ZONE, T0, timeout=10)
    assert expire_participant(s, T0 + timedelta(minutes=9, seconds=59)) is s
    done = expire_participant(s, T0 + timedelta(minutes=10))
    assert done.state is S.AWAY and done.approach_deadline is None
    # a repeated zone observation after the timeout is not a new approach
    assert step(done, L.APPROACH_ZONE).state is S.AWAY


def test_fr303_leaving_approach_zone_is_away_and_arriving_home_is_home():
    s = approaching()
    assert step(s, L.AWAY).state is S.AWAY
    assert step(s, L.HOME).state is S.HOME


def test_fr303_repeated_zone_observation_keeps_deadline():
    s = approaching()
    again = step(s, L.APPROACH_ZONE, T0 + timedelta(minutes=5))
    assert again.approach_deadline == s.approach_deadline
    assert again.state_since == s.state_since


def test_fr306_engine_tracks_participants_and_deadlines():
    eng = PresenceEngine(approach_timeout_min=10)
    eng.update_participant(obs(L.AWAY, "a"), T0)
    eng.update_participant(obs(L.APPROACH_ZONE, "a"), T0)
    eng.update_participant(obs(L.AWAY, "b"), T0)
    eng.update_participant(obs(L.APPROACH_ZONE, "b"), T0 + timedelta(minutes=2))
    assert eng.aggregate() is AR
    assert eng.next_deadline() == T0 + timedelta(minutes=10)
    expired = eng.expire_due(T0 + timedelta(minutes=10))
    assert [s.participant_id for s in expired] == ["a"]
    assert eng.next_deadline() == T0 + timedelta(minutes=12)
    eng.expire_due(T0 + timedelta(minutes=12))
    assert eng.aggregate() is A
    eng.remove_participant("a")
    eng.remove_participant("b")
    assert eng.aggregate() is U and eng.next_deadline() is None


def test_fr312_engine_settled_house_ignores_arriving_and_unknown():
    eng = PresenceEngine()
    assert eng.settled_house is None
    eng.mark_settled(A)
    eng.mark_settled(AR)
    eng.mark_settled(U)
    assert eng.settled_house is A


def test_fr302_source_protocol_is_structural():
    class Src:
        def start(self): ...
        def stop(self): ...
        def observations(self):
            return []

        def set_change_callback(self, callback): ...

    assert isinstance(Src(), PresenceSource)


# --- aggregation (FR-310) ----------------------------------------------------------------


def _build(states):
    out = []
    for i, st in enumerate(states):
        pid = str(i)
        if st is S.APPROACHING:
            out.append(approaching(pid))
        else:
            loc = {S.HOME: L.HOME, S.AWAY: L.AWAY, S.UNKNOWN: L.UNKNOWN}[st]
            out.append(next_participant_state(None, obs(loc, pid), T0, 60))
    return out


@pytest.mark.parametrize(
    ("states", "house"),
    [
        ([], U),
        ([S.UNKNOWN], U),
        ([S.UNKNOWN, S.UNKNOWN], U),
        ([S.HOME], H),
        ([S.HOME, S.AWAY], H),
        ([S.HOME, S.APPROACHING], H),
        ([S.APPROACHING, S.AWAY], AR),
        ([S.APPROACHING, S.UNKNOWN], AR),
        ([S.AWAY], A),
        ([S.AWAY, S.AWAY], A),
        ([S.AWAY, S.UNKNOWN], A),
    ],
)
def test_fr310_house_aggregation(states, house):
    assert aggregate(_build(states)) is house


# --- mode automation (FR-311, FR-312, D3, D4) ---------------------------------------------


def test_fr311_everyone_away_sets_presence_away():
    d = decide_mode(HOME, P, H, A, auto_mode=True)
    assert (d.new_mode, d.new_source, d.reason_text_key) == (AWAY, P, "everyone_away")
    assert d.changed


def test_fr311_someone_home_sets_presence_home():
    d = decide_mode(AWAY, P, A, H, auto_mode=True)
    assert (d.new_mode, d.new_source) == (HOME, P)


def test_fr311_first_settle_from_unknown_applies_to_presence_mode():
    assert decide_mode(HOME, P, None, A, auto_mode=True).new_mode is AWAY


@pytest.mark.parametrize("new", [AR, U])
@pytest.mark.parametrize("mode", [HOME, AWAY])
def test_fr311_arriving_and_unknown_never_change_mode(mode, new):
    assert not decide_mode(mode, P, A, new, auto_mode=True).changed


def test_fr311_someone_arriving_reason_while_presence_away():
    d = decide_mode(AWAY, P, A, AR, auto_mode=True)
    assert not d.changed and d.reason_text_key == "someone_arriving"


@pytest.mark.parametrize("new", [H, A, AR, U])
def test_fr311_off_is_never_changed(new):
    d = decide_mode(OFF, P, A, new, auto_mode=True)
    assert not d.changed and d.reason_text_key is None


def test_fr311_auto_mode_off_changes_nothing():
    assert not decide_mode(HOME, P, H, A, auto_mode=False).changed


def test_fr312_manual_hold_survives_non_settled_changes():
    for prev, new in [(A, AR), (A, U), (None, H), (None, A), (H, H), (A, A)]:
        d = decide_mode(HOME, M, prev, new, auto_mode=True)
        assert not d.changed and d.reason_text_key == "set_manually"


def test_fr312_manual_hold_released_by_home_away_change():
    # manual Home while everyone is away; someone arrives home -> Home, presence
    d = decide_mode(HOME, M, A, H, auto_mode=True)
    assert (d.new_mode, d.new_source) == (HOME, P)
    # then everyone leaves
    d = decide_mode(HOME, P, H, A, auto_mode=True)
    assert (d.new_mode, d.new_source) == (AWAY, P)


def test_fr312_manual_away_while_home_ends_when_last_person_leaves():
    d = decide_mode(AWAY, M, H, A, auto_mode=True)
    assert (d.new_mode, d.new_source) == (AWAY, P)  # presence agrees; D4 applies now
    d = decide_mode(AWAY, M, A, H, auto_mode=True)
    assert (d.new_mode, d.new_source) == (HOME, P)


# --- arrival lift (D4) --------------------------------------------------------------------


def test_fr312_d4_arrival_lift_only_for_presence_sourced_away():
    assert arrival_lift_active(AWAY, P, AR)
    assert not arrival_lift_active(AWAY, M, AR)  # manual Away never lifted
    assert not arrival_lift_active(AWAY, P, A)
    assert not arrival_lift_active(AWAY, P, H)
    assert not arrival_lift_active(HOME, P, AR)
    assert not arrival_lift_active(OFF, P, AR)
    assert not arrival_lift_active(AWAY, P, AR, auto_mode=False)
