"""State payloads and the subscription API (04 Subscription events).

Requirements: FR-109/NFR-101 (runtime changes reach clients), FR-120/FR-123 (everything
the UI needs through the subscription), 04 RoomState / GlobalState / snapshot shapes and
the per-room throttle of one event per second.
"""

from __future__ import annotations

from typing import Any

from custom_components.heatwise.const import NoticeCode
from custom_components.heatwise.models import (
    GlobalState,
    RoomState,
    Snapshot,
    ZoneLive,
)
from tests.harness import MANIFEST_VERSION, SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running, week_of


class Recorder:
    """Collects ``(event_type, payload)`` tuples from a subscription."""

    def __init__(self) -> None:
        """Create an empty recorder."""
        self.events: list[tuple[str, Any]] = []

    def __call__(self, event_type: str, payload: Any) -> None:
        """Record an event."""
        self.events.append((event_type, payload))

    def of(self, event_type: str) -> list[Any]:
        """Return the payloads of one event type."""
        return [p for t, p in self.events if t == event_type]

    def types(self) -> list[str]:
        """Return the event types in arrival order."""
        return [t for t, _ in self.events]


async def _env(
    hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, **kw: Any
) -> RunningEnv:
    return await async_setup_running(hass, hass_storage, sim, freezer, **kw)


def _subscribe(env: RunningEnv, user: Any = None) -> tuple[Recorder, Any]:
    recorder = Recorder()
    sub = env.coordinator.hub.subscribe(recorder, user or env.admin)
    return recorder, sub


async def test_snapshot_is_the_first_event_and_has_the_04_shape(
    hass, hass_storage, sim, freezer
):
    """04 snapshot: payload keys, units, time zone, user, rooms, notices."""
    env = await _env(
        hass, hass_storage, sim, freezer, rooms=(("Living room", 1), ("Bedroom", 1))
    )
    recorder, sub = _subscribe(env)
    # nothing is delivered before the handler asks for the snapshot
    env.service.set_override(env.room_id("Bedroom"), 22.0)
    await env.advance(seconds=2)
    assert recorder.events == []
    sub.send_snapshot()
    assert recorder.types() == ["snapshot"]
    snapshot = recorder.of("snapshot")[0]
    assert set(snapshot) == set(Snapshot.__annotations__) | {"global"}
    assert snapshot["unit"] == "°C" and snapshot["time_zone"] == "Europe/Amsterdam"
    assert (
        snapshot["integration_version"] == MANIFEST_VERSION
        and snapshot["api_version"] == 1
    )
    assert snapshot["server_time"] == "2026-11-23T09:00:14Z"
    assert snapshot["user"] == {
        "id": env.admin.id,
        "is_admin": True,
        "can_control": True,
    }
    assert snapshot["config_revision"] == 0
    assert snapshot["pending_suggestions"] == 0 and snapshot["data_reset"] is None
    assert snapshot["notices"] == []
    assert set(snapshot["global"]) == set(GlobalState.__annotations__)
    assert snapshot["global"]["mode"] == "home" and snapshot["global"]["phones"] == []
    names = [r["name"] for r in snapshot["rooms"]]
    assert names == ["Living room", "Bedroom"]  # sort_order
    bedroom = snapshot["rooms"][1]
    assert (
        bedroom["override"]["source"] == "app" and bedroom["effective_target"] == 22.0
    )


async def test_snapshot_for_non_admin_hides_admin_data(
    hass, hass_storage, sim, freezer
):
    """04 snapshot: ``pending_suggestions`` (admins; 0 otherwise) and ``notices`` (admins)."""
    env = await _env(hass, hass_storage, sim, freezer, profile="tado_homekit")
    env.data["suggestions"]["pending"].append(
        {
            "id": "s1",
            "entity_id": "climate.x",
            "area_id": None,
            "target_room_id": None,
            "kind": "new_room",
            "detected_at": "2026-11-23T08:00:00Z",
            "issue_id": None,
        }
    )
    admin = env.service.state_get(env.admin)
    member = env.service.state_get(env.user)
    assert admin["pending_suggestions"] == 1
    assert {"id": "tado_settings", "severity": "warning"} in admin["notices"]
    assert member["pending_suggestions"] == 0 and member["notices"] == []
    assert member["user"]["is_admin"] is False


