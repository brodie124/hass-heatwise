"""Safety properties end to end: what the integration must never do.

Requirements: NFR-205 (only the zones' climate entities are ever written), NFR-206 (room
or external temperature never drives a valve setpoint), NFR-105 (Tado behaviour only per
``tado_homekit`` zone), NFR-201 (no write loop), FR-806 (zones-unavailable Repairs),
FR-118 (a removed zone entity raises its Repairs issue and is never written).
"""

from __future__ import annotations

from typing import Any

from homeassistant.helpers import issue_registry as ir

from custom_components.heatwise.const import DOMAIN


def _record_service_calls(hass: Any) -> list[tuple[str, str, str]]:
    """Return a list that collects ``(domain, service, entity_id)`` of every call."""
    calls: list[tuple[str, str, str]] = []

    def _on_call(event: Any) -> None:
        data = event.data["service_data"]
        entity = data.get("entity_id")
        calls.append(
            (
                event.data["domain"],
                event.data["service"],
                entity if isinstance(entity, str) else ",".join(entity or []),
            )
        )

    hass.bus.async_listen("call_service", _on_call)
    return calls


async def test_only_zone_climates_are_written_and_room_temperature_never_drives(
    start,
) -> None:
    """NFR-205/NFR-206: a day of schedule, overrides, mode changes and room-temperature
    swings produces service calls to the zones' climate entities only, and a changing
    room temperature on its own produces none."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    calls = _record_service_calls(e.hass)
    sensor = "sensor.living_room_air"
    e.hass.states.async_set(
        sensor, "19.0", {"unit_of_measurement": "°C", "device_class": "temperature"}
    )
    await e.admin.ok(
        "heatwise/rooms/update",
        room_id=e.rid(),
        sensors={"temperature": sensor, "humidity": None, "window_contacts": []},
    )
    await e.env.advance(seconds=30)
    zone = e.env.zone()
    calls.clear()
    # Cold and hot swings on the sensor and on the zone's own reading: no write.
    for value in ("12.0", "30.0", "5.0", "22.0"):
        e.hass.states.async_set(
            sensor, value, {"unit_of_measurement": "°C", "device_class": "temperature"}
        )
        zone.set_current_temperature(float(value))
        await e.env.advance(minutes=3)  # stays clear of the 10:15 boundary
    assert calls == []
    assert (await e.room())["current_temperature"] == 22.0  # shown, never acted on

    await e.user.ok("heatwise/rooms/override/set", room_id=e.rid(), target=22.0)
    await e.user.ok("heatwise/rooms/boost/start", room_id=e.rid("Bedroom"))
    await e.user.ok("heatwise/mode/set", mode="off")
    await e.env.advance(minutes=10)
    await e.user.ok("heatwise/mode/set", mode="home")
    await e.env.advance(hours=8)
    zone_ids = {z.entity_id for zs in e.env.zones.values() for z in zs}
    assert calls  # something was written
    assert {(d, s) for d, s, _ in calls} <= {
        ("climate", "set_temperature"),
        ("climate", "set_hvac_mode"),
    }
    assert {entity for _, _, entity in calls} <= zone_ids


async def test_a_generic_zone_never_gets_tado_behaviour(start) -> None:
    """NFR-105/FR-228: no heat-first, no renewals for a ``generic`` zone: eight hours of
    schedule produce exactly the two block-change setpoints (10:15, 18:00)."""
    e = await start(profile="generic")
    zone = e.env.zone()
    await e.env.advance(minutes=20)  # 10:20: the block change is written
    await e.env.advance(hours=7, minutes=45)  # 18:05
    assert [c.data["temperature"] for c in zone.calls_of("set_temperature")] == [
        21.0,
        18.0,
    ]
    assert zone.calls_of("set_hvac_mode") == []
    assert (await e.room())["zones"][0]["lease_due_at"] is None


async def test_unavailable_zones_raise_repairs_issues_and_clear_again(start) -> None:
    """FR-806: per-room issue, then the all-rooms issue; both clear on reconnect."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    registry = ir.async_get(e.hass)
    living, bedroom = e.rid(), e.rid("Bedroom")
    per_room = f"zones_unavailable_{living}"
    e.env.zone("Living room").set_available(False)
    await e.env.advance(minutes=10)
    assert registry.async_get_issue(DOMAIN, per_room) is None  # 15 min by default
    await e.env.advance(minutes=6)
    assert registry.async_get_issue(DOMAIN, per_room) is not None
    e.env.zone("Bedroom").set_available(False)
    await e.env.advance(minutes=16)
    assert registry.async_get_issue(DOMAIN, "all_zones_unavailable") is not None
    assert registry.async_get_issue(DOMAIN, f"zones_unavailable_{bedroom}") is None
    e.env.zone("Living room").set_available(True)
    e.env.zone("Bedroom").set_available(True)
    await e.env.advance(minutes=1)
    assert registry.async_get_issue(DOMAIN, "all_zones_unavailable") is None
    assert registry.async_get_issue(DOMAIN, per_room) is None


async def test_a_removed_zone_entity_is_reported_and_never_written(start) -> None:
    """FR-118: the reference is kept, the zone is treated as unavailable (never written),
    a ``zone_missing`` issue is raised."""
    e = await start()
    zone = e.env.zone()
    entity_id = zone.entity_id
    from homeassistant.helpers import entity_registry as er

    er.async_get(e.hass).async_remove(entity_id)
    await e.env.advance(seconds=30)
    await e.env.advance(minutes=20)  # the 10:15 boundary passes
    registry = ir.async_get(e.hass)
    assert registry.async_get_issue(DOMAIN, f"zone_missing_{e.rid()}") is not None
    room = await e.room()
    assert room["zones"][0]["entity_id"] == entity_id  # reference kept
    assert room["zones"][0]["available"] is False
    assert zone.calls == []  # nothing written to a missing entity
