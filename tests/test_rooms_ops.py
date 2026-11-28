"""Room operations of the service layer (04 Runtime room changes, Operations).

Requirements: FR-101 (room commands), FR-103 (UUID identity, name rules), FR-104 (zone
limits, ``zone_in_use``), FR-107 (profile detection), FR-109/NFR-101 (runtime changes,
dispatcher signals), FR-110 (soft delete writes nothing), FR-111 (restore), FR-112
(purge, retention), FR-125 (split via update + create), FR-206 (revision), FR-234
(``room_created`` reconciliation), NFR-102 (unique ids from UUIDs).
"""

from __future__ import annotations

import re
from typing import Any

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest

from custom_components.heatwise.const import (
    DOMAIN,
    SIGNAL_ROOM_ADDED,
    SIGNAL_ROOM_REMOVED,
    signal_room_updated,
)
from custom_components.heatwise.engine.errors import (
    EntityNotEligibleError,
    InvalidFormatError,
    InvalidScheduleError,
    NameConflictError,
    RevisionConflictError,
    RoomNotFoundServiceError,
    ZoneInUseError,
)
from tests.harness import SimHeating
from tests.harness.coordinator import async_setup_running, week_of

UUID4 = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)


async def _env(hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, **kw: Any):
    return await async_setup_running(hass, hass_storage, sim, freezer, rooms=(), **kw)


def _signals(hass: Any, *names: str) -> list[tuple[str, tuple[Any, ...]]]:
    seen: list[tuple[str, tuple[Any, ...]]] = []
    for name in names:
        # @callback: the dispatcher runs it synchronously. A plain function is
        # scheduled on the loop, so whether it ran before the assertion
        # depended on timing (failed once in the 1.0.0-beta.3 release run).
        async_dispatcher_connect(
            hass, name, callback(lambda *args, _n=name: seen.append((_n, args)))
        )
    return seen


async def test_create_room_seeds_schedule_and_reconciles(
    hass, hass_storage, sim, freezer
):
    """FR-101/FR-103: UUID v4 ids, default schedule, 1 revision, ``room_created``."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zones(2, prefix="New TRV", initial_target=20.0)
    seen = _signals(hass, SIGNAL_ROOM_ADDED)
    result = await env.service.create_room(
        {"name": "  Kitchen ", "zones": [z.entity_id for z in zone]}, env.ctx()
    )
    room = result["room"]
    assert UUID4.match(room["id"]) and UUID4.match(room["schedule_id"])
    assert room["name"] == "Kitchen"  # trimmed
    assert room["revision"] == 1 and room["enabled"] is True
    assert room["zone_write_mode"] == "all" and room["fallback_schedule_id"] is None
    assert room["override_policy"] is None  # FR-218: inherits the household default
    assert result["unit"] == "°C"
    schedule = env.service.get_schedule(room["id"])["schedule"]
    # 04 default schedule: 00:00 17.0 | 06:30 20.0 | 22:30 17.0 on every day, expanded
    assert schedule["days"]["sun"] == [
        {"start": "00:00", "target": 17.0},
        {"start": "06:30", "target": 20.0},
        {"start": "22:30", "target": 17.0},
    ]
    assert schedule["updated_by_user_id"] == env.admin.id
    assert env.data["meta"]["config_revision"] == 1
    assert seen == [(SIGNAL_ROOM_ADDED, (room["id"],))]
    # FR-234: zones are compared (not written) once available and settled.
    assert not env.reconciler.is_reconciled(room["id"])  # zones not settled yet
    await env.settle()
    assert env.reconciler.is_reconciled(room["id"])
    assert zone[0].calls == []


async def test_create_room_with_custom_schedule_and_settings(
    hass, hass_storage, sim, freezer
):
    """FR-201: a client schedule (with ``copy:`` shorthand) replaces the default."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("Bath TRV")
    days = {
        "mon": [
            {"start": "00:00", "target": 18.0},
            {"start": "07:00", "target": "off"},
        ],
        **dict.fromkeys(("tue", "wed", "thu", "fri", "sat", "sun"), "copy:mon"),
    }
    result = await env.service.create_room(
        {
            "name": "Bathroom",
            "zones": [zone.entity_id],
            "schedule": days,
            "override_policy": {"type": "fixed_duration", "duration_min": 90},
            "away_temp": 15.5,
            "presence_enabled": False,
            "preheat_enabled": True,
        }
    )
    room = result["room"]
    assert room["override_policy"] == {"type": "fixed_duration", "duration_min": 90}
    assert room["away_temp"] == 15.5 and room["presence_enabled"] is False
    assert room["preheat_enabled"] is True
    stored = env.service.get_schedule(room["id"])["schedule"]["days"]
    assert stored["sat"] == days["mon"]


