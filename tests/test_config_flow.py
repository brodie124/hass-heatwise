"""Config flow: ``user`` step, ``import_areas`` step, single entry, first-setup import.

Spec: docs/04 § Config flow (Principles, Steps, Candidate discovery, What is stored
where). Requirements: FR-005 (exactly one entry, ``single_instance_allowed``), FR-006 (at
most two steps), FR-007 (one suggested room per area, all pre-selected), FR-008 (zones and
sensors pre-filled from the effective area), FR-009 (non-selected areas become ignored
suggestions), FR-010 (default schedule and override policy), FR-011 (no options flow),
FR-016 (device-name labels, hint, prerequisite), FR-124 (no-area devices are not offered
here, they become suggestions), NFR-002 (config flow only), NFR-003 (``entry.options``
empty, only the one-time ``import_area_ids`` in ``entry.data``).
"""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntryState, ConfigFlow
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er

from custom_components.heatwise.config_flow import HeatwiseConfigFlow
from custom_components.heatwise.const import (
    CONF_IMPORT_AREA_IDS,
    DEFAULT_SCHEDULE_WEEK,
    DOMAIN,
    ENTRY_MINOR_VERSION,
    ENTRY_VERSION,
    STORE_KEY,
)
from tests.harness import SimHeating, make_entry, stub_heatwise_dependencies


async def _start(hass: HomeAssistant) -> Any:
    stub_heatwise_dependencies(hass)
    return await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})


def _import_field(result: Any) -> tuple[list[str], dict[str, str]]:
    """Return ``(default selection, {area_id: label})`` of the ``import_areas`` form."""
    ((marker, validator),) = result["data_schema"].schema.items()
    assert marker == CONF_IMPORT_AREA_IDS
    return list(marker.default()), dict(validator.options)


def _add_sensor(
    hass: HomeAssistant, unique_id: str, device_class: str, area_id: str
) -> str:
    registry = er.async_get(hass)
    entry = registry.async_get_or_create(
        "sensor",
        "heatwise_testsim",
        unique_id,
        suggested_object_id=unique_id,
        original_device_class=device_class,
    )
    registry.async_update_entity(entry.entity_id, area_id=area_id)
    return entry.entity_id


def test_flow_versions_match_const():
    assert (HeatwiseConfigFlow.VERSION, HeatwiseConfigFlow.MINOR_VERSION) == (1, 1)
    assert (ENTRY_VERSION, ENTRY_MINOR_VERSION) == (1, 1)


def test_there_is_no_options_flow(hass: HomeAssistant):
    """FR-011, OQ-020: settings live in the Store; the flow offers no options flow."""
    assert "async_get_options_flow" not in vars(HeatwiseConfigFlow)
    assert "async_step_reconfigure" not in vars(HeatwiseConfigFlow)
    entry = make_entry()
    entry.add_to_hass(hass)
    assert not HeatwiseConfigFlow.async_supports_options_flow(entry)
    assert issubclass(HeatwiseConfigFlow, ConfigFlow)


