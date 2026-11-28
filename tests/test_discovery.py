"""Tests for ``discovery.py`` against the simulated heating harness.

Spec: docs/04 § Config flow (Candidate discovery, ``import_areas`` labels), § WebSocket
commands (``heatwise/entities/candidates``). Requirements: FR-007, FR-008 (areas and
pre-filled sensors by effective area), NFR-104 (standard ``climate``
only), FR-113 and FR-124 (entities without an area are candidates too).
"""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.heatwise import discovery
from tests.harness import SimHeating, add_room, seed_data


@pytest.fixture
def helper_entry(hass: HomeAssistant) -> MockConfigEntry:
    """A config entry owning the helper devices and entities of these tests."""
    entry = MockConfigEntry(domain="heatwise_testsim", title="helpers")
    entry.add_to_hass(hass)
    return entry


def make_device(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    name: str,
    *,
    area_id: str | None = None,
    manufacturer: str | None = None,
) -> dr.DeviceEntry:
    """Create a device (optionally in an area)."""
    registry = dr.async_get(hass)
    device = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("heatwise_testsim", name)},
        name=name,
        manufacturer=manufacturer,
    )
    if area_id is not None:
        device = registry.async_update_device(device.id, area_id=area_id)
    return device


def make_entity(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    domain: str,
    key: str,
    *,
    platform: str = "heatwise_testsim",
    device: dr.DeviceEntry | None = None,
    device_class: str | None = None,
    area_id: str | None = None,
    disabled: bool = False,
    name: str | None = None,
) -> str:
    """Create a registry entry and return its entity id."""
    registry = er.async_get(hass)
    reg = registry.async_get_or_create(
        domain,
        platform,
        key,
        suggested_object_id=key,
        config_entry=entry,
        device_id=device.id if device else None,
        original_device_class=device_class,
        original_name=name or key,
        disabled_by=er.RegistryEntryDisabler.USER if disabled else None,
    )
    if area_id is not None:
        registry.async_update_entity(reg.entity_id, area_id=area_id)
    return reg.entity_id