async def test_create_room_errors(hass, hass_storage, sim, freezer):
    """04 errors: ``zone_in_use``, ``entity_not_eligible``, ``name_conflict``,
    ``invalid_schedule``, ``invalid_format`` (FR-103, FR-104, FR-202)."""
    env = await _env(hass, hass_storage, sim, freezer)
    a, b, c = await sim.async_add_zones(3, prefix="E TRV")
    await env.service.create_room({"name": "One", "zones": [a.entity_id]})
    with pytest.raises(ZoneInUseError):
        await env.service.create_room({"name": "Two", "zones": [a.entity_id]})
    with pytest.raises(NameConflictError):
        await env.service.create_room({"name": " one ", "zones": [b.entity_id]})
    with pytest.raises(EntityNotEligibleError):
        await env.service.create_room({"name": "Three", "zones": ["climate.nope"]})
    with pytest.raises(EntityNotEligibleError):  # wrong domain
        await env.service.create_room({"name": "Three", "zones": ["sensor.x"]})
    with pytest.raises(InvalidFormatError):
        await env.service.create_room({"name": "Three", "zones": []})  # 1-8 zones
    with pytest.raises(InvalidFormatError):
        await env.service.create_room({"name": "", "zones": [c.entity_id]})
    with pytest.raises(InvalidFormatError):
        await env.service.create_room({"name": "X", "zones": [c.entity_id], "bogus": 1})
    with pytest.raises(InvalidFormatError):
        await env.service.create_room(
            {"name": "X", "zones": [c.entity_id], "area_id": "no_such_area"}
        )
    with pytest.raises(InvalidScheduleError) as err:
        await env.service.create_room(
            {
                "name": "X",
                "zones": [c.entity_id],
                "schedule": week_of(("00:00", 17.0), ("06:30", 40.0)),
            }
        )
    assert {v["rule"] for v in err.value.violations} == {"SCH-5"}
    assert err.value.code == "invalid_schedule"
    # nothing was created by the failed calls
    assert len(env.service.list_rooms()["rooms"]) == 1


async def test_entity_owned_by_heatwise_is_not_eligible(
    hass, hass_storage, sim, freezer
):
    """04: an entity owned by heatwise cannot be a zone (never adopt own climates)."""
    env = await _env(hass, hass_storage, sim, freezer)
    own = er.async_get(hass).async_get_or_create(
        "climate", DOMAIN, "own-climate", config_entry=env.entry
    )
    with pytest.raises(EntityNotEligibleError):
        await env.service.create_room({"name": "Own", "zones": [own.entity_id]})


async def test_profile_detection(hass, hass_storage, sim, freezer):
    """FR-107: ``tado_homekit`` only for homekit_controller + a Tado manufacturer."""
    env = await _env(hass, hass_storage, sim, freezer)
    generic = await sim.async_add_zone("Generic TRV")
    registry = er.async_get(hass)
    tado = registry.async_get_or_create(
        "climate",
        "homekit_controller",
        "tado-1",
        suggested_object_id="tado_trv",
        config_entry=env.entry,
    )
    devices = dr.async_get(hass)
    device = devices.async_get_or_create(
        config_entry_id=env.entry.entry_id,
        identifiers={("homekit_controller", "tado-1")},
        manufacturer="tado°",
    )
    registry.async_update_entity(tado.entity_id, device_id=device.id)
    rooms = env.coordinator.rooms
    assert rooms.detect_profile(tado.entity_id).value == "tado_homekit"
    assert rooms.detect_profile(generic.entity_id).value == "generic"
    result = await env.service.create_room(
        {"name": "Mixed", "zones": [generic.entity_id]}
    )
    assert result["room"]["zones"] == [
        {"entity_id": generic.entity_id, "profile": "generic"}
    ]
    # an explicit profile in the zone object wins over detection
    other = await sim.async_add_zone("Explicit TRV")
    explicit = await env.service.create_room(
        {
            "name": "Explicit",
            "zones": [{"entity_id": other.entity_id, "profile": "tado_homekit"}],
        }
    )
    assert explicit["room"]["zones"][0]["profile"] == "tado_homekit"