async def test_user_step_alone_when_there_are_no_candidates(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """FR-006, FR-010: no thermostats at all -> intro step, entry with empty data."""
    result = await _start(hass)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    # the Tado checklist link is a description placeholder (FR-006)
    assert "tado_checklist_url" in result["description_placeholders"]

    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Heatwise"
    assert result["data"] == {}
    assert result["options"] == {}  # 04: entry.options always {}
    entry = result["result"]
    assert (entry.version, entry.minor_version) == (1, 1)
    assert entry.unique_id is None  # 04: not set; single instance via manifest
    assert entry.state is ConfigEntryState.LOADED
    assert STORE_KEY in hass_storage  # first-run seeding happened during setup


async def test_no_area_devices_are_not_offered_in_the_import_step(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """FR-124: thermostats without an area skip the area import (no step shown) and
    become ``new_room`` suggestions with ``area_id`` null after setup."""
    loose = await sim.async_add_zone("Study TRV")  # device without an area
    result = await _start(hass)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {}  # import step never shown
    runtime = result["result"].runtime_data
    assert runtime.data["rooms"] == {}
    pending = runtime.data["suggestions"]["pending"]
    assert [(p["entity_id"], p["kind"], p["area_id"]) for p in pending] == [
        (loose.entity_id, "new_room", None)
    ]
    assert runtime.data["suggestions"]["ignored"] == []  # not ignored either


async def test_import_areas_lists_every_candidate_area_preselected(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """FR-007, FR-016: one option per area, all pre-selected, labels list device names
    and sensor counts; the step carries the no-area note and the floors hint."""
    living = await sim.async_create_area("Living room")
    bedroom = await sim.async_create_area("Bedroom")
    await sim.async_add_zone("Living TRV left", area_id=living)
    await sim.async_add_zone("Living TRV right", area_id=living)
    await sim.async_add_zone("Bedroom TRV", area_id=bedroom)
    await sim.async_add_zone("Study TRV")  # no area: not an option, counted in the note
    _add_sensor(hass, "living_temp", "temperature", living)

    result = await _start(hass)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "import_areas"
    default, options = _import_field(result)
    assert sorted(default) == sorted([living, bedroom])
    assert set(options) == {living, bedroom}  # areas only, sorted by name
    assert list(options) == [bedroom, living]
    assert options[living].startswith("Living room")
    assert "Living TRV left, Living TRV right" in options[living]
    assert "1 temperature sensor" in options[living]
    assert options[bedroom].startswith("Bedroom") and "Bedroom TRV" in options[bedroom]
    note = result["description_placeholders"]["no_area_note"]
    assert "1 thermostat has no area" in note


async def test_submitting_all_creates_a_room_per_area_and_clears_the_import_ids(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """FR-008, FR-009, FR-010, NFR-003: first setup creates one room per selected area
    with zones, sensors, default schedule and override policy, then clears
    ``import_area_ids`` (``entry.data == {}``)."""
    living = await sim.async_create_area("Living room")
    bedroom = await sim.async_create_area("Bedroom")
    left = await sim.async_add_zone("Living TRV left", area_id=living)
    right = await sim.async_add_zone("Living TRV right", area_id=living)
    bed = await sim.async_add_zone("Bedroom TRV", area_id=bedroom)
    temp = _add_sensor(hass, "living_temp", "temperature", living)
    window = _add_sensor_binary(hass, "living_window", "window", living)

    result = await _start(hass)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    default, _ = _import_field(result)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_IMPORT_AREA_IDS: default}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert sorted(result["data"][CONF_IMPORT_AREA_IDS]) == sorted([living, bedroom])
    entry = result["result"]
    assert entry.state is ConfigEntryState.LOADED
    assert dict(entry.data) == {}  # consumed at first setup
    assert dict(entry.options) == {}

    runtime = entry.runtime_data
    rooms = {r["name"]: r for r in runtime.data["rooms"].values()}
    assert set(rooms) == {"Living room", "Bedroom"}
    living_room = rooms["Living room"]
    assert living_room["area_id"] == living
    assert sorted(z["entity_id"] for z in living_room["zones"]) == sorted(
        [left.entity_id, right.entity_id]
    )
    assert living_room["sensors"]["temperature"] == temp
    assert living_room["sensors"]["window_contacts"] == [window]
    assert rooms["Bedroom"]["zones"][0]["entity_id"] == bed.entity_id
    assert living_room["override_policy"] is None  # FR-218: inherits the default
    schedule = runtime.data["schedules"][living_room["schedule_id"]]
    assert schedule["days"]["tue"] == schedule["days"]["mon"]
    assert [b["start"] for b in schedule["days"]["mon"]] == [
        b["start"] for b in DEFAULT_SCHEDULE_WEEK["mon"]
    ]
    assert runtime.data["suggestions"]["ignored"] == []
    # saved immediately (import is an immediate-save event, NFR-004)
    stored = hass_storage[STORE_KEY]["data"]
    assert {r["name"] for r in stored["rooms"].values()} == {"Living room", "Bedroom"}


async def test_deselected_areas_are_ignored_as_not_imported(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """FR-009: climate entities in non-selected areas go to ``suggestions.ignored`` with
    reason ``not_imported`` (and are not suggested again)."""
    living = await sim.async_create_area("Living room")
    upstairs = await sim.async_create_area("Upstairs")
    await sim.async_add_zone("Living TRV", area_id=living)
    study = await sim.async_add_zone("Study TRV", area_id=upstairs)
    bedroom = await sim.async_add_zone("Bedroom TRV", area_id=upstairs)

    result = await _start(hass)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_IMPORT_AREA_IDS: [living]}
    )
    await hass.async_block_till_done()

    entry = result["result"]
    assert dict(entry.data) == {}
    runtime = entry.runtime_data
    assert [r["name"] for r in runtime.data["rooms"].values()] == ["Living room"]
    ignored = runtime.data["suggestions"]["ignored"]
    assert sorted((i["entity_id"], i["reason"]) for i in ignored) == sorted(
        [
            (study.entity_id, "not_imported"),
            (bedroom.entity_id, "not_imported"),
        ]
    )
    assert runtime.data["suggestions"]["pending"] == []  # not re-suggested


async def test_deselecting_everything_is_allowed(
    hass: HomeAssistant, hass_storage, sim: SimHeating
):
    """04: "Deselecting all is allowed": no room, every candidate ignored, data cleared."""
    living = await sim.async_create_area("Living room")
    zone = await sim.async_add_zone("Living TRV", area_id=living)

    result = await _start(hass)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_IMPORT_AREA_IDS: []}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {CONF_IMPORT_AREA_IDS: []}
    entry = result["result"]
    assert dict(entry.data) == {}
    assert entry.runtime_data.data["rooms"] == {}
    assert [
        i["entity_id"] for i in entry.runtime_data.data["suggestions"]["ignored"]
    ] == [zone.entity_id]


async def test_second_flow_is_aborted_as_single_instance(
    hass: HomeAssistant, hass_storage, heatwise_entry
):
    """FR-005: the manifest's ``single_config_entry`` aborts a second flow."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": "user"}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "single_instance_allowed"


async def test_finish_helper_stores_the_import_key_only_when_the_step_was_shown(
    hass: HomeAssistant,
):
    flow = HeatwiseConfigFlow()
    flow.hass = hass
    flow.handler = DOMAIN
    shown = flow._async_finish(["living_room", "bedroom"])
    assert shown["type"] is FlowResultType.CREATE_ENTRY
    assert shown["data"] == {"import_area_ids": ["living_room", "bedroom"]}
    assert flow._async_finish([])["data"] == {"import_area_ids": []}
    assert flow._async_finish(None)["data"] == {}


def _add_sensor_binary(
    hass: HomeAssistant, unique_id: str, device_class: str, area_id: str
) -> str:
    registry = er.async_get(hass)
    entry = registry.async_get_or_create(
        "binary_sensor",
        "heatwise_testsim",
        unique_id,
        suggested_object_id=unique_id,
        original_device_class=device_class,
    )
    registry.async_update_entity(entry.entity_id, area_id=area_id)
    return entry.entity_id
