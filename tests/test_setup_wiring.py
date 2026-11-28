"""Lifecycle wiring of ``__init__.py``: HTTP, panel, suggestions, candidates, first setup.

Spec: docs/04 § Lifecycle (``async_setup``, ``async_setup_entry``, ``async_unload_entry``),
§ What is stored where (first setup), § New-device detection, § Repairs. Requirements:
FR-006 / FR-009 / FR-010 (first-setup import), FR-113 / FR-116 (detection and push to the
app), FR-117 (rename), FR-118 (``zone_missing``), FR-509 (panel), FR-817 (version
endpoint), NFR-008 (no update listener), NFR-009 (setup never waits for zones,
registrations once per process).
"""

from __future__ import annotations

from datetime import timedelta
import json
from pathlib import Path
from typing import Any

from homeassistant.components import frontend
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.heatwise.const import (
    CONF_IMPORT_AREA_IDS,
    DOMAIN,
    ROOM_MAX_ZONES,
)
from custom_components.heatwise.engine.events import ServiceUser
from custom_components.heatwise.suggestions import SuggestionManager
from tests.harness import (
    SimHeating,
    add_room,
    make_entry,
    seed_data,
)

MANIFEST = Path(__file__).parent.parent / "custom_components/heatwise/manifest.json"
DEBOUNCE = timedelta(seconds=6)  # 04: detection debounced by 5 s


async def _setup_with_real_http(hass: HomeAssistant, entry: Any) -> None:
    """Set up Heatwise with the real ``http`` component (the harness stubs it)."""
    hass.config.components.update(("frontend", "panel_custom", "webhook"))
    hass.config.components.add("websocket_api")
    assert await async_setup_component(hass, "http", {})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


async def _settle(hass: HomeAssistant) -> None:
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + DEBOUNCE)
    await hass.async_block_till_done()


class Recorder:
    """Collects ``(event_type, payload)`` from a hub subscription."""

    def __init__(self) -> None:
        self.events: list[tuple[str, Any]] = []

    def __call__(self, event_type: str, payload: Any) -> None:
        self.events.append((event_type, payload))


# --- HTTP, panel ---------------------------------------------------------------------------


async def test_version_endpoint_is_reachable_after_setup(
    hass: HomeAssistant, hass_storage, hass_client_no_auth
):
    """FR-817, NFR-009: ``async_setup`` registers the version view once per process."""
    entry = make_entry()
    await _setup_with_real_http(hass, entry)
    assert entry.state is ConfigEntryState.LOADED

    client = await hass_client_no_auth()
    resp = await client.get("/api/heatwise/version")
    assert resp.status == 200
    version = json.loads(MANIFEST.read_text())["version"]
    assert (await resp.json())["integration_version"] == version

    # unloading keeps views registered (no remove API); a reload does not register again
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert (await client.get("/api/heatwise/version")).status == 200
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert (await client.get("/api/heatwise/version")).status == 200