async def test_update_room_fields_revision_and_signal(hass, hass_storage, sim, freezer):
    """FR-101/FR-206: partial update bumps the revision; stale ``expected_revision``
    fails with ``revision_conflict`` and the current room."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("U TRV")
    room = (
        await env.service.create_room({"name": "Study", "zones": [zone.entity_id]})
    )["room"]
    area = ar.async_get(hass).async_create("Upstairs office")
    seen = _signals(hass, signal_room_updated(room["id"]))
    updated = (
        await env.service.update_room(
            room["id"],
            {
                "name": "Office",
                "area_id": area.id,
                "away_temp": 16.0,
                "preheat_level": "eco",
            },
            expected_revision=1,
        )
    )["room"]
    assert updated["revision"] == 2
    assert updated["name"] == "Office" and updated["area_id"] == area.id
    assert updated["away_temp"] == 16.0 and updated["preheat_level"] == "eco"
    assert seen == [(signal_room_updated(room["id"]), ())]
    with pytest.raises(RevisionConflictError) as err:
        await env.service.update_room(
            room["id"], {"name": "Stale"}, expected_revision=1
        )
    assert err.value.code == "revision_conflict"
    assert err.value.data["current"]["revision"] == 2
    assert err.value.data["current"]["name"] == "Office"
    # a no-op update changes nothing and does not bump the revision
    same = (await env.service.update_room(room["id"], {"name": "Office"}))["room"]
    assert same["revision"] == 2
    with pytest.raises(InvalidFormatError):
        await env.service.update_room(room["id"], {"schedule_id": "x"})
    with pytest.raises(InvalidFormatError):
        await env.service.update_room(room["id"], {"id": "x"})
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.update_room("nope", {"name": "x"})


async def test_update_room_follows_registry_device(hass, hass_storage, sim, freezer):
    """04 Update room: rename and area change are applied to the room device."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("D TRV")
    room = (await env.service.create_room({"name": "Hall", "zones": [zone.entity_id]}))[
        "room"
    ]
    devices = dr.async_get(hass)
    device = devices.async_get_or_create(
        config_entry_id=env.entry.entry_id,
        identifiers={(DOMAIN, room["id"])},
        name="Hall",
    )
    area = ar.async_get(hass).async_create("Ground floor")
    await env.service.update_room(room["id"], {"name": "Corridor", "area_id": area.id})
    device = devices.async_get(device.id)
    assert device.name == "Corridor" and device.area_id == area.id


async def test_update_zones_zone_in_use_and_added_zone_reconciles(
    hass, hass_storage, sim, freezer
):
    """FR-104/04 Update room: a taken zone is refused; an added zone is reconciled
    (``room_created``), a removed one is left as it is (no write)."""
    env = await _env(hass, hass_storage, sim, freezer)
    a, b = await sim.async_add_zones(2, prefix="Z TRV", initial_target=20.0)
    one = (await env.service.create_room({"name": "One", "zones": [a.entity_id]}))[
        "room"
    ]
    two = (await env.service.create_room({"name": "Two", "zones": [b.entity_id]}))[
        "room"
    ]
    await env.settle()
    with pytest.raises(ZoneInUseError):
        await env.service.update_room(one["id"], {"zones": [a.entity_id, b.entity_id]})
    sim.clear_calls()
    c = await sim.async_add_zone("Fresh TRV", initial_target=20.0)  # not settled yet
    updated = (
        await env.service.update_room(one["id"], {"zones": [a.entity_id, c.entity_id]})
    )["room"]
    assert [z["entity_id"] for z in updated["zones"]] == [a.entity_id, c.entity_id]
    assert env.writer.zone_state(c.entity_id).reconcile_pending  # added zone: compare
    await env.settle()
    assert not env.writer.zone_state(c.entity_id).reconcile_pending
    # removed zone: left alone, no write, and no longer tracked
    await env.service.update_room(one["id"], {"zones": [c.entity_id]})
    assert env.writer.zone_state(a.entity_id) is None
    assert a.calls == [] and c.calls == []
    # the freed zone can now be used elsewhere (split: update then create)
    await env.service.update_room(two["id"], {"zones": [b.entity_id, a.entity_id]})