async def test_groups_by_area_with_device_names(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """Areas group their thermostats by effective area (device area), with labels."""
    living = await sim.async_create_area("Living room")
    bed = await sim.async_create_area("Bedroom")
    a = await sim.async_add_zone("Living TRV left", area_id=living)
    b = await sim.async_add_zone("Living TRV right", area_id=living)
    c = await sim.async_add_zone("Bed TRV", area_id=bed)

    found = discovery.async_discover(hass, {})

    assert [a_.name for a_ in found.areas] == ["Bedroom", "Living room"]
    living_c = found.areas[1]
    assert living_c.area_id == living
    assert living_c.device_names == ["Living TRV left", "Living TRV right"]
    assert {x.entity_id for x in living_c.climates} == {a.entity_id, b.entity_id}
    assert found.areas[0].climates[0].entity_id == c.entity_id
    assert found.no_area == []
    dash = chr(0x2013)
    assert living_c.label == f"Living room {dash} Living TRV left, Living TRV right"


async def test_effective_area_inherited_from_device(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """04 rule 2: the entity inherits its device's area; an own area wins."""
    living = await sim.async_create_area("Living room")
    bed = await sim.async_create_area("Bedroom")
    inherited = await sim.async_add_zone("Inherit TRV", area_id=living)
    own = await sim.async_add_zone("Own TRV", area_id=living)
    er.async_get(hass).async_update_entity(own.entity_id, name="Own TRV", area_id=bed)

    registry = er.async_get(hass)
    entry = registry.async_get(inherited.entity_id)
    assert entry is not None and entry.area_id is None  # no explicit area on the entity
    cand = discovery.candidate_for_entry(hass, entry, {})
    assert (
        cand is not None and cand.area_id == living and cand.area_name == "Living room"
    )

    own_cand = discovery.candidate_for_entry(
        hass, registry.async_get(own.entity_id), {}
    )
    assert own_cand is not None and own_cand.area_id == bed


async def test_child_device_inherits_parent_area(
    hass: HomeAssistant, sim: SimHeating, helper_entry: MockConfigEntry
) -> None:
    """04 rule 2: child devices inherit the parent device's area."""
    living = await sim.async_create_area("Living room")
    parent = make_device(hass, helper_entry, "Bridge", area_id=living)
    child = dr.async_get(hass).async_get_or_create_child(
        config_entry_id=helper_entry.entry_id,
        identifiers={("heatwise_testsim", "Child TRV")},
        name="Child TRV",
        parent_device_id=parent.id,
    )
    entity_id = make_entity(hass, helper_entry, "climate", "child_trv", device=child)
    assert parent.area_id == living and child.area_id is None

    found = discovery.async_discover(hass, {})
    assert [a.area_id for a in found.areas] == [living]
    assert found.areas[0].climates[0].entity_id == entity_id
    assert found.areas[0].climates[0].device_name == "Child TRV"


async def test_no_area_devices_are_listed_separately(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """FR-124: climates without an effective area are not in any area candidate."""
    living = await sim.async_create_area("Living room")
    await sim.async_add_zone("Living TRV", area_id=living)
    study = await sim.async_add_zone("Study TRV")  # device, no area
    loose = await sim.async_add_zone("Loose", with_device=False)  # no device either

    found = discovery.async_discover(hass, {})

    assert [a.name for a in found.areas] == ["Living room"]
    assert {c.entity_id for c in found.no_area} == {study.entity_id, loose.entity_id}
    by_id = {c.entity_id: c for c in found.no_area}
    assert by_id[study.entity_id].device_name == "Study TRV"  # device name
    assert by_id[loose.entity_id].device_name == "Loose"  # entity name, no device
    assert by_id[study.entity_id].area_id is None
    assert by_id[study.entity_id].area_name is None


async def test_used_zones_are_excluded(hass: HomeAssistant, sim: SimHeating) -> None:
    """04 rule 1: zones of active rooms are excluded; archived rooms free them."""
    living = await sim.async_create_area("Living room")
    taken = await sim.async_add_zone("Taken", area_id=living)
    free = await sim.async_add_zone("Free", area_id=living)
    freed = await sim.async_add_zone("Freed")
    data = seed_data()
    room = add_room(data, "Living", [taken.entity_id])
    add_room(data, "Old", [freed.entity_id], deleted_at="2026-11-01T00:00:00Z")

    used = discovery.zones_in_use(data)
    assert used == {taken.entity_id: room["id"]}

    found = discovery.async_discover(hass, used)
    assert [c.entity_id for c in found.areas[0].climates] == [free.entity_id]
    assert [c.entity_id for c in found.no_area] == [freed.entity_id]

    # entities/candidates keeps the assigned entity and reports its room (04)
    result = discovery.async_entities_candidates(hass, used)
    rooms_by_entity = {
        c["entity_id"]: c["assigned_room_id"] for c in result["climates"]
    }
    assert rooms_by_entity == {
        taken.entity_id: room["id"],
        free.entity_id: None,
        freed.entity_id: None,
    }


async def test_ineligible_climates_are_skipped(
    hass: HomeAssistant, sim: SimHeating, helper_entry: MockConfigEntry
) -> None:
    """NFR-104, 04 rule 1: climate only, enabled, never Heatwise's own entities."""
    living = await sim.async_create_area("Living room")
    ok = await sim.async_add_zone("Fine", area_id=living)
    device = make_device(hass, helper_entry, "Misc", area_id=living)
    make_entity(
        hass, helper_entry, "climate", "own", platform="heatwise", device=device
    )
    make_entity(hass, helper_entry, "climate", "off", device=device, disabled=True)
    make_entity(hass, helper_entry, "switch", "heater", device=device)
    make_entity(hass, helper_entry, "water_heater", "boiler", device=device)

    found = discovery.async_discover(hass, {})

    assert [c.entity_id for a in found.areas for c in a.climates] == [ok.entity_id]
    assert found.no_area == []


async def test_suggested_profile(
    hass: HomeAssistant, helper_entry: MockConfigEntry
) -> None:
    """04 rooms map: tado_homekit = homekit_controller platform + tado manufacturer."""
    tado = make_device(hass, helper_entry, "Tado TRV", manufacturer="tado° GmbH")
    other = make_device(hass, helper_entry, "Other TRV", manufacturer="Acme")
    tado_id = make_entity(
        hass,
        helper_entry,
        "climate",
        "tado",
        platform="homekit_controller",
        device=tado,
    )
    acme_hk = make_entity(
        hass,
        helper_entry,
        "climate",
        "acme_hk",
        platform="homekit_controller",
        device=other,
    )
    tado_other_platform = make_entity(
        hass, helper_entry, "climate", "tado_generic", platform="other", device=tado
    )
    profiles = {
        c["entity_id"]: c["suggested_profile"]
        for c in discovery.async_entities_candidates(hass, {})["climates"]
    }
    assert profiles == {
        tado_id: "tado_homekit",
        acme_hk: "generic",
        tado_other_platform: "generic",
    }


async def test_area_prefill_sensors(
    hass: HomeAssistant, sim: SimHeating, helper_entry: MockConfigEntry
) -> None:
    """04 rule 3: sensors per area; zone devices' own readings are skipped."""
    living = await sim.async_create_area("Living room")
    other = await sim.async_create_area("Kitchen")
    zone = await sim.async_add_zone("Living TRV", area_id=living)

    # the valve's own reading (same device as the zone): skipped
    zone_entry = er.async_get(hass).async_get(zone.entity_id)
    assert zone_entry is not None and zone_entry.device_id
    zone_device = dr.async_get(hass).async_get(zone_entry.device_id)
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "a_valve_temp",
        device=zone_device,
        device_class="temperature",
    )
    room_sensor_dev = make_device(hass, helper_entry, "Sensor dev", area_id=living)
    t_b = make_entity(
        hass,
        helper_entry,
        "sensor",
        "b_temp",
        device=room_sensor_dev,
        device_class="temperature",
        name="B temp",
    )
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "c_temp",
        device=room_sensor_dev,
        device_class="temperature",
        name="C temp",
    )
    humid = make_entity(
        hass,
        helper_entry,
        "sensor",
        "hum",
        device=room_sensor_dev,
        device_class="humidity",
    )
    w1 = make_entity(
        hass,
        helper_entry,
        "binary_sensor",
        "win",
        area_id=living,
        device_class="window",
    )
    w2 = make_entity(
        hass, helper_entry, "binary_sensor", "door", area_id=living, device_class="door"
    )
    w3 = make_entity(
        hass,
        helper_entry,
        "binary_sensor",
        "opening",
        area_id=living,
        device_class="opening",
    )
    make_entity(
        hass,
        helper_entry,
        "binary_sensor",
        "motion",
        area_id=living,
        device_class="motion",
    )  # not a window contact
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "elsewhere",
        area_id=other,
        device_class="temperature",
    )
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "own",
        platform="heatwise",
        area_id=living,
        device_class="temperature",
    )
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "disabled",
        area_id=living,
        device_class="temperature",
        disabled=True,
    )

    sensors = discovery.area_prefill(hass, living, [zone.entity_id])
    assert sensors["temperature"] == t_b  # first by name, valve reading excluded
    assert sensors["humidity"] == humid
    assert sorted(sensors["window_contacts"]) == sorted([w1, w2, w3])

    # the same result is part of the area candidate; labels count the sensors
    area = discovery.async_discover(hass, {}).areas[0]
    assert area.sensors == sensors
    assert area.label.endswith(
        "· 1 temperature sensor, 1 humidity sensor, 3 window contacts"
    )

    empty = discovery.area_prefill(hass, other, [])
    assert empty["temperature"] is not None  # 'elsewhere' belongs to Kitchen
    assert discovery.area_prefill(hass, "nope", []) == {
        "temperature": None,
        "humidity": None,
        "window_contacts": [],
    }


