"""Repairs fix flows: ``new_climate_<id>`` and ``zone_missing_<room_id>``.

Spec: docs/04 § Repairs (Mechanics, "Issues raised by Heatwise": fix flow column) and
§ New-device detection / Entity renames and removals. Requirements: FR-114 (add_to_room
vs new_room), FR-115 (accept / ignore), FR-116 (fixable Repairs issue, deleted when the
suggestion is accepted, dismissed or withdrawn), FR-118 (``zone_missing``: remove from the
room / keep waiting), FR-124 (no-area device: "Create room <device>").
"""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any

from homeassistant.components.repairs import issue_handler
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er, issue_registry as ir

from custom_components.heatwise import repairs
from custom_components.heatwise.const import DOMAIN
from tests.harness import SimHeating, add_room, seed_data
from tests.test_setup_wiring import _settle


async def _flow_manager(hass: HomeAssistant) -> Any:
    # Not the whole ``repairs`` component (it needs ``hass.http``, stubbed by the harness):
    # just its flow manager and platform loader, which is all a fix flow needs.
    hass.data.setdefault("repairs", {})
    if "flow_manager" not in hass.data["repairs"]:
        issue_handler.async_setup(hass)
    return hass.data["repairs"]["flow_manager"]


async def _start(hass: HomeAssistant, issue_id: str) -> tuple[Any, dict[str, Any]]:
    manager = await _flow_manager(hass)
    result = await manager.async_init(DOMAIN, context={"issue_id": issue_id})
    return manager, result


async def _pick(manager: Any, result: dict[str, Any], option: str) -> dict[str, Any]:
    assert result["type"] is FlowResultType.MENU
    assert option in result["menu_options"]
    return await manager.async_configure(result["flow_id"], {"next_step_id": option})


def _issue(hass: HomeAssistant, issue_id: str) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, issue_id)


def _with_repairs(entry: Any) -> None:
    entry.runtime_data.data["settings"]["general"]["new_device_repairs_issue"] = True


async def _pending_issue(
    hass: HomeAssistant, entry: Any, entity_id: str
) -> tuple[dict[str, Any], ir.IssueEntry]:
    """Settle detection, return the pending suggestion of ``entity_id`` and its issue."""
    await _settle(hass)
    pending = next(
        p
        for p in entry.runtime_data.data["suggestions"]["pending"]
        if p["entity_id"] == entity_id
    )
    issue = _issue(hass, f"new_climate_{pending['id']}")
    assert issue is not None
    return pending, issue


def test_flows_are_enabled_and_the_platform_hook_exists():
    assert repairs.FIX_FLOWS_AVAILABLE is True
    assert callable(repairs.async_create_fix_flow)


# --- new_climate_<suggestion_id> -----------------------------------------------------------