async def test_split_room_via_update_then_create(hass, hass_storage, sim, freezer):
    """FR-125/04: split = update the source, then create the new room with a schedule copy."""
    env = await _env(hass, hass_storage, sim, freezer)
    a, b = await sim.async_add_zones(2, prefix="S TRV", initial_target=20.0)
    source = (
        await env.service.create_room(
            {
                "name": "Big room",
                "zones": [a.entity_id, b.entity_id],
                "away_temp": 15.0,
            }
        )
    )["room"]
    schedule = env.service.get_schedule(source["id"])["schedule"]
    await env.settle()
    await env.service.update_room(
        source["id"], {"zones": [a.entity_id]}, expected_revision=source["revision"]
    )
    created = (
        await env.service.create_room(
            {
                "name": "Small room",
                "zones": [b.entity_id],
                "schedule": schedule["days"],
                "away_temp": 15.0,
            }
        )
    )["room"]
    assert (
        env.service.get_schedule(created["id"])["schedule"]["days"] == schedule["days"]
    )
    assert created["schedule_id"] != source["schedule_id"]
    # the moved zone is compared again for its new room (room_created)
    assert env.writer.zone_state(b.entity_id).room_id == created["id"]
    await env.settle()
    assert b.calls == [] and a.calls == []


async def test_delete_room_is_soft_removes_registry_and_writes_nothing(
    hass, hass_storage, sim, freezer
):
    """FR-110: archive, override and zone_state dropped, entities+device removed,
    ``SIGNAL_ROOM_REMOVED``, saved immediately, zones not written."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("Del TRV", initial_target=20.0)
    room = (
        await env.service.create_room({"name": "Attic", "zones": [zone.entity_id]})
    )["room"]
    await env.settle()
    rid = room["id"]
    env.service.set_override(rid, 22.0, {"type": "until_resumed"}, context=env.ctx())
    await env.advance(seconds=1)
    assert zone.target == 22.0
    # entities and a device of the room (created by the platforms in wave 4)
    registry, devices = er.async_get(hass), dr.async_get(hass)
    entities = [
        registry.async_get_or_create(
            domain,
            DOMAIN,
            uid,
            config_entry=env.entry,
            suggested_object_id=f"attic_{n}",
        )
        for domain, uid, n in (
            ("climate", rid, "c"),
            ("sensor", f"{rid}_temperature", "t"),
            ("binary_sensor", f"{rid}_override", "o"),
        )
    ]
    other = registry.async_get_or_create(
        "sensor", DOMAIN, "other-room_temperature", config_entry=env.entry
    )
    device = devices.async_get_or_create(
        config_entry_id=env.entry.entry_id, identifiers={(DOMAIN, rid)}, name="Attic"
    )
    seen = _signals(hass, SIGNAL_ROOM_REMOVED)
    sim.clear_calls()
    result = await env.service.delete_room(rid, env.ctx())
    assert result["room"]["deleted_at"] is not None
    assert result["room"]["id"] == rid
    assert seen == [(SIGNAL_ROOM_REMOVED, (rid,))]
    # Store: archived, override and zone_state dropped, saved immediately
    stored = hass_storage["heatwise"]["data"]
    assert stored["rooms"][rid]["deleted_at"] is not None
    assert rid not in stored["overrides"]
    assert zone.entity_id not in stored["zone_state"]
    assert stored["schedules"][room["schedule_id"]]["deleted_at"] is not None
    # registry: room entities and device are gone, other entities stay
    assert all(registry.async_get(e.entity_id) is None for e in entities)
    assert devices.async_get(device.id) is None
    assert registry.async_get(other.entity_id) is not None
    # engine: nothing written, room no longer active
    await env.advance(hours=2)
    assert zone.calls == []
    assert env.service.list_rooms()["rooms"] == []
    assert len(env.service.list_rooms(include_archived=True)["rooms"]) == 1
    with pytest.raises(RoomNotFoundServiceError):
        env.service.get_room(rid)
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.delete_room(rid)


async def test_restore_room_recreates_with_same_ids_and_drops_taken_zones(
    hass, hass_storage, sim, freezer
):
    """FR-111: same unique ids (registry restore), taken zones dropped and reported,
    ``name_conflict`` while the name is in use, ``SIGNAL_ROOM_ADDED``."""
    env = await _env(hass, hass_storage, sim, freezer)
    a, b = await sim.async_add_zones(2, prefix="R TRV", initial_target=20.0)
    room = (
        await env.service.create_room(
            {"name": "Den", "zones": [a.entity_id, b.entity_id]}
        )
    )["room"]
    rid = room["id"]
    registry = er.async_get(hass)
    entity = registry.async_get_or_create(
        "climate", DOMAIN, rid, config_entry=env.entry, suggested_object_id="den"
    )
    await env.service.delete_room(rid)
    # another room takes zone a; a new room takes the name
    other = (await env.service.create_room({"name": "Other", "zones": [a.entity_id]}))[
        "room"
    ]
    holder = (
        await env.service.create_room({"name": "Den", "zones": [await _zone(sim)]})
    )["room"]
    with pytest.raises(NameConflictError):
        await env.service.restore_room(rid)
    await env.service.delete_room(holder["id"])
    seen = _signals(hass, SIGNAL_ROOM_ADDED)
    result = await env.service.restore_room(rid)
    assert result["room"]["id"] == rid and result["room"]["deleted_at"] is None
    assert result["dropped_zones"] == [a.entity_id]
    assert [z["entity_id"] for z in result["room"]["zones"]] == [b.entity_id]
    assert seen == [(SIGNAL_ROOM_ADDED, (rid,))]
    # same unique id: the registry hands the previous entity id back
    again = registry.async_get_or_create(
        "climate", DOMAIN, rid, config_entry=env.entry, suggested_object_id="renamed"
    )
    assert again.entity_id == entity.entity_id
    assert other["id"] != rid
    # restore of an active room / unknown room
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.restore_room(rid)
    # zone replacement for a room whose zones are all taken
    await env.service.delete_room(rid)
    replacement = await _zone(sim)
    restored = await env.service.restore_room(rid, zones=[replacement])
    assert [z["entity_id"] for z in restored["room"]["zones"]] == [replacement]


async def _zone(sim: SimHeating) -> str:
    return (await sim.async_add_zone()).entity_id


async def test_restore_without_remaining_zones_is_disabled(
    hass, hass_storage, sim, freezer
):
    """04/10: a restored room left without zones comes back disabled, not invalid."""
    env = await _env(hass, hass_storage, sim, freezer)
    a = await sim.async_add_zone("Only TRV")
    rid = (await env.service.create_room({"name": "Solo", "zones": [a.entity_id]}))[
        "room"
    ]["id"]
    await env.service.delete_room(rid)
    await env.service.create_room({"name": "Thief", "zones": [a.entity_id]})
    result = await env.service.restore_room(rid)
    assert result["dropped_zones"] == [a.entity_id]
    assert result["room"]["zones"] == [] and result["room"]["enabled"] is False


async def test_purge_room_permanent_and_archived_only(hass, hass_storage, sim, freezer):
    """FR-112: purge deletes room and schedules; active rooms cannot be purged."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("P TRV")
    room = (await env.service.create_room({"name": "Gone", "zones": [zone.entity_id]}))[
        "room"
    ]
    rid = room["id"]
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.purge_room(rid)  # still active
    await env.service.delete_room(rid)
    assert await env.service.purge_room(rid) == {}
    stored = hass_storage["heatwise"]["data"]
    assert rid not in stored["rooms"] and room["schedule_id"] not in stored["schedules"]
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.purge_room(rid)
    with pytest.raises(RoomNotFoundServiceError):
        await env.service.restore_room(rid)


