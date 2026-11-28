"""MVP control journeys end to end (02 flows (c)/(d), 09 control logic).

Every journey starts from a WebSocket command or a simulated device change and ends with
what the simulated zone and the ``heatwise/state/get`` snapshot show. Time moves only
through the frozen clock. Requirements: FR-204 (schedule run incl. DST), FR-211/FR-212/
FR-240/FR-218 (app overrides and their ends), FR-215 (boost), FR-214 (resume, resume all),
FR-217/FR-301/FR-210 (global mode), FR-221..FR-223 (external change), FR-225 (burst),
NFR-012 (user context), NFR-201 (writes only on triggers).
"""

from __future__ import annotations

from datetime import timedelta

from homeassistant.util import dt as dt_util
import pytest

from tests.harness import SimZone, coordinator as harness_coordinator
from tests.harness.coordinator import week_of


def _sets(zone: SimZone) -> list[float]:
    return [c.data["temperature"] for c in zone.calls_of("set_temperature")]


# --- schedule run -------------------------------------------------------------------------


async def test_a_weekday_schedule_runs_through_the_day_without_polling(start) -> None:
    """FR-204/NFR-201: one write per target-changing boundary, none in between."""
    e = await start()
    zone = e.env.zone()
    room = await e.room()
    assert room["effective_target"] == 20.0 and room["reason"] == "schedule"
    assert room["next_change"]["target"] == 21.0

    await e.env.advance(minutes=14)
    assert _sets(zone) == []  # nothing before the boundary (10:14)
    await e.env.advance(minutes=2)  # 10:16
    assert zone.target == 21.0 and _sets(zone) == [21.0]
    assert (await e.room())["effective_target"] == 21.0
    await e.env.advance(hours=7, minutes=50)  # 18:06
    assert zone.target == 18.0 and _sets(zone) == [21.0, 18.0]
    await e.env.advance(hours=6)  # 00:06 Tuesday
    assert zone.target == 17.0
    await e.env.advance(hours=6, minutes=30)  # 06:36
    assert zone.target == 20.0 and len(_sets(zone)) == 4
    assert e.env.overrides.get_active(e.rid()) is None  # echoes never became overrides
    ctx = zone.last_call_context
    assert ctx is not None and ctx.user_id is None  # NFR-012: automatic, no user


@pytest.mark.parametrize(
    ("start_utc", "before", "after"),
    [
        # Spring forward 2027-03-28: 02:30 does not exist, so it takes effect at the first
        # valid instant after the gap (03:00 CEST = 01:00 UTC).
        (
            "2027-03-27T22:00:00+00:00",
            "2027-03-28T00:59:00+00:00",
            "2027-03-28T01:02:00+00:00",
        ),
        # Fall back 2027-10-31: 02:30 occurs twice and fires once, at its first
        # occurrence (02:30 CEST = 00:30 UTC), not again at 02:30 CET (01:30 UTC).
        (
            "2027-10-30T22:00:00+00:00",
            "2027-10-31T00:29:00+00:00",
            "2027-10-31T00:31:00+00:00",
        ),
    ],
    ids=["spring_forward", "fall_back"],
)
async def test_a_dst_day_applies_each_boundary_once(
    start, monkeypatch, start_utc, before, after
) -> None:
    """FR-204: DST rules of 09 § Time zone and DST (local boundaries, real durations)."""
    monkeypatch.setattr(harness_coordinator, "START_UTC", start_utc)
    days = week_of(("00:00", 17.0), ("02:30", 19.0), ("06:30", 20.0), ("22:30", 17.0))
    e = await start(days=days, initial_target=17.0)
    zone = e.env.zone()
    assert (await e.room())["effective_target"] == 17.0

    from datetime import datetime

    async def to(instant: str) -> None:
        delta = datetime.fromisoformat(instant) - dt_util.utcnow()
        await e.env.advance(seconds=delta.total_seconds())

    await to(before)
    assert zone.target == 17.0 and _sets(zone) == []
    await to(after)
    assert zone.target == 19.0 and _sets(zone) == [19.0]
    # the repeated hour (fall back) must not fire the boundary a second time
    await to((datetime.fromisoformat(after) + timedelta(hours=1)).isoformat())
    assert _sets(zone) == [19.0]
    assert (await e.room())["effective_target"] == 19.0


# --- app overrides -------------------------------------------------------------------------


async def test_override_until_next_block_expires_at_the_boundary(start) -> None:
    """FR-211/FR-212: replaces the schedule now, ends at the next target change (10:15)."""
    e = await start()
    zone, rid = e.env.zone(), e.rid()
    result = await e.user.ok("heatwise/rooms/override/set", room_id=rid, target=22.5)
    await e.env.advance(seconds=1)
    assert zone.target == 22.5
    room = await e.room()
    assert room["reason"] == "override" and room["override"]["source"] == "app"
    assert room["override"]["end_type"] == "until_next_block"
    assert room["override"]["ends_at"] == "2026-11-23T09:15:00Z"
    assert result["room_state"]["effective_target"] == 22.5
    assert zone.last_call_context.user_id == e.env.user.id  # NFR-012
    await e.env.advance(minutes=16)
    assert (await e.room())["override"] is None and zone.target == 21.0


