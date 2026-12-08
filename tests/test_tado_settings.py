"""The Tado settings Repairs issue (``tado_settings_check``) and its acknowledgement.

Spec: docs/04 § Repairs (``tado_settings_check``: raised at first setup and when a
``tado_homekit`` zone is added, unless acknowledged; fix flow = confirm step listing the
08 Tado app settings; confirming sets the acknowledgement), docs/08 § Tado app settings.
Requirement: FR-013 (fixable Repairs issue until an admin acknowledges it; FR-015 lists the
settings in the documentation).
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.repairs import issue_handler
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
)
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.heatwise import repairs
from custom_components.heatwise.const import CONF_IMPORT_AREA_IDS, DOMAIN
from tests.harness import SimHeating, add_room, make_entry, seed_data

ISSUE_ID = "tado_settings_check"


async def _flow_manager(hass: HomeAssistant) -> Any:
    hass.data.setdefault("repairs", {})
    if "flow_manager" not in hass.data["repairs"]:
        issue_handler.async_setup(hass)
    return hass.data["repairs"]["flow_manager"]


def _issue(hass: HomeAssistant) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, ISSUE_ID)


async def _tado_room_entry(
    hass: HomeAssistant, sim: SimHeating, setup_heatwise: Any
) -> Any:
    zone = await sim.async_add_zone("Tado TRV")
    data = seed_data()
    add_room(data, "Tado room", [zone.entity_id], profile="tado_homekit")
    return await setup_heatwise(data=data)


async def test_issue_is_raised_for_a_tado_homekit_zone_and_mirrored_in_the_app(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-013: WARNING, fixable, listed in ``snapshot.notices`` as ``tado_settings``."""
    await _tado_room_entry(hass, sim, setup_heatwise)

    issue = _issue(hass)
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.WARNING
    assert issue.is_fixable and not issue.is_persistent
    assert issue.translation_key == ISSUE_ID
    assert {
        "id": "tado_settings",
        "severity": "warning",
    } in repairs.async_active_notices(hass)


async def test_no_issue_without_a_tado_zone(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """Generic zones only: nothing to check."""
    zone = await sim.async_add_zone("Generic TRV")
    data = seed_data()
    add_room(data, "Room", [zone.entity_id], profile="generic")
    await setup_heatwise(data=data)
    assert _issue(hass) is None


async def test_fix_flow_confirm_acknowledges_the_notice(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-013: confirm step -> ``meta.acknowledged_notices.tado_settings`` set, issue
    deleted, notice gone from the app snapshot; the same state ``notices/ack`` leaves."""
    entry = await _tado_room_entry(hass, sim, setup_heatwise)
    runtime = entry.runtime_data
    manager = await _flow_manager(hass)

    result = await manager.async_init(DOMAIN, context={"issue_id": ISSUE_ID})
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "confirm"
    assert "tado_settings" not in runtime.data["meta"]["acknowledged_notices"]

    result = await manager.async_configure(result["flow_id"], {})

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert "tado_settings" in runtime.data["meta"]["acknowledged_notices"]
    assert _issue(hass) is None
    assert all(n["id"] != "tado_settings" for n in repairs.async_active_notices(hass))


async def test_acknowledging_in_the_app_clears_the_issue_and_survives_a_restart(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """The ``heatwise/notices/ack`` path (service layer) and the Repairs flow agree: the
    issue is gone and does not come back at the next start."""
    entry = await _tado_room_entry(hass, sim, setup_heatwise)
    assert _issue(hass) is not None

    entry.runtime_data.coordinator.service.ack_notice("tado_settings")
    assert _issue(hass) is None

    assert await hass.config_entries.async_unload(entry.entry_id)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert _issue(hass) is None


async def test_adding_a_tado_zone_asks_again(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """04: a newly added ``tado_homekit`` zone clears the acknowledgement and re-raises."""
    entry = await _tado_room_entry(hass, sim, setup_heatwise)
    manager = await _flow_manager(hass)
    result = await manager.async_init(DOMAIN, context={"issue_id": ISSUE_ID})
    await manager.async_configure(result["flow_id"], {})
    assert _issue(hass) is None

    more = await sim.async_add_zone("Tado TRV 2")
    coordinator = entry.runtime_data.coordinator
    room_id = next(iter(entry.runtime_data.data["rooms"]))
    await coordinator.rooms.async_update_room(
        room_id,
        {
            "zones": [
                {"entity_id": z["entity_id"]}
                for z in entry.runtime_data.data["rooms"][room_id]["zones"]
            ]
            + [{"entity_id": more.entity_id, "profile": "tado_homekit"}]
        },
    )
    assert _issue(hass) is not None
    assert (
        "tado_settings" not in entry.runtime_data.data["meta"]["acknowledged_notices"]
    )


async def test_first_setup_import_of_tado_devices_raises_the_issue(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-013 "at first setup": a room imported from an area with a HomeKit Controller
    Tado thermostat gets the ``tado_homekit`` profile, which raises the issue."""
    living = await sim.async_create_area("Living room")
    homekit = MockConfigEntry(domain="homekit_controller")
    homekit.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=homekit.entry_id,
        identifiers={("homekit_controller", "tado-1")},
        manufacturer="tado°",
        name="Tado TRV",
    )
    dr.async_get(hass).async_update_device(device.id, area_id=living)
    er.async_get(hass).async_get_or_create(
        "climate",
        "homekit_controller",
        "tado-1",
        config_entry=homekit,
        device_id=device.id,
        suggested_object_id="tado_trv",
    )

    entry = await setup_heatwise(
        entry=make_entry(data={CONF_IMPORT_AREA_IDS: [living]})
    )

    rooms = list(entry.runtime_data.data["rooms"].values())
    assert [z["profile"] for z in rooms[0]["zones"]] == ["tado_homekit"]
    assert _issue(hass) is not None
    assert (
        "tado_settings" not in entry.runtime_data.data["meta"]["acknowledged_notices"]
    )


async def test_reset_re_raises_the_issue_when_a_tado_room_exists(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    """FR-013: ``notices/reset`` removes the ack and the Repairs issue returns."""
    entry = await _tado_room_entry(hass, sim, setup_heatwise)
    service = entry.runtime_data.coordinator.service
    service.ack_notice("tado_settings")
    assert _issue(hass) is None

    service.unack_notice("tado_settings")

    assert (
        "tado_settings" not in entry.runtime_data.data["meta"]["acknowledged_notices"]
    )
    assert _issue(hass) is not None


async def test_reset_without_a_tado_room_raises_nothing(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    zone = await sim.async_add_zone("Generic TRV")
    data = seed_data()
    add_room(data, "Room", [zone.entity_id], profile="generic")
    entry = await setup_heatwise(data=data)
    service = entry.runtime_data.coordinator.service

    service.unack_notice("tado_settings")

    assert _issue(hass) is None


async def test_reset_rejects_data_reset(
    hass: HomeAssistant, hass_storage, sim: SimHeating, setup_heatwise
):
    from custom_components.heatwise.engine.errors import InvalidFormatError

    entry = await _tado_room_entry(hass, sim, setup_heatwise)
    service = entry.runtime_data.coordinator.service
    with pytest.raises(InvalidFormatError):
        service.unack_notice("data_reset")