async def test_retention_purges_expired_archives(hass, hass_storage, sim, freezer):
    """FR-112: archived rooms are purged after ``general.archive_retention_days``."""
    env = await _env(hass, hass_storage, sim, freezer)
    z1, z2 = await sim.async_add_zones(2, prefix="T TRV")
    old = (await env.service.create_room({"name": "Old", "zones": [z1.entity_id]}))[
        "room"
    ]
    await env.service.delete_room(old["id"])
    await env.advance(days=20)
    new = (await env.service.create_room({"name": "New", "zones": [z2.entity_id]}))[
        "room"
    ]
    await env.service.delete_room(new["id"])
    await env.advance(days=11)  # old: 31 days archived, new: 11 days
    await env.coordinator.rooms.async_purge_expired()  # (the daily job may have run)
    assert old["id"] not in env.data["rooms"] and new["id"] in env.data["rooms"]
    # the daily job runs on its own as well
    await env.advance(days=20)
    await env.advance(hours=24)
    assert new["id"] not in env.data["rooms"]


async def test_reorder_rooms(hass, hass_storage, sim, freezer):
    """FR-101: reorder needs every active room exactly once, else ``invalid_format``."""
    env = await _env(hass, hass_storage, sim, freezer)
    ids = []
    for name in ("A", "B", "C"):
        zone = await sim.async_add_zone(f"{name} TRV")
        ids.append(
            (await env.service.create_room({"name": name, "zones": [zone.entity_id]}))[
                "room"
            ]["id"]
        )
    assert [r["name"] for r in env.service.list_rooms()["rooms"]] == ["A", "B", "C"]
    seen = _signals(hass, *(signal_room_updated(i) for i in ids))
    result = await env.service.reorder_rooms([ids[2], ids[0], ids[1]])
    assert [r["name"] for r in result["rooms"]] == ["C", "A", "B"]
    assert [r["sort_order"] for r in result["rooms"]] == [0, 1, 2]
    assert len(seen) == 3  # every room whose order changed is signalled once
    for bad in ([ids[0]], [ids[0], ids[0], ids[1]], [*ids, "x"], "abc"):
        with pytest.raises(InvalidFormatError):
            await env.service.reorder_rooms(bad)
    # an archived room is not part of the order
    await env.service.delete_room(ids[1])
    result = await env.service.reorder_rooms([ids[0], ids[2]])
    assert [r["name"] for r in result["rooms"]] == ["A", "C"]