async def test_override_fixed_duration_and_until_resumed_ends(start) -> None:
    """FR-240: per-change ``end`` replaces the room policy; until_resumed never expires."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    living, bedroom = e.rid(), e.rid("Bedroom")
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=living,
        target=23.0,
        end={"type": "fixed_duration", "duration_min": 30},
    )
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=bedroom,
        target=19.0,
        end={"type": "until_resumed"},
    )
    state = await e.state()
    rooms = {r["name"]: r for r in state["rooms"]}
    assert rooms["Living room"]["override"]["end_type"] == "fixed_duration"
    assert rooms["Living room"]["override"]["ends_at"].startswith("2026-11-23T09:30:")
    assert rooms["Bedroom"]["override"]["ends_at"] is None
    await e.env.advance(minutes=31)  # 10:31 > 10:15: a fixed duration ignores the block
    rooms = {r["name"]: r for r in (await e.state())["rooms"]}
    assert rooms["Living room"]["override"] is None
    assert e.env.zone("Living room").target == 21.0
    assert rooms["Bedroom"]["override"]["target"] == 19.0
    await e.env.advance(hours=30)
    assert (await e.room("Bedroom"))["override"]["end_type"] == "until_resumed"
    assert e.env.zone("Bedroom").target == 19.0


async def test_room_policy_applies_without_an_end_and_end_wins_with_one(start) -> None:
    """FR-218/FR-240: ``fixed_duration`` policy 45 min; an explicit end replaces it."""
    e = await start()
    rid = e.rid()
    await e.admin.ok(
        "heatwise/rooms/update",
        room_id=rid,
        override_policy={"type": "fixed_duration", "duration_min": 45},
    )
    await e.user.ok("heatwise/rooms/override/set", room_id=rid, target=22.0)
    assert (await e.room())["override"]["end_type"] == "fixed_duration"
    assert (await e.room())["override"]["ends_at"].startswith("2026-11-23T09:45:")
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=rid,
        target=22.0,
        end={"type": "until_resumed"},
    )
    assert (await e.room())["override"]["end_type"] == "until_resumed"


async def test_boost_runs_its_duration_and_restarts(start) -> None:
    """FR-215: boost (25 °C, 30 min) replaces any override; again restarts the duration."""
    e = await start()
    zone, rid = e.env.zone(), e.rid()
    await e.user.ok("heatwise/rooms/override/set", room_id=rid, target=19.0)
    await e.user.ok("heatwise/rooms/boost/start", room_id=rid)
    await e.env.advance(seconds=1)
    room = await e.room()
    assert zone.target == 25.0 and room["reason"] == "boost"
    await e.env.advance(minutes=20)  # past the 10:15 block boundary: boost stays
    assert (await e.room())["reason"] == "boost"
    await e.user.ok("heatwise/rooms/boost/start", room_id=rid)  # restarts at 10:20
    await e.env.advance(minutes=25)  # 10:45: the first 30 min would have ended at 10:30
    assert (await e.room())["reason"] == "boost" and zone.target == 25.0
    await e.env.advance(minutes=10)  # 10:55 > 10:50
    room = await e.room()
    assert room["override"] is None and zone.target == 21.0


async def test_resume_and_resume_all(start) -> None:
    """FR-214: Resume deletes the override and writes at once; no override is a no-op."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    living, bedroom = e.rid(), e.rid("Bedroom")
    await e.user.ok("heatwise/rooms/override/set", room_id=living, target=24.0)
    await e.user.ok("heatwise/rooms/override/set", room_id=bedroom, target=18.5)
    await e.env.advance(seconds=1)
    assert e.env.zone("Living room").target == 24.0
    await e.user.ok("heatwise/rooms/override/resume", room_id=living)
    await e.env.advance(seconds=1)
    assert e.env.zone("Living room").target == 20.0  # back at once, no timer needed
    assert (await e.room("Bedroom"))["override"] is not None
    await e.user.ok("heatwise/rooms/override/resume", room_id=living)  # no-op succeeds
    await e.user.ok("heatwise/overrides/resume_all")
    await e.env.advance(seconds=1)
    assert e.env.zone("Bedroom").target == 20.0
    assert all(r["override"] is None for r in (await e.state())["rooms"])


# --- global mode ---------------------------------------------------------------------------