async def test_panel_is_registered_on_setup_and_removed_on_unload(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    """FR-509, 04 Lifecycle step 4: the link-only panel follows the entry."""
    entry = await setup_heatwise()
    assert frontend.async_panel_exists(hass, "heatwise-panel")

    assert await hass.config_entries.async_unload(entry.entry_id)
    assert not frontend.async_panel_exists(hass, "heatwise-panel")

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert frontend.async_panel_exists(hass, "heatwise-panel")


# --- candidates provider -------------------------------------------------------------------


async def test_candidates_provider_is_set_and_reads_the_live_store(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """04 ``heatwise/entities/candidates``: the service answers instead of ``not_loaded``;
    zones of active rooms are reported as assigned."""
    living = await sim.async_create_area("Living room")
    used = await sim.async_add_zone("Living TRV", area_id=living)
    free = await sim.async_add_zone("Study TRV")
    data = seed_data()
    room = add_room(data, "Living room", [used.entity_id], area_id=living)
    entry = await setup_heatwise(data=data)

    result = entry.runtime_data.coordinator.service.entity_candidates()
    by_id = {c["entity_id"]: c for c in result["climates"]}
    assert by_id[used.entity_id]["assigned_room_id"] == room["id"]
    assert by_id[free.entity_id]["assigned_room_id"] is None
    assert by_id[free.entity_id]["area_id"] is None
    restricted = entry.runtime_data.coordinator.service.entity_candidates(living)
    assert [c["entity_id"] for c in restricted["climates"]] == [used.entity_id]


# --- suggestion manager --------------------------------------------------------------------


async def test_suggestion_manager_is_started_pushes_events_and_stops_on_unload(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-113, FR-114: a new thermostat becomes a suggestion and the app gets a
    ``suggestions`` event (``on_change`` -> hub); unload ends the detection."""
    entry = await setup_heatwise()
    runtime = entry.runtime_data
    assert isinstance(runtime.suggestions, SuggestionManager)
    hub = runtime.coordinator.hub
    recorder = Recorder()
    admin = ServiceUser("admin", "Admin", True, True)
    sub = hub.subscribe(recorder, admin)
    sub.send_snapshot()
    recorder.events.clear()

    zone = await sim.async_add_zone("Study TRV")
    await _settle(hass)

    pending = runtime.data["suggestions"]["pending"]
    assert [p["entity_id"] for p in pending] == [zone.entity_id]
    assert ("suggestions", {"pending_count": 1}) in recorder.events

    assert await hass.config_entries.async_unload(entry.entry_id)
    before = list(runtime.data["suggestions"]["pending"])
    await sim.async_add_zone("Bedroom TRV")
    await _settle(hass)
    assert runtime.data["suggestions"]["pending"] == before  # nothing listens any more


async def test_manager_creates_rooms_through_the_room_operations(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """The injected ``create_room`` is p8's ``RoomManager`` (default schedule, UUID id)
    and accepting a suggestion withdraws it (FR-114, FR-115)."""
    living = await sim.async_create_area("Living room")
    zone = await sim.async_add_zone("Living TRV", area_id=living)
    entry = await setup_heatwise()
    runtime = entry.runtime_data
    pending = runtime.data["suggestions"]["pending"]
    assert [p["entity_id"] for p in pending] == [zone.entity_id]

    result = await runtime.suggestions.async_accept(pending[0]["id"])

    assert result["room"]["name"] == "Living room"
    room = runtime.data["rooms"][result["room"]["id"]]
    assert room["zones"][0]["entity_id"] == zone.entity_id
    assert runtime.data["schedules"][room["schedule_id"]]["days"]["mon"]
    assert runtime.data["suggestions"]["pending"] == []
    # accept goes through p8's room operations, so the engine knows the zone
    assert zone.entity_id in runtime.coordinator.writer.zone_ids_for_room(room["id"])


# --- zone_missing and rename (the single raiser is the coordinator) -------------------------


async def test_zone_missing_is_raised_on_removal_and_cleared_on_recreation(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-118: registry removal raises ``zone_missing_<room_id>`` (reference kept); the
    entity coming back clears it. Raised by the coordinator only (the manager's own
    zone-missing management is off, so there is one place)."""
    zone = await sim.async_add_zone("Room TRV")
    data = seed_data()
    room = add_room(data, "Room", [zone.entity_id])
    entry = await setup_heatwise(data=data)
    issues = ir.async_get(hass)
    key = (DOMAIN, f"zone_missing_{room['id']}")
    assert issues.async_get_issue(*key) is None

    registry = er.async_get(hass)
    unique_id = registry.async_get(zone.entity_id).unique_id
    registry.async_remove(zone.entity_id)
    await hass.async_block_till_done()

    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert stored["zones"][0]["entity_id"] == zone.entity_id  # reference kept
    issue = issues.async_get_issue(*key)
    assert issue is not None
    assert issue.is_fixable and issue.severity is ir.IssueSeverity.ERROR
    assert issue.translation_placeholders == {
        "room": "Room",
        "entities": zone.entity_id,
    }

    registry.async_get_or_create(
        "climate",
        "heatwise_testsim",
        unique_id,
        suggested_object_id=zone.entity_id.split(".")[1],
    )
    await hass.async_block_till_done()
    assert issues.async_get_issue(*key) is None


async def test_deleting_a_room_clears_its_zone_missing_issue(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """An archived room is skipped by the re-evaluation, so the delete clears the issue."""
    zone = await sim.async_add_zone("Room TRV")
    data = seed_data()
    room = add_room(data, "Room", [zone.entity_id])
    entry = await setup_heatwise(data=data)
    er.async_get(hass).async_remove(zone.entity_id)
    await hass.async_block_till_done()
    key = (DOMAIN, f"zone_missing_{room['id']}")
    assert ir.async_get(hass).async_get_issue(*key) is not None

    await entry.runtime_data.coordinator.rooms.async_delete_room(room["id"])
    await hass.async_block_till_done()
    assert ir.async_get(hass).async_get_issue(*key) is None


async def test_entity_rename_rewrites_references_and_resyncs_the_engine(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-117: the manager rewrites the room's zone; ``on_entity_renamed`` re-syncs the
    writer so the zone keeps being controlled under its new id."""
    zone = await sim.async_add_zone("Room TRV")
    data = seed_data()
    room = add_room(data, "Room", [zone.entity_id])
    entry = await setup_heatwise(data=data)
    coordinator = entry.runtime_data.coordinator
    assert coordinator.writer.zone_ids_for_room(room["id"]) == [zone.entity_id]

    er.async_get(hass).async_update_entity(
        zone.entity_id, new_entity_id="climate.room_renamed"
    )
    await hass.async_block_till_done()

    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert stored["zones"][0]["entity_id"] == "climate.room_renamed"
    assert coordinator.writer.zone_ids_for_room(room["id"]) == ["climate.room_renamed"]
    assert (
        ir.async_get(hass).async_get_issue(DOMAIN, f"zone_missing_{room['id']}") is None
    )


# --- first setup (import_area_ids) ----------------------------------------------------------


async def test_import_is_skipped_when_the_store_already_has_rooms(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """04: the import runs only when the Store has no rooms (e.g. a restored backup); the
    key is cleared either way."""
    living = await sim.async_create_area("Living room")
    kitchen = await sim.async_create_area("Kitchen")
    await sim.async_add_zone("Living TRV", area_id=living)
    kept = await sim.async_add_zone("Kitchen TRV", area_id=kitchen)
    data = seed_data()
    add_room(data, "Kitchen", [kept.entity_id], area_id=kitchen)

    entry = await setup_heatwise(
        data=data, entry=make_entry(data={CONF_IMPORT_AREA_IDS: [living]})
    )

    assert [r["name"] for r in entry.runtime_data.data["rooms"].values()] == ["Kitchen"]
    assert dict(entry.data) == {}


async def test_import_skips_unknown_areas_and_failed_rooms_but_still_clears_the_key(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-010: a failing area (here: more zones than a room may hold) or an area that
    vanished is skipped, the other areas are imported and the import never repeats."""
    ok = await sim.async_create_area("Hall")
    big = await sim.async_create_area("Barn")
    hall_zone = await sim.async_add_zone("Hall TRV", area_id=ok)
    await sim.async_add_zones(ROOM_MAX_ZONES + 1, prefix="Barn TRV", area_id=big)

    entry = await setup_heatwise(
        entry=make_entry(data={CONF_IMPORT_AREA_IDS: [ok, big, "area_that_is_gone"]})
    )

    assert entry.state is ConfigEntryState.LOADED
    rooms = list(entry.runtime_data.data["rooms"].values())
    assert [r["name"] for r in rooms] == ["Hall"]
    assert rooms[0]["zones"][0]["entity_id"] == hall_zone.entity_id
    assert dict(entry.data) == {}


async def test_setup_registers_no_update_listener(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    """NFR-003, NFR-008: no config-entry update listener (clearing ``data`` must not
    reload the entry)."""
    entry = await setup_heatwise(entry=make_entry(data={CONF_IMPORT_AREA_IDS: []}))
    assert entry.state is ConfigEntryState.LOADED
    assert entry.update_listeners == []
