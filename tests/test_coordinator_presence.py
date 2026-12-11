"""HA-person presence wired into the running integration (ADR-021).

Requirements: FR-302 (Away target), FR-303 (approach timeout), FR-304 (overrides cleared
on Home -> Away, either source), FR-310 (house aggregation), FR-311 (auto mode), FR-312
(manual hold), FR-313 (arrival lift, reason ``arriving``), FR-330..FR-333 (HA person
source: mapping, resync, excluded unknown), FR-217/FR-212 (Off untouched).

Person and zone states are set in the HA state machine; time moves with the frozen clock.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant

from custom_components.heatwise.engine.clock import HassClock
from custom_components.heatwise.engine.presence import ParticipantLocation
from custom_components.heatwise.engine.presence.ha_source import HaPersonSource
from tests.harness.coordinator import RunningEnv, async_setup_running

A, B = "person.alice", "person.bob"
ZONE = "zone.work"


def _person(hass: HomeAssistant, entity_id: str, state: str, **attrs: Any) -> None:
    name = entity_id.split(".")[1].title()
    hass.states.async_set(entity_id, state, {"friendly_name": name, **attrs})


def _zone(hass: HomeAssistant, persons: list[str]) -> None:
    hass.states.async_set(
        ZONE,
        str(len(persons)),
        {
            "persons": persons,
            "latitude": 52.0,
            "longitude": 5.0,
            "radius": 500.0,
            "friendly_name": "Work",
        },
    )


async def _env(hass, hass_storage, sim, freezer, **presence: Any) -> RunningEnv:
    """Set up with persons A and B at home and the approach zone ``zone.work``."""
    _person(hass, A, "home")
    _person(hass, B, "home")
    _zone(hass, [])
    cfg: dict[str, Any] = {"participants": [A, B], "approach_zone": ZONE}
    cfg.update(presence)
    return await async_setup_running(
        hass, hass_storage, sim, freezer, settings={"presence": cfg}
    )


async def _all_leave(hass, env: RunningEnv) -> None:
    _person(hass, A, "not_home")
    _person(hass, B, "not_home")
    await env.advance(seconds=2)


def _state(env: RunningEnv) -> dict[str, Any]:
    return dict(env.coordinator.builder.global_state())


def _phones(env: RunningEnv) -> dict[str, str]:
    return {p["device_id"]: p["state"] for p in _state(env)["phones"]}


def _reason(env: RunningEnv) -> str:
    return env.coordinator.builder.room_state(env.room_id())["reason"]


async def test_two_persons_leave_sets_away_and_clears_overrides(
    hass, hass_storage, sim, freezer
):
    """FR-302/FR-304/FR-311: everyone away -> Away (presence source); short overrides go."""
    env = await _env(hass, hass_storage, sim, freezer)
    assert _state(env)["house_presence"] == "home"
    env.service.set_override(env.room_id(), 23.0, context=env.ctx())
    await env.advance(seconds=1)
    assert env.overrides.get_active(env.room_id()) is not None
    _person(hass, A, "not_home")
    await env.advance(seconds=2)
    assert env.data["global"]["mode"] == "home"  # B is still home
    _person(hass, B, "not_home")
    await env.advance(seconds=2)
    glob = env.data["global"]
    assert glob["mode"] == "away" and glob["mode_source"] == "presence"
    assert glob["changed_by_user_id"] is None
    assert env.overrides.get_active(env.room_id()) is None  # FR-304
    assert _reason(env) == "away" and env.zone().target == 16.0
    state = _state(env)
    assert state["house_presence"] == "away"
    assert state["reason_text_key"] == "everyone_away"
    assert _phones(env) == {A: "away", B: "away"}


async def test_approach_lifts_away_then_times_out_then_home(
    hass, hass_storage, sim, freezer
):
    """FR-303/FR-313/FR-310: approach zone -> arriving + lift; timeout -> away; home."""
    env = await _env(hass, hass_storage, sim, freezer)
    await _all_leave(hass, env)
    assert _reason(env) == "away"

    _zone(hass, [A])
    _person(hass, A, "Work")
    await env.advance(seconds=2)
    state = _state(env)
    assert state["house_presence"] == "arriving"
    assert state["reason_text_key"] == "someone_arriving"
    assert env.data["global"]["mode"] == "away"  # the mode itself is not changed
    assert env.coordinator.arrival_lift() is True
    assert _reason(env) == "arriving" and env.zone().target == 20.0  # back on schedule
    assert _phones(env)[A] == "approaching"

    await env.advance(minutes=61)  # approach_timeout_min = 60 (FR-303)
    assert _state(env)["house_presence"] == "away"
    assert env.coordinator.arrival_lift() is False
    assert _reason(env) == "away" and env.zone().target == 16.0

    _zone(hass, [])
    _person(hass, A, "home")
    await env.advance(seconds=2)
    glob = env.data["global"]
    assert glob["mode"] == "home" and glob["mode_source"] == "presence"
    assert _state(env)["house_presence"] == "home"
    assert _reason(env) == "schedule"


async def test_one_person_home_is_home(hass, hass_storage, sim, freezer):
    """FR-310/FR-311: any person home -> Home, even with the other away."""
    env = await _env(hass, hass_storage, sim, freezer)
    await _all_leave(hass, env)
    _person(hass, B, "home")
    await env.advance(seconds=2)
    assert env.data["global"]["mode"] == "home"
    assert _state(env)["house_presence"] == "home"


async def test_manual_away_holds_across_arriving_until_next_change(
    hass, hass_storage, sim, freezer
):
    """FR-312/FR-313: a manual Away is not lifted and holds until a home<->away change."""
    env = await _env(hass, hass_storage, sim, freezer)
    await _all_leave(hass, env)
    env.service.set_mode("away", env.ctx())  # take the mode over manually
    await env.advance(seconds=1)
    assert env.data["global"]["mode_source"] == "manual"

    _zone(hass, [A])
    _person(hass, A, "Work")
    await env.advance(seconds=2)
    assert _state(env)["house_presence"] == "arriving"
    assert env.coordinator.arrival_lift() is False  # manual Away is never lifted
    assert _reason(env) == "away"
    await env.advance(minutes=61)  # timeout -> away again, not a settled change
    assert env.data["global"]["mode_source"] == "manual"
    assert env.data["global"]["mode"] == "away"

    _zone(hass, [])
    _person(hass, A, "home")  # away -> home: control goes back to presence
    await env.advance(seconds=2)
    glob = env.data["global"]
    assert glob["mode"] == "home" and glob["mode_source"] == "presence"


async def test_mode_auto_returns_to_presence_and_persists(
    hass, hass_storage, sim, freezer
):
    """FR-312: mode/auto drops the manual hold; the mode follows the house."""
    env = await _env(hass, hass_storage, sim, freezer)
    await _all_leave(hass, env)
    env.service.set_mode("home", env.ctx())  # manual Home although everyone is away
    await env.advance(seconds=1)
    assert env.data["global"]["mode_source"] == "manual"

    result = env.service.set_mode_auto(env.ctx())
    await env.advance(seconds=1)
    glob = env.data["global"]
    assert glob["mode"] == "away" and glob["mode_source"] == "presence"
    assert result["global_state"]["mode_source"] == "presence"
    assert _state(env)["reason_text_key"] == "everyone_away"

    # presence drives it again: someone comes home -> Home
    _person(hass, A, "home")
    await env.advance(seconds=2)
    assert env.data["global"]["mode"] == "home"

    # Off is left too: automatic follows who is home
    env.service.set_mode("off", env.ctx())
    env.service.set_mode_auto(env.ctx())
    await env.advance(seconds=1)
    glob = env.data["global"]
    assert glob["mode"] == "home" and glob["mode_source"] == "presence"


async def test_manual_hold_ends_the_running_arrival_lift(
    hass, hass_storage, sim, freezer
):
    """FR-312/FR-313: setting Away manually during an arrival ends the lift."""
    env = await _env(hass, hass_storage, sim, freezer)
    await _all_leave(hass, env)
    _zone(hass, [A])
    _person(hass, A, "Work")
    await env.advance(seconds=2)
    assert _reason(env) == "arriving"
    env.service.set_mode("away", env.ctx())
    await env.advance(seconds=2)
    assert _reason(env) == "away" and env.zone().target == 16.0


async def test_auto_mode_off_updates_status_but_not_the_mode(
    hass, hass_storage, sim, freezer
):
    """FR-311: ``presence.auto_mode`` false -> status runs, the mode never changes."""
    env = await _env(hass, hass_storage, sim, freezer, auto_mode=False)
    await _all_leave(hass, env)
    assert _state(env)["house_presence"] == "away"
    assert env.data["global"]["mode"] == "home"
    assert _reason(env) == "schedule"
    _zone(hass, [A])
    _person(hass, A, "Work")
    await env.advance(seconds=2)
    assert _state(env)["house_presence"] == "arriving"
    assert env.coordinator.arrival_lift() is False


async def test_off_is_never_changed_by_presence(hass, hass_storage, sim, freezer):
    """FR-212/FR-311: global Off is untouched by leaving and coming back."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode("off", env.ctx())
    await env.advance(seconds=1)
    await _all_leave(hass, env)
    assert env.data["global"]["mode"] == "off"
    assert _state(env)["house_presence"] == "away"
    _person(hass, A, "home")
    await env.advance(seconds=2)
    assert env.data["global"]["mode"] == "off"
    assert _reason(env) == "global_off"


