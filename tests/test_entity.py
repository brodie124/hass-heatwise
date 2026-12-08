"""Entity creation, identity, devices, availability and runtime room changes.

Requirements: FR-119 (devices), FR-109..FR-111 and NFR-101 (runtime room changes without a
reload), NFR-102 (UUID-derived ``unique_id``), NFR-103 (entity ids through the registry),
FR-701 (statistics sensors behind ``statistics_sensors``), FR-123 (the product never needs
entities, so nothing else depends on them), 04 Entities / Runtime room changes.
"""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.device_registry import DeviceEntryType

from custom_components.heatwise.const import DOMAIN
from tests.test_entity_support import (
    ROOM_ENTITIES,
    async_setup_entities,
    entity_id,
    room_entity,
    room_unique_ids,
)

TWO_ROOMS = (("Living room", 1), ("Bedroom", 2))


async def test_entities_per_room_with_unique_ids_devices_and_names(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-119/NFR-102: one service device per room; unique_ids are exactly the 04 ones."""
    env = await async_setup_entities(
        monkeypatch, hass, hass_storage, sim, freezer, rooms=TWO_ROOMS
    )
    registry, devices = er.async_get(hass), dr.async_get(hass)
    for name, room_id in env.rooms.items():
        assert room_unique_ids(hass, env.entry.entry_id, room_id) == {
            f"{room_id}{suffix}" for suffix in ROOM_ENTITIES
        }
        device = devices.async_get_device_by_identifier(
            (DOMAIN, room_id), env.entry.entry_id
        )
        assert device is not None and device.name == name
        assert device.entry_type is DeviceEntryType.SERVICE
        for suffix, domain in ROOM_ENTITIES.items():
            entry = registry.async_get(room_entity(hass, room_id, suffix))
            assert entry is not None
            assert entry.platform == DOMAIN and entry.domain == domain
            assert entry.device_id == device.id
            assert entry.has_entity_name is True
            # NFR-102: no domain, name, area or entity id inside the unique_id.
            assert entry.unique_id == f"{room_id}{suffix}"
        # The climate entity is the device's main entity: named like the room.
        climate = hass.states.get(room_entity(hass, room_id))
        assert climate.attributes["friendly_name"] == name
    # Names come from the entity translations (en.json), not from code.
    target = hass.states.get(room_entity(hass, env.room_id("Bedroom"), "_target"))
    assert target.attributes["friendly_name"] == "Bedroom Target temperature"
    override = hass.states.get(room_entity(hass, env.room_id("Bedroom"), "_override"))
    assert override.attributes["friendly_name"] == "Bedroom Override active"
    # NFR-103: the coordinator's entity map is the registry lookup, nothing constructed.
    mapped = env.coordinator.builder.entity_map(env.room_id("Bedroom"))
    assert mapped["climate"] == room_entity(hass, env.room_id("Bedroom"))
    assert mapped["target"] == room_entity(hass, env.room_id("Bedroom"), "_target")
    assert mapped["window"] is None  # window state is P3


async def test_hub_device_and_mode_select_unique_id(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04 Devices/Catalogue: the hub device ``(heatwise, instance_id)`` holds the select."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    instance_id = env.data["meta"]["instance_id"]
    select_id = entity_id(hass, "select", f"{instance_id}_mode")
    entry = er.async_get(hass).async_get(select_id)
    hub = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, instance_id), env.entry.entry_id
    )
    assert hub is not None and hub.name == "Heatwise"
    assert hub.entry_type is DeviceEntryType.SERVICE
    assert entry.device_id == hub.id and entry.translation_key == "mode"
    assert hass.states.get(select_id).attributes["friendly_name"] == "Heatwise Mode"
    # Only the MVP platforms exist: no switch, tracker or window sensor (P2/P3).
    domains = {
        e.domain
        for e in er.async_entries_for_config_entry(
            er.async_get(hass), env.entry.entry_id
        )
    }
    assert domains == {"climate", "sensor", "binary_sensor", "select", "switch"}


async def test_default_enabled_flags(hass, hass_storage, sim, freezer, monkeypatch):
    """04 Catalogue: humidity is disabled by default, the statistics sensors are on."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    registry = er.async_get(hass)
    rid = env.room_id()
    humidity = registry.async_get(room_entity(hass, rid, "_humidity"))
    assert humidity.disabled_by is er.RegistryEntryDisabler.INTEGRATION
    assert hass.states.get(humidity.entity_id) is None
    for suffix in ("_temperature", "_target", "_heating_demand"):
        entry = registry.async_get(room_entity(hass, rid, suffix))
        assert entry.disabled_by is None
        assert hass.states.get(entry.entity_id) is not None


async def test_room_area_follows_to_the_device(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-119: the service device takes the room's area."""
    area_id = await sim.async_create_area("Lounge")
    env = await async_setup_entities(
        monkeypatch,
        hass,
        hass_storage,
        sim,
        freezer,
        room_overrides={"area_id": area_id},
    )
    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, env.room_id()), env.entry.entry_id
    )
    assert device.area_id == area_id