async def test_entities_candidates_shape_and_area_filter(
    hass: HomeAssistant, sim: SimHeating, helper_entry: MockConfigEntry
) -> None:
    """04 ``heatwise/entities/candidates``: exact keys, area filter, all areas listed."""
    living = await sim.async_create_area("Living room")
    bed = await sim.async_create_area("Bedroom")
    z_living = await sim.async_add_zone("Living TRV", area_id=living)
    await sim.async_add_zone("Bed TRV", area_id=bed)
    z_none = await sim.async_add_zone("Study TRV")
    make_entity(
        hass,
        helper_entry,
        "sensor",
        "t_living",
        area_id=living,
        device_class="temperature",
    )
    make_entity(
        hass, helper_entry, "sensor", "t_bed", area_id=bed, device_class="temperature"
    )

    full: dict[str, Any] = discovery.async_entities_candidates(hass, {})
    assert set(full) == {
        "climates",
        "temperature_sensors",
        "humidity_sensors",
        "window_contacts",
        "areas",
    }
    assert set(full["climates"][0]) == {
        "entity_id",
        "name",
        "device_name",
        "area_id",
        "area_name",
        "platform",
        "suggested_profile",
        "assigned_room_id",
    }
    assert len(full["climates"]) == 3
    assert len(full["temperature_sensors"]) == 2
    assert full["areas"] == [
        {"area_id": bed, "name": "Bedroom"},
        {"area_id": living, "name": "Living room"},
    ]
    study = next(c for c in full["climates"] if c["entity_id"] == z_none.entity_id)
    assert study["area_id"] is None and study["area_name"] is None

    filtered = discovery.async_entities_candidates(hass, {}, area_id=living)
    assert [c["entity_id"] for c in filtered["climates"]] == [z_living.entity_id]
    assert len(filtered["temperature_sensors"]) == 1
    assert len(filtered["areas"]) == 2  # areas stay complete


async def test_area_without_registry_entry_is_skipped(
    hass: HomeAssistant, sim: SimHeating
) -> None:
    """A device pointing at an area that no longer exists forms no area candidate."""
    living = await sim.async_create_area("Living room")
    await sim.async_add_zone("Living TRV", area_id=living)
    ar.async_get(hass).async_delete(living)
    await hass.async_block_till_done()

    found = discovery.async_discover(hass, {})
    assert found.areas == []