async def test_unavailable_person_is_excluded(hass, hass_storage, sim, freezer):
    """FR-330/FR-331: unknown/unavailable/missing persons do not count."""
    env = await _env(hass, hass_storage, sim, freezer)
    _person(hass, B, "unavailable")
    await env.advance(seconds=2)
    assert _state(env)["house_presence"] == "home"  # A is still home
    _person(hass, A, "not_home")
    await env.advance(seconds=2)
    assert _state(env)["house_presence"] == "away"  # only A counts
    assert env.data["global"]["mode"] == "away"
    assert _phones(env) == {A: "away", B: "unknown"}
    hass.states.async_remove(B)
    await env.advance(seconds=1)
    assert _phones(env)[B] == "unknown"


async def test_restart_is_a_resync_never_approaching(hass, hass_storage, sim, freezer):
    """FR-304/FR-333: a person already in the approach zone at (re)start is away."""
    env = await _env(hass, hass_storage, sim, freezer)
    _zone(hass, [A])
    _person(hass, A, "Work")
    _person(hass, B, "not_home")
    await env.advance(seconds=1)
    await env.restart()
    assert _phones(env) == {A: "away", B: "away"}
    assert _state(env)["house_presence"] == "away"


async def test_mode_auto_survives_a_restart(hass, hass_storage, sim, freezer):
    """FR-312: the presence source set by mode/auto is stored and drives the mode again."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode("off", env.ctx())
    env.service.set_mode_auto(env.ctx())
    await env.advance(seconds=1)
    await env.restart()
    glob = env.data["global"]
    assert glob["mode_source"] == "presence" and glob["mode"] == "home"

    await _all_leave(hass, env)
    assert env.data["global"]["mode"] == "away"


async def test_mode_auto_when_already_automatic_is_a_no_op(
    hass, hass_storage, sim, freezer
):
    """mode/auto on a presence-driven house changes, saves and publishes nothing."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode_auto(env.ctx())
    await env.advance(seconds=1)
    before = dict(env.data["global"])

    with (
        patch.object(env.coordinator.runtime, "async_schedule_save") as save,
        patch.object(env.coordinator.hub, "global_changed") as published,
    ):
        result = env.service.set_mode_auto(env.ctx())

    assert env.data["global"] == before
    assert result["global_state"]["mode_source"] == "presence"
    save.assert_not_called()
    published.assert_not_called()


