"""Geofencing journey through the WebSocket API with HA person entities (ADR-021).

Requirements: FR-302 (Away target), FR-303 (approach timeout), FR-304 (overrides cleared),
FR-310..FR-313 (house presence, auto mode, manual hold, arrival lift), FR-330..FR-333
(HA person source, candidates). Simulated only: no hardware.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant

A, B, ZONE = "person.alice", "person.bob", "zone.work"


def _person(hass: HomeAssistant, entity_id: str, state: str) -> None:
    hass.states.async_set(entity_id, state, {"friendly_name": entity_id[7:].title()})


def _zone(hass: HomeAssistant, persons: list[str]) -> None:
    hass.states.async_set(
        ZONE, str(len(persons)), {"persons": persons, "radius": 300.0}
    )


async def test_leave_arrive_timeout_and_return_journey(start, hass) -> None:
    """FR-302..FR-313: the admin configures presence; the house leaves, one person
    approaches (lift), the approach times out, then someone comes home."""
    _person(hass, A, "home")
    _person(hass, B, "home")
    _zone(hass, [])
    e = await start()

    candidates = await e.admin.ok("heatwise/presence/candidates")
    assert {p["entity_id"] for p in candidates["persons"]} == {A, B}
    assert [z["entity_id"] for z in candidates["zones"]] == [ZONE]
    assert (await e.user.err("heatwise/presence/candidates"))["code"] == "unauthorized"

    await e.settings(
        presence={"participants": [A, B], "approach_zone": ZONE},
    )
    glob = (await e.state())["global"]
    assert glob["house_presence"] == "home"
    assert {p["device_id"] for p in glob["phones"]} == {A, B}

    await e.user.ok("heatwise/rooms/override/set", room_id=e.rid(), target=23)
    _person(hass, A, "not_home")
    _person(hass, B, "not_home")
    await e.env.advance(seconds=2)
    glob = (await e.state())["global"]
    assert (glob["mode"], glob["mode_source"]) == ("away", "presence")
    assert glob["reason_text_key"] == "everyone_away"
    room = await e.room()
    assert room["override"] is None and room["reason"] == "away"
    assert e.env.zone().target == 16.0

    _zone(hass, [A])
    _person(hass, A, "Work")
    await e.env.advance(seconds=2)
    glob = (await e.state())["global"]
    assert glob["house_presence"] == "arriving"
    assert glob["reason_text_key"] == "someone_arriving"
    room = await e.room()
    assert room["reason"] == "arriving" and e.env.zone().target == 20.0

    await e.env.advance(minutes=61)
    assert (await e.state())["global"]["house_presence"] == "away"
    assert (await e.room())["reason"] == "away"

    _zone(hass, [])
    _person(hass, B, "home")
    await e.env.advance(seconds=2)
    glob = (await e.state())["global"]
    assert (glob["mode"], glob["house_presence"]) == ("home", "home")
    assert (await e.room())["reason"] == "schedule"


async def test_manual_away_via_mode_set_is_held(start, hass) -> None:
    """FR-312/FR-301: ``mode/set away`` is manual and survives an arrival."""
    _person(hass, A, "home")
    _zone(hass, [])
    e = await start(settings={"presence": {"participants": [A], "approach_zone": ZONE}})
    result = await e.user.ok("heatwise/mode/set", mode="away")
    assert result["global_state"]["mode_source"] == "manual"
    _person(hass, A, "not_home")
    await e.env.advance(seconds=2)
    assert (await e.state())["global"]["mode_source"] == "presence"  # home -> away
    await e.user.ok("heatwise/mode/set", mode="away")
    _zone(hass, [A])
    _person(hass, A, "Work")
    await e.env.advance(seconds=2)
    assert (await e.room())["reason"] == "away"  # a manual Away is not lifted