async def test_room_state_payload_shape_and_values(hass, hass_storage, sim, freezer):
    """04 RoomState: every field, per-zone detail, next change, range, entity map."""
    env = await _env(hass, hass_storage, sim, freezer, rooms=(("Living room", 2),))
    zone = env.zone("Living room", 0)
    zone.set_current_temperature(19.0)
    env.zone("Living room", 1).set_current_temperature(20.0)
    await env.advance(seconds=1)
    state = env.coordinator.builder.room_state(env.room_id())
    assert set(state) == set(RoomState.__annotations__)
    assert state["name"] == "Living room" and state["enabled"] is True
    assert state["reason"] == "schedule" and state["override"] is None
    assert state["effective_target"] == 20.0 and state["scheduled_target"] == 20.0
    assert state["next_change"] == {"at": "2026-11-23T09:15:00Z", "target": 21.0}
    assert state["current_temperature"] == 19.5  # mean of the plausible zone readings
    assert state["current_temperature_at"] is not None
    assert state["heating"] is True and state["heating_demand"] == 50.0  # 1 of 2
    assert (state["min_target"], state["max_target"]) == (5.0, 25.0)
    assert state["preheat"] is None and state["window"] is None
    assert len(state["zones"]) == 2
    first = state["zones"][0]
    assert set(first) == set(ZoneLive.__annotations__)
    assert first["entity_id"] == zone.entity_id and first["available"] is True
    assert first["hvac_mode"] == "heat" and first["target"] == 20.0
    assert first["write_state"] == "ok" and first["lease_due_at"] is None
    assert set(state["entities"]) == {
        "climate",
        "temperature",
        "target",
        "heating_demand",
        "humidity",
        "window",
        "override",
        "heating",
    }


async def test_room_state_uses_room_temperature_sensor_when_plausible(
    hass, hass_storage, sim, freezer
):
    """FR-108: the room sensor if plausible, else the zones' mean."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    hass.states.async_set("sensor.room_t", "21.4", {"unit_of_measurement": "°C"})
    hass.states.async_set("sensor.room_h", "47")
    await env.service.update_room(
        rid, {"sensors": {"temperature": "sensor.room_t", "humidity": "sensor.room_h"}}
    )
    state = env.coordinator.builder.room_state(rid)
    assert state["current_temperature"] == 21.4 and state["humidity"] == 47.0
    hass.states.async_set("sensor.room_t", "99.0")  # implausible -> zone mean
    await env.advance(seconds=1)
    assert env.coordinator.builder.room_state(rid)["current_temperature"] == 19.0
    hass.states.async_set("sensor.room_t", "70.0", {"unit_of_measurement": "°F"})
    assert (
        round(env.coordinator.builder.room_state(rid)["current_temperature"], 1) == 21.1
    )


async def test_room_state_events_follow_overrides_and_zone_changes(
    hass, hass_storage, sim, freezer
):
    """04 room_state: pushed on override changes, write results and zone readings."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    rid, zone = env.room_id(), env.zone()
    env.service.set_override(rid, 22.0, {"type": "until_resumed"})
    await env.advance(seconds=2)
    payloads = recorder.of("room_state")
    assert payloads and payloads[0]["room_id"] == rid
    assert payloads[0]["override"]["label_key"] == "manual"
    last = payloads[-1]
    assert last["effective_target"] == 22.0 and last["zones"][0]["target"] == 22.0
    zone.set_current_temperature(18.5)
    await env.advance(seconds=2)
    assert recorder.of("room_state")[-1]["current_temperature"] == 18.5


async def test_room_state_is_throttled_to_one_per_second_latest_wins(
    hass, hass_storage, sim, freezer
):
    """04: events per room are throttled to at most one per second."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    await env.advance(seconds=5)
    recorder.events.clear()
    zone = env.zone()
    for value in (18.0, 18.5, 19.0, 19.5):
        zone.set_current_temperature(value)
        await hass.async_block_till_done()
    states = recorder.of("room_state")
    assert len(states) == 1  # the first change is delivered at once, the rest merged
    assert states[0]["current_temperature"] == 18.0
    await env.advance(seconds=0.5)
    assert len(recorder.of("room_state")) == 1  # still inside the window
    await env.advance(seconds=1)
    states = recorder.of("room_state")
    assert len(states) == 2 and states[1]["current_temperature"] == 19.5
    # after a quiet second the next change is delivered immediately again
    await env.advance(seconds=2)
    zone.set_current_temperature(20.0)
    await hass.async_block_till_done()
    assert len(recorder.of("room_state")) == 3


async def test_throttle_is_per_room(hass, hass_storage, sim, freezer):
    """The 1/s limit is per room: another room's first change is not delayed."""
    env = await _env(
        hass, hass_storage, sim, freezer, rooms=(("Living room", 1), ("Bedroom", 1))
    )
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    await env.advance(seconds=5)
    recorder.events.clear()
    env.zone("Living room").set_current_temperature(18.0)
    env.zone("Bedroom").set_current_temperature(18.0)
    await hass.async_block_till_done()
    assert sorted(s["name"] for s in recorder.of("room_state")) == [
        "Bedroom",
        "Living room",
    ]