async def test_presence_settings_change_resyncs_participants(
    hass, hass_storage, sim, freezer
):
    """FR-330: new participants are tracked at runtime without a reload."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.data["settings"]["writes"]["spacing_ms"] = 100
    env.service.set_settings({"presence": {"participants": [B]}}, env.ctx())
    env.data["settings"]["writes"]["spacing_ms"] = 0
    assert list(_phones(env)) == [B]
    _person(hass, B, "not_home")
    await env.advance(seconds=2)
    assert env.data["global"]["mode"] == "away"


async def test_source_maps_zone_by_radius_without_persons_attribute(
    hass: HomeAssistant,
):
    """FR-331: without a ``persons`` attribute the coordinates and radius decide."""
    hass.states.async_set(
        ZONE, "0", {"latitude": 52.0, "longitude": 5.0, "radius": 500.0}
    )
    _person(hass, A, "Work", latitude=52.001, longitude=5.0)
    _person(hass, B, "not_home", latitude=53.0, longitude=5.0)
    source = HaPersonSource(hass, HassClock(), [A, B, "person.ghost"], ZONE)
    locations = {o.participant_id: o.location for o in source.observations()}
    assert locations == {
        A: ParticipantLocation.APPROACH_ZONE,
        B: ParticipantLocation.AWAY,
        "person.ghost": ParticipantLocation.UNKNOWN,
    }
    _person(hass, B, "home")
    assert (
        next(o for o in source.observations() if o.participant_id == B).location
        is ParticipantLocation.HOME
    )


# --- the "set manually" caption (FR-311, FR-312; docs/05 S-01, OQ-029) ---------------------


async def test_fr312_manual_away_with_participants_shows_set_manually(
    hass, hass_storage, sim, freezer
):
    """FR-312: a manual Away that presence could override carries the caption."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode("away", env.ctx())
    await env.advance(seconds=2)
    state = _state(env)
    assert state["mode_source"] == "manual" and state["mode"] == "away"
    assert state["reason_text_key"] == "set_manually"


async def test_fr312_no_participants_no_caption(hass, hass_storage, sim, freezer):
    """FR-311/FR-312: nobody to follow (a fresh install) -> no caption under Home/Away."""
    env = await _env(hass, hass_storage, sim, freezer, participants=[])
    for mode in ("home", "away"):
        env.service.set_mode(mode, env.ctx())
        await env.advance(seconds=2)
        state = _state(env)
        assert state["mode_source"] == "manual"
        assert state["reason_text_key"] is None


async def test_fr311_auto_mode_off_no_caption(hass, hass_storage, sim, freezer):
    """FR-311: with the automatic Home/Away switch off nothing overrides a manual mode."""
    env = await _env(hass, hass_storage, sim, freezer, auto_mode=False)
    env.service.set_mode("away", env.ctx())
    await env.advance(seconds=2)
    assert _state(env)["reason_text_key"] is None


async def test_fr312_manual_off_never_has_a_caption(hass, hass_storage, sim, freezer):
    """FR-312: Off is never changed by presence, so it shows no caption."""
    env = await _env(hass, hass_storage, sim, freezer)
    env.service.set_mode("off", env.ctx())
    await env.advance(seconds=2)
    state = _state(env)
    assert state["mode"] == "off" and state["mode_source"] == "manual"
    assert state["reason_text_key"] is None