async def test_disable_and_enable_room(hass, hass_storage, sim, freezer):
    """FR-101/FR-110: a disabled room writes nothing and drops its override."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("Dis TRV", initial_target=17.0)
    rid = (await env.service.create_room({"name": "Spare", "zones": [zone.entity_id]}))[
        "room"
    ]["id"]
    await env.settle()
    env.service.set_override(rid, 22.0, {"type": "until_resumed"})
    await env.advance(seconds=1)
    sim.clear_calls()
    await env.service.update_room(rid, {"enabled": False})
    await env.advance(hours=3)
    assert zone.calls == []
    assert env.overrides.get_active(rid) is None
    state = env.coordinator.builder.room_state(rid)
    assert state["enabled"] is False and state["reason"] == "disabled"
    await env.service.update_room(rid, {"enabled": True})
    assert env.reconciler.is_reconciled(rid)  # re-compared on enable (room_created)
    assert zone.calls == []


async def test_rooms_get_returns_room_schedule_and_entity_map(
    hass, hass_storage, sim, freezer
):
    """04 ``rooms/get``: ``{room, schedule, entities}``; entities resolved via the registry."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("G TRV")
    rid = (await env.service.create_room({"name": "Gym", "zones": [zone.entity_id]}))[
        "room"
    ]["id"]
    await hass.async_block_till_done()
    registry = er.async_get(hass)
    result = env.service.get_room(rid)
    assert result["room"]["id"] == rid and result["schedule"]["room_id"] == rid
    entities = result["entities"]
    # The entity platforms are forwarded, so a new room's own entities exist and are
    # resolved through the registry by unique_id (04 Entities), never from names.
    for key, domain, suffix in (
        ("climate", "climate", ""),
        ("temperature", "sensor", "_temperature"),
        ("target", "sensor", "_target"),
        ("heating_demand", "sensor", "_heating_demand"),
        ("humidity", "sensor", "_humidity"),
        ("override", "binary_sensor", "_override"),
        ("heating", "binary_sensor", "_heating"),
    ):
        expected = registry.async_get_entity_id(domain, DOMAIN, f"{rid}{suffix}")
        assert expected is not None, key
        assert entities[key] == expected
    assert entities["climate"] == "climate.gym"
    # The window-open binary sensor is a P3 entity (04 catalogue): no entry, ``None``.
    assert entities["window"] is None
    assert set(result["entities"]) == {
        "climate",
        "temperature",
        "target",
        "heating_demand",
        "humidity",
        "window",
        "override",
        "heating",
    }


async def test_room_policy_null_roundtrips_and_explicit_still_works(
    hass, hass_storage, sim, freezer
):
    """FR-218: null = use household default; update to/from a concrete policy."""
    env = await _env(hass, hass_storage, sim, freezer)
    zone = await sim.async_add_zone("P TRV")
    room = (
        await env.service.create_room(
            {"name": "Policy", "zones": [zone.entity_id], "override_policy": None}
        )
    )["room"]
    assert room["override_policy"] is None
    fixed = {"type": "fixed_duration", "duration_min": 30}
    room = (await env.service.update_room(room["id"], {"override_policy": fixed}))[
        "room"
    ]
    assert room["override_policy"] == fixed
    room = (await env.service.update_room(room["id"], {"override_policy": None}))[
        "room"
    ]
    assert room["override_policy"] is None