async def test_global_state_event_on_mode_change(hass, hass_storage, sim, freezer):
    """04 global_state: pushed when the global mode changes (a manual Off has no caption, FR-312)."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    env.service.set_mode("off")
    await env.advance(seconds=2)
    states = recorder.of("global_state")
    assert states and states[-1]["mode"] == "off"
    assert states[-1]["mode_source"] == "manual"
    assert states[-1]["reason_text_key"] is None
    assert states[-1]["house_presence"] == "unknown"
    assert recorder.of("room_state")[-1]["reason"] == "global_off"


async def test_config_events_carry_what_ids_and_revision(
    hass, hass_storage, sim, freezer
):
    """04 config: ``{what, ids, config_revision}`` for rooms, schedules and settings."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    rid = env.room_id()
    env.service.set_schedule(rid, week_of(("00:00", 18.0)))
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates it
    env.service.set_settings({"general": {"boost_duration_min": 45}})
    zone = await sim.async_add_zone("Cfg TRV")
    created = (
        await env.service.create_room({"name": "New", "zones": [zone.entity_id]})
    )["room"]
    await env.service.reorder_rooms([created["id"], rid])
    configs = recorder.of("config")
    assert [(c["what"], c["ids"], c["config_revision"]) for c in configs] == [
        ("schedules", [rid], 1),
        ("settings", ["general"], 2),
        ("rooms", [created["id"]], 3),
        ("rooms", [created["id"], rid], 4),
    ]
    assert env.data["meta"]["config_revision"] == 4


async def test_suggestions_event_is_admin_only(hass, hass_storage, sim, freezer):
    """04 suggestions: ``{pending_count}`` to admins only."""
    env = await _env(hass, hass_storage, sim, freezer)
    admin, admin_sub = _subscribe(env, env.admin)
    member, member_sub = _subscribe(env, env.user)
    admin_sub.send_snapshot()
    member_sub.send_snapshot()
    env.data["suggestions"]["pending"].append(
        {
            "id": "s1",
            "entity_id": "climate.x",
            "area_id": None,
            "target_room_id": None,
            "kind": "new_room",
            "detected_at": "2026-11-23T08:00:00Z",
            "issue_id": None,
        }
    )
    env.coordinator.hub.suggestions_changed()
    assert admin.of("suggestions") == [{"pending_count": 1}]
    assert member.of("suggestions") == []


async def test_notice_event_lifts_room_and_zone_out_of_data(
    hass, hass_storage, sim, freezer
):
    """04 notice: ``{code, room_id?, zone?, device_id?, at, data}``."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    env.coordinator.hub.notice(
        NoticeCode.WRITE_FAILED,
        {"room_id": "r1", "entity_id": "climate.z", "cause": "timeout"},
    )
    notice = recorder.of("notice")[0]
    assert notice == {
        "code": "write_failed",
        "room_id": "r1",
        "zone": "climate.z",
        "at": "2026-11-23T09:00:12Z",
        "data": {"cause": "timeout"},
    }


async def test_failed_writes_surface_as_write_failed_notice_and_issue(
    hass, hass_storage, sim, freezer
):
    """FR-238: a write that keeps failing raises a ``write_failed`` notice."""
    env = await _env(hass, hass_storage, sim, freezer)
    recorder, sub = _subscribe(env)
    sub.send_snapshot()
    env.zone().fail_next_calls(10)
    env.service.set_override(env.room_id(), 22.0)
    for _ in range(8):
        await env.advance(seconds=10)
    notices = recorder.of("notice")
    assert any(
        n["code"] == "write_failed" and n["room_id"] == env.room_id() for n in notices
    )


async def test_unsubscribe_stops_events_and_unload_clears_subscriptions(
    hass, hass_storage, sim, freezer
):
    """The unsubscribe callable ends the subscription; unload drops all of them."""
    env = await _env(hass, hass_storage, sim, freezer)
    first, first_sub = _subscribe(env)
    second, second_sub = _subscribe(env)
    first_sub.send_snapshot()
    second_sub.send_snapshot()
    hub = env.coordinator.hub
    assert hub.subscriber_count == 2
    first_sub.unsubscribe()
    env.service.set_mode("off")
    await env.advance(seconds=2)
    assert first.of("global_state") == []
    assert second.of("global_state")
    assert await env.unload()
    assert hub.subscriber_count == 0