async def test_global_off_clears_overrides_and_an_override_beats_it(start) -> None:
    """FR-217/FR-301/FR-210: Off clears everything; a later override applies to its room."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    living, bedroom = e.rid(), e.rid("Bedroom")
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=living,
        target=22.0,
        end={"type": "until_resumed"},
    )
    await e.user.ok("heatwise/rooms/boost/start", room_id=bedroom)
    result = await e.user.ok("heatwise/mode/set", mode="off")
    assert result["global_state"]["mode"] == "off"
    await e.env.advance(seconds=2)
    for name in ("Living room", "Bedroom"):
        assert e.env.zone(name).hvac_mode == "off"
        room = await e.room(name)
        assert room["override"] is None and room["reason"] == "global_off"
    await e.user.ok("heatwise/rooms/override/set", room_id=living, target=21.0)
    await e.env.advance(seconds=2)
    assert e.env.zone("Living room").hvac_mode == "heat"
    assert e.env.zone("Living room").target == 21.0  # FR-210
    assert e.env.zone("Bedroom").hvac_mode == "off"
    await e.user.ok("heatwise/mode/set", mode="home")
    await e.env.advance(seconds=2)
    assert e.env.zone("Bedroom").hvac_mode == "heat"
    assert e.env.zone("Bedroom").target == 20.0
    assert (await e.state())["global"]["mode"] == "home"


# --- external changes ----------------------------------------------------------------------


async def test_a_dial_change_becomes_an_override_per_policy_until_resumed(
    start,
) -> None:
    """FR-221..FR-223/FR-218: debounced, labelled "set on device", ends per room policy."""
    e = await start()
    zone, rid = e.env.zone(), e.rid()
    await e.admin.ok(
        "heatwise/rooms/update",
        room_id=rid,
        override_policy={"type": "fixed_duration", "duration_min": 60},
    )
    zone.external_change(target=22.5)
    await e.env.advance(seconds=5)
    assert (await e.room())["override"] is None  # still inside the 10 s debounce
    await e.env.advance(seconds=10)
    override = (await e.room())["override"]
    assert override["source"] == "external" and override["sub_source"] == "device"
    assert override["target"] == 22.5 and override["end_type"] == "fixed_duration"
    assert zone.calls_of("set_temperature") == []  # nothing is written back (FR-223)
    await e.user.ok("heatwise/rooms/override/resume", room_id=rid)
    await e.env.advance(seconds=2)
    assert (await e.room())["override"] is None and zone.target == 20.0


async def test_a_change_to_the_scheduled_value_creates_no_override(start) -> None:
    """FR-223: a final value equal to the effective target is not a manual change."""
    e = await start()
    zone = e.env.zone()
    zone.external_change(target=22.0)
    await e.env.advance(seconds=4)
    zone.external_change(target=20.0)  # dial turned back inside the debounce
    await e.env.advance(seconds=15)
    assert (await e.room())["override"] is None and zone.calls == []


async def test_a_burst_of_tado_changes_becomes_reconciled_overrides(start) -> None:
    """FR-225: half of the tado_homekit zones (min 2) changing within 2 min -> burst."""
    e = await start(profile="tado_homekit", rooms=(("Living room", 2),))
    first, second = e.env.zone("Living room", 0), e.env.zone("Living room", 1)
    await e.env.advance(seconds=60)  # the startup lease write and its verification
    e.env.sim.clear_calls()
    first.external_change(target=23.0)
    await e.env.advance(seconds=3)
    second.external_change(target=23.0)
    await e.env.advance(seconds=15)
    override = (await e.room())["override"]
    assert override is not None
    assert override["source"] == "reconciled" and override["sub_source"] == "burst"
    assert override["end_type"] == "until_next_block"  # a reconciled override
    assert all(t == 23.0 for t in _sets(first) + _sets(second))  # no write against it
    await e.env.advance(minutes=4)  # the burst hold (3 min) is over; override stays
    assert (await e.room())["override"] is not None


# --- unavailable zones -----------------------------------------------------------------------


async def test_unavailable_zone_is_never_written_and_catches_up_on_reconnect(
    start,
) -> None:
    """FR-239/FR-234: no write while unavailable; marked dirty; written after the settle."""
    e = await start()
    zone = e.env.zone()
    zone.set_available(False)
    await e.env.advance(seconds=2)
    room = await e.room()
    assert room["zones"][0]["available"] is False
    await e.env.advance(minutes=16)  # the 10:15 boundary passes while it is offline
    assert zone.calls == []
    assert (await e.room())["reason"] == "unavailable"  # 04: no zone available
    zone.set_available(True)
    await e.env.advance(seconds=5)
    assert zone.calls == []  # still inside the settle window
    await e.env.advance(seconds=10)
    assert zone.target == 21.0 and e.env.overrides.get_active(e.rid()) is None
    assert (await e.room())["zones"][0]["write_state"] == "ok"