async def test_statistics_sensors_follow_the_setting(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-701: statistics sensors exist only while ``statistics_sensors`` is on."""
    env = await async_setup_entities(
        monkeypatch,
        hass,
        hass_storage,
        sim,
        freezer,
        settings={"general": {"statistics_sensors": False}},
    )
    rid = env.room_id()
    registry = er.async_get(hass)
    stats = ("_temperature", "_target", "_heating_demand")
    for suffix in stats:
        assert registry.async_get_entity_id("sensor", DOMAIN, rid + suffix) is None
    # humidity is not a statistics sensor (registry entry exists, disabled by default)
    assert registry.async_get_entity_id("sensor", DOMAIN, rid + "_humidity")

    # Switch on at runtime: no reload; the sensors appear. (The harness runs with
    # ``spacing_ms = 0``, below the Store's minimum that ``settings/set`` validates.)
    env.data["settings"]["writes"]["spacing_ms"] = 100
    env.service.set_settings({"general": {"statistics_sensors": True}})
    await hass.async_block_till_done()
    assert env.entry.state is ConfigEntryState.LOADED
    ids = {s: entity_id(hass, "sensor", rid + s) for s in stats}
    assert all(hass.states.get(e) is not None for e in ids.values())

    # Switch off again: removed; on again: the same entity ids come back (restore).
    env.service.set_settings({"general": {"statistics_sensors": False}})
    await hass.async_block_till_done()
    assert all(hass.states.get(e) is None for e in ids.values())
    env.service.set_settings({"general": {"statistics_sensors": True}})
    await hass.async_block_till_done()
    assert {s: entity_id(hass, "sensor", rid + s) for s in stats} == ids
    assert all(hass.states.get(e) is not None for e in ids.values())


async def test_runtime_room_add_remove_restore_keeps_unique_ids(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-109..FR-111, NFR-101/NFR-102: rooms come and go without a reload; restoring a
    room brings back the same unique_ids and the same entity ids."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    registry, devices = er.async_get(hass), dr.async_get(hass)
    runtime = env.runtime
    assert {"climate", "sensor", "binary_sensor", "select"} <= set(runtime.add_entities)

    # create at runtime
    zones = await sim.async_add_zones(1, prefix="Study TRV")
    created = await env.service.create_room(
        {"name": "Study", "zones": [zones[0].entity_id]}, env.ctx()
    )
    rid = created["room"]["id"]
    await hass.async_block_till_done()
    assert env.entry.state is ConfigEntryState.LOADED
    assert env.entry.runtime_data is runtime  # no reload happened
    expected = {f"{rid}{s}" for s in ROOM_ENTITIES}
    assert room_unique_ids(hass, env.entry.entry_id, rid) == expected
    before = {s: room_entity(hass, rid, s) for s in ROOM_ENTITIES}
    assert hass.states.get(before[""]) is not None
    assert (
        devices.async_get_device_by_identifier((DOMAIN, rid), env.entry.entry_id)
        is not None
    )

    # soft delete: entities and device gone, state removed, other rooms untouched
    await env.service.delete_room(rid, env.ctx())
    await hass.async_block_till_done()
    assert room_unique_ids(hass, env.entry.entry_id, rid) == set()
    assert (
        devices.async_get_device_by_identifier((DOMAIN, rid), env.entry.entry_id)
        is None
    )
    assert all(hass.states.get(e) is None for e in before.values())
    assert hass.states.get(room_entity(hass, env.room_id())) is not None
    assert env.entry.runtime_data is runtime

    # restore: same unique_ids, same entity ids (registry deleted_entities), live states
    await env.service.restore_room(rid, None, env.ctx())
    await hass.async_block_till_done()
    assert room_unique_ids(hass, env.entry.entry_id, rid) == expected
    assert {s: room_entity(hass, rid, s) for s in ROOM_ENTITIES} == before
    assert hass.states.get(before[""]) is not None
    assert (
        devices.async_get_device_by_identifier((DOMAIN, rid), env.entry.entry_id)
        is not None
    )
    assert env.entry.runtime_data is runtime
    assert registry.async_get(before[""]).unique_id == rid


async def test_disable_enable_room_does_not_duplicate_entities(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """FR-109: enabling a room sends ``room_added`` again; entities must not be doubled.
    A disabled room keeps its entities, unavailable (04 rooms map, ``enabled``)."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    rid = env.room_id()
    before = room_unique_ids(hass, env.entry.entry_id, rid)
    climate = room_entity(hass, rid)
    await env.service.update_room(rid, {"enabled": False}, None, env.ctx())
    await hass.async_block_till_done()
    assert hass.states.get(climate).state == "unavailable"
    assert hass.states.get(room_entity(hass, rid, "_override")).state == "unavailable"
    await env.service.update_room(rid, {"enabled": True}, None, env.ctx())
    await hass.async_block_till_done()
    assert room_unique_ids(hass, env.entry.entry_id, rid) == before
    assert hass.states.get(climate).state != "unavailable"


async def test_entities_unavailable_when_all_zones_unavailable(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """04: effective_target is null when no zone is available, so the zone-derived
    entities go unavailable and come back with the zone."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    rid, zone = env.room_id(), env.zone()
    zone.set_available(False)
    await hass.async_block_till_done()
    for suffix in ("", "_target", "_heating_demand", "_heating"):
        assert hass.states.get(room_entity(hass, rid, suffix)).state == "unavailable"
    # reading-only entities do not depend on zones; override flag stays readable
    assert hass.states.get(room_entity(hass, rid, "_override")).state == "off"
    zone.set_available(True)
    await hass.async_block_till_done()
    assert hass.states.get(room_entity(hass, rid)).state != "unavailable"
    assert hass.states.get(room_entity(hass, rid, "_target")).state == "20.0"


async def test_unload_and_setup_again_keeps_registry_ids(
    hass, hass_storage, sim, freezer, monkeypatch
):
    """NFR-102: a restart keeps the same unique_ids and entity ids."""
    env = await async_setup_entities(monkeypatch, hass, hass_storage, sim, freezer)
    rid = env.room_id()
    before = {s: room_entity(hass, rid, s) for s in ROOM_ENTITIES}
    await env.restart()
    assert {s: room_entity(hass, rid, s) for s in ROOM_ENTITIES} == before
    assert hass.states.get(before[""]) is not None