async def test_switching_new_device_repairs_issue_updates_pending_suggestions(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-116: ``settings/set`` of ``general.new_device_repairs_issue`` takes effect at
    once: the pending suggestions get their issue when it is switched on and lose it when
    it is switched off, without a restart or a rescan (found by the HA e2e journeys)."""
    entry = await setup_heatwise()
    zone = await sim.async_add_zone("Study TRV")  # no area: a new_room suggestion
    await _settle(hass)
    pending = entry.runtime_data.data["suggestions"]["pending"]
    assert [p["entity_id"] for p in pending] == [zone.entity_id]
    issue_id = f"new_climate_{pending[0]['id']}"
    assert _issue(hass, issue_id) is None  # the setting is off by default

    service = entry.runtime_data.coordinator.service
    service.set_settings({"general": {"new_device_repairs_issue": True}})
    await hass.async_block_till_done()
    issue = _issue(hass, issue_id)
    assert issue is not None and issue.is_fixable
    assert entry.runtime_data.data["suggestions"]["pending"][0]["issue_id"] == issue_id

    service.set_settings({"general": {"new_device_repairs_issue": False}})
    await hass.async_block_till_done()
    assert _issue(hass, issue_id) is None
    assert entry.runtime_data.data["suggestions"]["pending"][0]["issue_id"] is None


async def test_add_to_room_suggestion_can_be_added_to_the_room(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-114, FR-116: menu "Add to <room>" adds the entity and deletes the issue."""
    living = await sim.async_create_area("Living room")
    first = await sim.async_add_zone("Living TRV 1", area_id=living)
    data = seed_data()
    room = add_room(data, "Lounge", [first.entity_id], area_id=living)
    entry = await setup_heatwise(data=data)
    _with_repairs(entry)
    second = await sim.async_add_zone("Living TRV 2", area_id=living)
    pending, issue = await _pending_issue(hass, entry, second.entity_id)
    assert pending["kind"] == "add_to_room" and pending["target_room_id"] == room["id"]
    assert issue.translation_key == "new_climate_add_to_room"
    assert issue.is_fixable and issue.severity is ir.IssueSeverity.WARNING
    assert issue.data == {
        "suggestion_id": pending["id"],
        "kind": "add_to_room",
        "entity_id": second.entity_id,
        "area_id": living,
        "target_room_id": room["id"],
    }

    manager, result = await _start(hass, issue.issue_id)
    assert result["step_id"] == "init"
    assert result["menu_options"] == ["add", "create", "ignore"]
    assert result["description_placeholders"]["room"] == "Lounge"
    result = await _pick(manager, result, "add")
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert [z["entity_id"] for z in stored["zones"]] == [
        first.entity_id,
        second.entity_id,
    ]
    assert entry.runtime_data.data["suggestions"]["pending"] == []
    assert _issue(hass, issue.issue_id) is None


async def test_add_to_room_suggestion_can_create_a_room_instead(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-115, FR-116: "Create room <area>" creates a room even for ``add_to_room``;
    a room already named after the area is a ``name_conflict`` abort (issue stays)."""
    living = await sim.async_create_area("Living room")
    first = await sim.async_add_zone("Living TRV 1", area_id=living)
    data = seed_data()
    add_room(data, "Living room", [first.entity_id], area_id=living)
    entry = await setup_heatwise(data=data)
    _with_repairs(entry)
    second = await sim.async_add_zone("Living TRV 2", area_id=living)
    _pending, issue = await _pending_issue(hass, entry, second.entity_id)

    manager, result = await _start(hass, issue.issue_id)
    result = await _pick(manager, result, "create")
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "name_conflict"
    assert _issue(hass, issue.issue_id) is not None  # an aborted flow leaves the issue
    assert len(entry.runtime_data.data["rooms"]) == 1


async def test_new_room_suggestion_creates_the_area_room(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-114: ``new_room`` with an area: menu "Create room <area>" / "Ignore"."""
    entry = await setup_heatwise()
    _with_repairs(entry)
    bedroom = await sim.async_create_area("Bedroom")
    zone = await sim.async_add_zone("Bed TRV", area_id=bedroom)
    pending, issue = await _pending_issue(hass, entry, zone.entity_id)
    assert pending["kind"] == "new_room" and pending["area_id"] == bedroom
    assert issue.translation_key == "new_climate_new_room"
    assert issue.translation_placeholders["area"] == "Bedroom"

    manager, result = await _start(hass, issue.issue_id)
    assert result["menu_options"] == ["create", "ignore"]
    result = await _pick(manager, result, "create")
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    rooms = list(entry.runtime_data.data["rooms"].values())
    assert [(r["name"], r["area_id"]) for r in rooms] == [("Bedroom", bedroom)]
    assert rooms[0]["zones"][0]["entity_id"] == zone.entity_id
    assert _issue(hass, issue.issue_id) is None


async def test_no_area_suggestion_creates_a_device_named_room(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-124: no effective area -> ``new_climate_no_area``; "Create room <device>"."""
    entry = await setup_heatwise()
    _with_repairs(entry)
    zone = await sim.async_add_zone("Study TRV")
    pending, issue = await _pending_issue(hass, entry, zone.entity_id)
    assert pending["area_id"] is None
    assert issue.translation_key == "new_climate_no_area"
    assert issue.translation_placeholders["device"] == "Study TRV"

    manager, result = await _start(hass, issue.issue_id)
    result = await _pick(manager, result, "create")
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    rooms = list(entry.runtime_data.data["rooms"].values())
    assert [(r["name"], r["area_id"]) for r in rooms] == [("Study TRV", None)]
    assert _issue(hass, issue.issue_id) is None


async def test_ignore_dismisses_the_suggestion_for_good(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-115, FR-116: "Ignore" = dismiss forever (``ignored``, reason ``dismissed``)."""
    entry = await setup_heatwise()
    _with_repairs(entry)
    zone = await sim.async_add_zone("Study TRV")
    _pending, issue = await _pending_issue(hass, entry, zone.entity_id)

    manager, result = await _start(hass, issue.issue_id)
    result = await _pick(manager, result, "ignore")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    suggestions = entry.runtime_data.data["suggestions"]
    assert suggestions["pending"] == []
    assert [(i["entity_id"], i["reason"]) for i in suggestions["ignored"]] == [
        (zone.entity_id, "dismissed")
    ]
    assert entry.runtime_data.data["rooms"] == {}
    assert _issue(hass, issue.issue_id) is None


async def test_flow_aborts_when_the_suggestion_was_resolved_meanwhile(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """The app dismisses the suggestion while the Repairs dialog is open."""
    entry = await setup_heatwise()
    _with_repairs(entry)
    zone = await sim.async_add_zone("Study TRV")
    pending, issue = await _pending_issue(hass, entry, zone.entity_id)
    manager, result = await _start(hass, issue.issue_id)

    await entry.runtime_data.suggestions.async_dismiss(pending["id"], forever=False)
    result = await _pick(manager, result, "create")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "suggestion_not_found"


# --- zone_missing_<room_id> ----------------------------------------------------------------


async def _missing_room(
    hass: HomeAssistant,
    sim: SimHeating,
    setup_heatwise: Any,
    **room: Any,
) -> tuple[Any, dict[str, Any], list[str]]:
    """A room with two zones; the second zone's entity is removed from the registry."""
    first = await sim.async_add_zone("Room TRV 1")
    second = await sim.async_add_zone("Room TRV 2")
    data = seed_data()
    stored = add_room(data, "Room", [first.entity_id, second.entity_id], **room)
    entry = await setup_heatwise(data=data)
    return entry, stored, [first.entity_id, second.entity_id]


async def test_zone_missing_remove_drops_the_missing_zone_and_sensor(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-118: "Remove it from the room" removes missing zones and sensors from the room."""
    entry, room, zones = await _missing_room(
        hass,
        sim,
        setup_heatwise,
        sensors={
            "temperature": "sensor.gone_temp",
            "humidity": None,
            "window_contacts": ["binary_sensor.gone_window"],
        },
    )
    er.async_get(hass).async_remove(zones[1])
    await hass.async_block_till_done()
    issue_id = f"zone_missing_{room['id']}"
    issue = _issue(hass, issue_id)
    assert issue is not None and issue.is_fixable
    assert zones[1] in issue.translation_placeholders["entities"]

    manager, result = await _start(hass, issue_id)
    assert result["menu_options"] == ["remove", "keep"]
    assert zones[1] in result["description_placeholders"]["entities"]
    result = await _pick(manager, result, "remove")
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert [z["entity_id"] for z in stored["zones"]] == [zones[0]]
    assert stored["sensors"] == {
        "temperature": None,
        "humidity": None,
        "window_contacts": [],
    }
    assert stored["revision"] == room["revision"] + 1
    assert _issue(hass, issue_id) is None
    # the engine follows the room: the removed zone is no longer written
    assert entry.runtime_data.coordinator.writer.zone_ids_for_room(room["id"]) == [
        zones[0]
    ]


async def test_zone_missing_remove_resets_a_missing_primary_zone(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """A room whose primary zone left returns to ``zone_write_mode`` ``all``."""
    first = await sim.async_add_zone("Room TRV 1")
    second = await sim.async_add_zone("Room TRV 2")
    data = seed_data()
    room = add_room(
        data,
        "Room",
        [first.entity_id, second.entity_id],
        zone_write_mode="primary",
        primary_zone=second.entity_id,
    )
    entry = await setup_heatwise(data=data)
    er.async_get(hass).async_remove(second.entity_id)
    await hass.async_block_till_done()

    manager, result = await _start(hass, f"zone_missing_{room['id']}")
    result = await _pick(manager, result, "remove")
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert stored["zone_write_mode"] == "all" and stored["primary_zone"] is None
    assert [z["entity_id"] for z in stored["zones"]] == [first.entity_id]


async def test_zone_missing_remove_refuses_to_empty_the_room(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """A room needs a zone: when every zone is missing the flow aborts, issue stays."""
    entry, room, zones = await _missing_room(hass, sim, setup_heatwise)
    registry = er.async_get(hass)
    for entity_id in zones:
        registry.async_remove(entity_id)
    await hass.async_block_till_done()
    issue_id = f"zone_missing_{room['id']}"

    manager, result = await _start(hass, issue_id)
    result = await _pick(manager, result, "remove")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "room_needs_zone"
    assert _issue(hass, issue_id) is not None
    assert len(entry.runtime_data.data["rooms"][room["id"]]["zones"]) == 2


async def test_zone_missing_keep_waiting_dismisses_the_issue(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-118: "Keep waiting" keeps the references and ignores (dismisses) the issue."""
    entry, room, zones = await _missing_room(hass, sim, setup_heatwise)
    er.async_get(hass).async_remove(zones[1])
    await hass.async_block_till_done()
    issue_id = f"zone_missing_{room['id']}"

    manager, result = await _start(hass, issue_id)
    result = await _pick(manager, result, "keep")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "keep_waiting"
    issue = _issue(hass, issue_id)
    assert issue is not None and issue.dismissed_version is not None
    stored = entry.runtime_data.data["rooms"][room["id"]]
    assert [z["entity_id"] for z in stored["zones"]] == zones  # references kept


async def test_zone_missing_flow_when_the_entity_came_back_changes_nothing(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """Nothing missing any more at confirm time: finish without touching the room."""
    entry, room, zones = await _missing_room(hass, sim, setup_heatwise)
    registry = er.async_get(hass)
    unique_id = registry.async_get(zones[1]).unique_id
    registry.async_remove(zones[1])
    await hass.async_block_till_done()
    issue_id = f"zone_missing_{room['id']}"
    manager, result = await _start(hass, issue_id)
    registry.async_get_or_create(
        "climate",
        "heatwise_testsim",
        unique_id,
        suggested_object_id=zones[1].split(".")[1],
    )
    await hass.async_block_till_done()

    result = await _pick(manager, result, "remove")
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.runtime_data.data["rooms"][room["id"]]["revision"] == room["revision"]


# --- translations ----------------------------------------------------------------------------

TRANSLATIONS = json.loads(
    (
        Path(__file__).parents[1]
        / "custom_components"
        / "heatwise"
        / "translations"
        / "en.json"
    ).read_text(encoding="utf-8")
)
COMMON_ABORTS = {"not_loaded", "failed"}
SUGGESTION_ABORTS = COMMON_ABORTS | {
    "suggestion_not_found",
    "room_not_found",
    "name_conflict",
    "zone_in_use",
    "entity_not_eligible",
}


def _placeholders(*texts: str) -> set[str]:
    return set(re.findall(r"{(\w+)}", " ".join(texts)))


def test_new_climate_strings_cover_every_menu_option_abort_and_placeholder():
    """FR-116: each ``new_climate_*`` key has issue and fix-flow strings, menu labels
    ("Add to {room}", "Create room {area}"/device, "Ignore") and every abort reason."""
    issues = TRANSLATIONS["issues"]
    provided = {"entity_id", "device", "area", "room"}  # suggestions.py placeholders
    for key, options in (
        ("new_climate_add_to_room", {"add", "create", "ignore"}),
        ("new_climate_new_room", {"create", "ignore"}),
        ("new_climate_no_area", {"create", "ignore"}),
    ):
        text = issues[key]
        init = text["fix_flow"]["step"]["init"]
        assert set(init["menu_options"]) == options, key
        assert set(text["fix_flow"]["abort"]) >= SUGGESTION_ABORTS, key
        used = _placeholders(
            text["title"],
            init["title"],
            init["description"],
            *init["menu_options"].values(),
        )
        assert used <= provided, (key, used - provided)
    assert (
        issues["new_climate_add_to_room"]["fix_flow"]["step"]["init"]["menu_options"][
            "add"
        ]
        == "Add to {room}"
    )
    assert (
        issues["new_climate_no_area"]["fix_flow"]["step"]["init"]["menu_options"][
            "create"
        ]
        == "Create room {device}"
    )


def test_zone_missing_and_tado_strings_exist():
    """FR-118, FR-013: fix-flow strings of the other two fixable issues."""
    zone = TRANSLATIONS["issues"]["zone_missing"]["fix_flow"]
    assert zone["step"]["init"]["menu_options"] == {
        "remove": "Remove it from the room",
        "keep": "Keep waiting",
    }
    assert (COMMON_ABORTS | {"keep_waiting", "room_needs_zone"}) <= set(zone["abort"])
    assert _placeholders(
        *(zone["step"]["init"][k] for k in ("title", "description"))
    ) <= {"room", "entities"}
    tado = TRANSLATIONS["issues"]["tado_settings_check"]["fix_flow"]
    assert tado["step"]["confirm"]["title"] and tado["step"]["confirm"]["description"]
    assert "not_loaded" in tado["abort"]


def test_config_flow_strings_exist():
    """FR-006, FR-016: both steps, the field label and the single-instance abort."""
    config = TRANSLATIONS["config"]
    user, areas = config["step"]["user"], config["step"]["import_areas"]
    assert _placeholders(user["description"]) == {"tado_checklist_url"}
    assert "one Home Assistant area per heating room" in user["description"]
    assert _placeholders(areas["description"]) == {"no_area_note"}
    assert "levels belong in Home Assistant floors" in areas["description"]
    assert (
        "deselect it and create those rooms in the Heatwise app" in areas["description"]
    )
    assert areas["data"]["import_area_ids"]
    assert config["abort"]["single_instance_allowed"]
