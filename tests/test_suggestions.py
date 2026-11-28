"""Tests for ``suggestions.py``: new-device detection against the sim harness.

Spec: docs/04 § New-device detection (Event sources, Evaluation, Lifecycle, Entity
renames and removals), § ``suggestions`` object, § WebSocket commands (Suggestions),
§ Repairs. Requirements: FR-113, FR-114, FR-115, FR-116, FR-117, FR-118, FR-124.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components.heatwise.const import DOMAIN
from custom_components.heatwise.runtime import HeatwiseRuntime
from custom_components.heatwise.suggestions import SuggestionError, SuggestionManager
from tests.harness import SimHeating, add_room

DEBOUNCE = timedelta(seconds=6)  # 04: evaluation debounced by 5 s


class RoomOps:
    """Stand-ins for p8's room creation / update (injected into the manager)."""

    def __init__(self, runtime: HeatwiseRuntime) -> None:
        self.runtime = runtime
        self.created: list[dict[str, Any]] = []
        self.updated: list[tuple[str, dict[str, Any]]] = []
        self.fail_with: Exception | None = None

    async def create(self, params: dict[str, Any]) -> Any:
        if self.fail_with is not None:
            raise self.fail_with
        self.created.append(params)
        overrides: dict[str, Any] = {"area_id": params.get("area_id")}
        if "sensors" in params:
            overrides["sensors"] = params["sensors"]
        return add_room(
            self.runtime.data,
            params["name"],
            [z["entity_id"] for z in params["zones"]],
            **overrides,
        )

    async def update(self, room_id: str, changes: dict[str, Any]) -> Any:
        self.updated.append((room_id, changes))
        room = self.runtime.data["rooms"][room_id]
        room["zones"] = changes["zones"]
        return room


class Env:
    """Everything a test needs: sim, runtime, manager, callbacks."""

    def __init__(
        self,
        hass: HomeAssistant,
        sim: SimHeating,
        entry: MockConfigEntry,
    ) -> None:
        self.hass = hass
        self.sim = sim
        self.entry = entry
        self.runtime: HeatwiseRuntime = entry.runtime_data
        self.saves = 0
        real_schedule = self.runtime.async_schedule_save

        def counting_schedule() -> None:
            self.saves += 1
            real_schedule()

        self.runtime.async_schedule_save = counting_schedule  # type: ignore[method-assign]
        self.rooms = RoomOps(self.runtime)
        self.changes = 0
        self.renames: list[tuple[str, str]] = []
        self.manager = SuggestionManager(
            hass,
            self.runtime,
            entry_id=entry.entry_id,
            create_room=self.rooms.create,
            update_room=self.rooms.update,
            on_change=self._changed,
            on_entity_renamed=lambda old, new: self.renames.append((old, new)),
        )

    def _changed(self) -> None:
        self.changes += 1

    @property
    def pending(self) -> list[dict[str, Any]]:
        return self.runtime.data["suggestions"]["pending"]

    @property
    def ignored(self) -> list[dict[str, Any]]:
        return self.runtime.data["suggestions"]["ignored"]

    def pending_for(self, entity_id: str) -> dict[str, Any] | None:
        return next((p for p in self.pending if p["entity_id"] == entity_id), None)

    def issue(self, suggestion_id: str) -> ir.IssueEntry | None:
        return ir.async_get(self.hass).async_get_issue(
            DOMAIN, f"new_climate_{suggestion_id}"
        )

    def enable_repairs(self, value: bool = True) -> None:
        self.runtime.data["settings"]["general"]["new_device_repairs_issue"] = value

    async def flush_saves(self) -> None:
        """Assert a delayed save was requested, then write the Store now.

        HA's delayed write re-arms itself while the (mocked) loop clock has not advanced,
        so the persisted shape is checked through an immediate save of the same data.
        """
        assert self.saves > 0, "the manager did not schedule a Store save"
        await self.runtime.async_save_now()

    async def settle(self) -> None:
        """Let the 5 s debounce fire and everything run."""
        await self.hass.async_block_till_done()
        async_fire_time_changed(self.hass, dt_util.utcnow() + DEBOUNCE)
        await self.hass.async_block_till_done()


@pytest.fixture
async def env(
    hass: HomeAssistant, sim: SimHeating, heatwise_entry: MockConfigEntry
) -> AsyncIterator[Env]:
    """A started-later manager environment (call ``await env.manager.async_start()``).

    The entry's own manager (wired in ``async_setup_entry`` since p14) is stopped so the
    test's manager, with its injected room operations, is the only one listening.
    """
    await heatwise_entry.runtime_data.suggestions.async_stop()
    environment = Env(hass, sim, heatwise_entry)
    yield environment
    await environment.manager.async_stop()  # no lingering debounce timer


async def test_first_evaluation_creates_suggestions(env: Env) -> None:
    """FR-113, FR-114, FR-124: area -> new_room(area); no area -> new_room(null)."""
    living = await env.sim.async_create_area("Living room")
    in_area = await env.sim.async_add_zone("Living TRV", area_id=living)
    no_area = await env.sim.async_add_zone("Study TRV")

    await env.manager.async_start()  # full evaluation once HA has started

    a = env.pending_for(in_area.entity_id)
    n = env.pending_for(no_area.entity_id)
    assert a is not None and n is not None
    assert (a["kind"], a["area_id"], a["target_room_id"]) == ("new_room", living, None)
    assert (n["kind"], n["area_id"], n["target_room_id"]) == ("new_room", None, None)
    for p in (a, n):
        assert len(p["id"]) == 36 and p["id"] == p["id"].lower()  # random lowercase v4
        assert p["detected_at"].endswith("Z")
        assert p["issue_id"] is None  # new_device_repairs_issue is off by default
    assert env.changes >= 1  # the coordinator is told to push ``suggestions``


async def test_new_device_event_creates_suggestion_and_issue(env: Env) -> None:
    """FR-113, FR-116: a new climate entity -> suggestion (debounced) + Repairs issue."""
    env.enable_repairs()
    await env.manager.async_start()
    assert env.pending == []
    living = await env.sim.async_create_area("Living room")

    zone = await env.sim.async_add_zone("Living TRV", area_id=living)
    assert env.pending == []  # debounced, nothing yet
    await env.settle()

    p = env.pending_for(zone.entity_id)
    assert p is not None and p["area_id"] == living
    assert p["issue_id"] == f"new_climate_{p['id']}"
    issue = env.issue(p["id"])
    assert issue is not None
    assert issue.is_fixable is True
    assert issue.severity == ir.IssueSeverity.WARNING
    assert issue.translation_key == "new_climate_new_room"
    assert issue.is_persistent is False
    assert issue.data == {
        "suggestion_id": p["id"],
        "kind": "new_room",
        "entity_id": zone.entity_id,
        "area_id": living,
        "target_room_id": None,
    }
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["device"] == "Living TRV"
    assert issue.translation_placeholders["area"] == "Living room"


async def test_no_issue_when_setting_off(env: Env) -> None:
    """FR-116: the issue is raised only with ``new_device_repairs_issue``."""
    await env.manager.async_start()
    zone = await env.sim.async_add_zone("Study TRV")
    await env.settle()
    p = env.pending_for(zone.entity_id)
    assert p is not None
    assert env.issue(p["id"]) is None


async def test_add_to_room_when_a_room_has_the_area(env: Env) -> None:
    """FR-114, 04 Evaluation 2: first active room (room order) with the area is the target."""
    living = await env.sim.async_create_area("Living room")
    first = await env.sim.async_add_zone("First TRV", area_id=living)
    data = env.runtime.data
    second_room = add_room(
        data, "Living B", [first.entity_id], area_id=living, sort_order=5
    )
    first_room = add_room(
        data, "Living A", ["climate.other"], area_id=living, sort_order=1
    )
    new = await env.sim.async_add_zone("New TRV", area_id=living)
    await env.manager.async_start()

    p = env.pending_for(new.entity_id)
    assert p is not None
    assert p["kind"] == "add_to_room"
    assert p["target_room_id"] == first_room["id"] != second_room["id"]
    assert env.pending_for(first.entity_id) is None  # already a zone: not suggested


async def test_no_area_device_suggestion_defaults(env: Env) -> None:
    """FR-124: a no-area device -> new_room, area_id null, named after its device."""
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    assert p is not None and p["kind"] == "new_room" and p["area_id"] is None

    defaults = env.manager.async_defaults(p["id"])
    assert defaults["name"] == "Study TRV"
    assert [z["entity_id"] for z in defaults["zones"]] == [zone.entity_id]
    assert defaults["area_id"] is None
    assert "sensors" not in defaults  # sensors are found through areas

    listed = env.manager.async_list()["pending"][0]
    assert listed["entity_name"] == "Study TRV"
    assert listed["device_name"] == "Study TRV"
    assert listed["area_name"] is None  # null when area_id is null (04)


async def test_list_shape(env: Env) -> None:
    """04 suggestions/list: pending with entity, device and area names, ignored_count."""
    living = await env.sim.async_create_area("Living room")
    await env.sim.async_add_zone("Living TRV", area_id=living)
    await env.manager.async_start()
    result = env.manager.async_list()
    assert set(result) == {"pending", "ignored_count"}
    item = result["pending"][0]
    assert {
        "id",
        "entity_id",
        "area_id",
        "kind",
        "target_room_id",
        "detected_at",
    } <= set(item)
    assert item["area_name"] == "Living room"
    assert item["device_name"] == "Living TRV"
    assert result["ignored_count"] == 0


async def test_area_change_reevaluates_in_place(env: Env) -> None:
    """04 Lifecycle: the effective area changes -> same id, new area/kind/target; the
    issue is re-created; clearing the area does not withdraw it (FR-124)."""
    env.enable_repairs()
    living = await env.sim.async_create_area("Living room")
    kitchen = await env.sim.async_create_area("Kitchen")
    zone = await env.sim.async_add_zone("Study TRV")
    living_room = add_room(
        env.runtime.data, "Living", ["climate.other"], area_id=living
    )
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    assert p is not None and p["area_id"] is None
    suggestion_id = p["id"]
    assert env.issue(suggestion_id).translation_key == "new_climate_no_area"

    device_id = er.async_get(env.hass).async_get(zone.entity_id).device_id
    dr.async_get(env.hass).async_update_device(device_id, area_id=living)
    await env.settle()
    p = env.pending_for(zone.entity_id)
    assert p["id"] == suggestion_id
    assert (p["kind"], p["area_id"], p["target_room_id"]) == (
        "add_to_room",
        living,
        living_room["id"],
    )
    assert env.issue(suggestion_id).translation_key == "new_climate_add_to_room"
    assert env.issue(suggestion_id).translation_placeholders["room"] == "Living"

    dr.async_get(env.hass).async_update_device(device_id, area_id=kitchen)
    await env.settle()
    p = env.pending_for(zone.entity_id)
    assert (p["kind"], p["area_id"], p["target_room_id"]) == ("new_room", kitchen, None)

    dr.async_get(env.hass).async_update_device(device_id, area_id=None)
    await env.settle()
    p = env.pending_for(zone.entity_id)  # not withdrawn (FR-124)
    assert p["id"] == suggestion_id
    assert (p["kind"], p["area_id"]) == ("new_room", None)
    assert env.issue(suggestion_id).translation_key == "new_climate_no_area"


async def test_dismiss_forever_persists_and_blocks(
    env: Env, hass_storage: dict[str, Any]
) -> None:
    """FR-115, FR-116: dismiss -> ignored (persisted), issue deleted, not re-suggested."""
    env.enable_repairs()
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    issue_id = p["id"]
    assert env.issue(issue_id) is not None

    assert await env.manager.async_dismiss(issue_id) == {}  # forever is the default
    assert env.pending == []
    assert env.issue(issue_id) is None
    assert [(i["entity_id"], i["reason"]) for i in env.ignored] == [
        (zone.entity_id, "dismissed")
    ]
    assert env.manager.async_list()["ignored_count"] == 1

    await env.flush_saves()
    await env.hass.async_block_till_done()
    stored = hass_storage["heatwise"]["data"]["suggestions"]
    assert [i["entity_id"] for i in stored["ignored"]] == [zone.entity_id]
    assert stored["pending"] == []

    await env.manager.async_rescan()  # an ignored entity stays ignored
    assert env.pending == []


async def test_ignored_returns_when_effective_area_changes(env: Env) -> None:
    """FR-115: an ignored entity is suggested again if its effective area changes,
    including from no area."""
    zone = await env.sim.async_add_zone("Study TRV")
    living = await env.sim.async_create_area("Living room")
    await env.manager.async_start()
    await env.manager.async_dismiss(env.pending_for(zone.entity_id)["id"])
    assert env.ignored

    device_id = er.async_get(env.hass).async_get(zone.entity_id).device_id
    dr.async_get(env.hass).async_update_device(device_id, area_id=living)
    await env.settle()

    assert env.ignored == []
    p = env.pending_for(zone.entity_id)
    assert p is not None and p["area_id"] == living


async def test_child_device_area_change_reaches_ignored_entity(
    hass: HomeAssistant, env: Env
) -> None:
    """FR-115 with HA 2026.11 child devices: a parent's area change affects the children."""
    living = await env.sim.async_create_area("Living room")
    cfg = MockConfigEntry(domain="heatwise_testsim", title="helpers")
    cfg.add_to_hass(hass)
    devices = dr.async_get(hass)
    parent = devices.async_get_or_create(
        config_entry_id=cfg.entry_id, identifiers={("x", "parent")}, name="Parent"
    )
    child = devices.async_get_or_create_child(
        config_entry_id=cfg.entry_id,
        identifiers={("x", "child")},
        name="Child TRV",
        parent_device_id=parent.id,
    )
    entity_id = (
        er.async_get(hass)
        .async_get_or_create(
            "climate",
            "heatwise_testsim",
            "child-trv",
            device_id=child.id,
            config_entry=cfg,
            suggested_object_id="child_trv",
        )
        .entity_id
    )
    await env.manager.async_start()
    p = env.pending_for(entity_id)
    assert p is not None and p["area_id"] is None
    await env.manager.async_dismiss(p["id"])

    devices.async_update_device(parent.id, area_id=living)
    await env.settle()

    p = env.pending_for(entity_id)
    assert p is not None and p["area_id"] == living
    assert env.ignored == []


async def test_dismiss_once_removes_without_ignoring(env: Env) -> None:
    """04 dismiss ``forever=false``: removed, not ignored; back on an area change or rescan."""
    zone = await env.sim.async_add_zone("Study TRV")
    living = await env.sim.async_create_area("Living room")
    await env.manager.async_start()
    await env.manager.async_dismiss(
        env.pending_for(zone.entity_id)["id"], forever=False
    )
    assert env.pending == [] and env.ignored == []

    await env.settle()  # no event: stays away
    assert env.pending == []

    device_id = er.async_get(env.hass).async_get(zone.entity_id).device_id
    dr.async_get(env.hass).async_update_device(device_id, area_id=living)
    await env.settle()
    assert env.pending_for(zone.entity_id) is not None  # area changed: may reappear

    await env.manager.async_dismiss(
        env.pending_for(zone.entity_id)["id"], forever=False
    )
    result = await env.manager.async_rescan()  # explicit rescan re-offers it
    assert [p["entity_id"] for p in result["pending"]] == [zone.entity_id]


async def test_accept_new_room_calls_injected_create(env: Env) -> None:
    """FR-114: accept a new_room suggestion -> injected create_room with the defaults."""
    env.enable_repairs()
    living = await env.sim.async_create_area("Living room")
    zone = await env.sim.async_add_zone("Living TRV", area_id=living)
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    before = env.changes

    result = await env.manager.async_accept(p["id"])

    assert len(env.rooms.created) == 1
    params = env.rooms.created[0]
    assert params["name"] == "Living room"  # the area name
    assert params["zones"] == [{"entity_id": zone.entity_id, "profile": "generic"}]
    assert params["area_id"] == living
    assert params["sensors"] == {
        "temperature": None,
        "humidity": None,
        "window_contacts": [],
    }
    assert params["from_suggestion_id"] == p["id"]
    assert result["room"]["name"] == "Living room"
    assert env.pending == []
    assert env.issue(p["id"]) is None
    assert env.changes > before
    assert env.rooms.updated == []


async def test_accept_with_create_parameters_override(env: Env) -> None:
    """04 accept ``room?``: create parameters override the defaults (name, ...)."""
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)

    await env.manager.async_accept(p["id"], room={"name": "Study", "away_temp": 15.0})

    params = env.rooms.created[0]
    assert params["name"] == "Study"
    assert params["away_temp"] == 15.0
    assert params["zones"][0]["entity_id"] == zone.entity_id
    assert params["area_id"] is None


async def test_accept_add_to_room_calls_injected_update(env: Env) -> None:
    """FR-114: accept an add_to_room suggestion -> update_room with zones + the entity."""
    living = await env.sim.async_create_area("Living room")
    old = await env.sim.async_add_zone("Old TRV", area_id=living)
    room = add_room(env.runtime.data, "Living", [old.entity_id], area_id=living)
    new = await env.sim.async_add_zone("New TRV", area_id=living)
    await env.manager.async_start()
    p = env.pending_for(new.entity_id)
    assert p["kind"] == "add_to_room"

    result = await env.manager.async_accept(p["id"])

    assert env.rooms.created == []
    assert len(env.rooms.updated) == 1
    room_id, changes = env.rooms.updated[0]
    assert room_id == room["id"]
    assert [z["entity_id"] for z in changes["zones"]] == [old.entity_id, new.entity_id]
    assert result["room"]["id"] == room["id"]
    assert env.pending == []


async def test_accept_into_another_room(env: Env) -> None:
    """04 accept ``room_id``: the admin may add the entity to any room."""
    zone = await env.sim.async_add_zone("Study TRV")
    other = add_room(env.runtime.data, "Office", ["climate.other"])
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)

    await env.manager.async_accept(p["id"], room_id=other["id"])

    assert env.rooms.created == []
    assert env.rooms.updated[0][0] == other["id"]


async def test_accept_unknown_room_and_room_errors(env: Env) -> None:
    """Room errors propagate and keep the suggestion pending."""
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)

    with pytest.raises(SuggestionError) as err:
        await env.manager.async_accept(p["id"], room_id="missing")
    assert err.value.code == "room_not_found"

    env.rooms.fail_with = ValueError("zone_in_use")
    with pytest.raises(ValueError, match="zone_in_use"):
        await env.manager.async_accept(p["id"])
    assert env.pending_for(zone.entity_id) is not None


async def test_unknown_suggestion_ids(env: Env) -> None:
    """04: ``suggestion_not_found`` for accept, dismiss and defaults."""
    await env.manager.async_start()
    for call in (
        env.manager.async_accept("x"),
        env.manager.async_dismiss("x"),
    ):
        with pytest.raises(SuggestionError) as err:
            await call
        assert err.value.code == "suggestion_not_found"
    with pytest.raises(SuggestionError):
        env.manager.async_defaults("x")


async def test_suggestion_withdrawn_when_entity_becomes_a_zone(env: Env) -> None:
    """04 lifecycle: assigned to a room -> withdrawn (and its issue deleted)."""
    env.enable_repairs()
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    add_room(env.runtime.data, "Study", [zone.entity_id])

    await env.manager.async_rescan()

    assert env.pending == []
    assert env.issue(p["id"]) is None


async def test_withdrawn_when_disabled_or_removed(env: Env) -> None:
    """04 lifecycle: disabled -> withdrawn; removed -> withdrawn and ignore forgotten."""
    env.enable_repairs()
    a = await env.sim.async_add_zone("A TRV")
    b = await env.sim.async_add_zone("B TRV")
    await env.manager.async_start()
    pa, pb = env.pending_for(a.entity_id), env.pending_for(b.entity_id)

    registry = er.async_get(env.hass)
    registry.async_update_entity(a.entity_id, disabled_by=er.RegistryEntryDisabler.USER)
    await env.settle()
    assert env.pending_for(a.entity_id) is None
    assert env.issue(pa["id"]) is None

    await env.manager.async_dismiss(pb["id"])
    registry.async_remove(b.entity_id)
    await env.hass.async_block_till_done()
    assert env.ignored == []

    registry.async_remove(a.entity_id)  # removal of a disabled entity: nothing to do
    await env.hass.async_block_till_done()
    assert env.pending == []


async def test_rename_rewrites_every_reference(
    env: Env, hass_storage: dict[str, Any]
) -> None:
    """FR-117: rooms (zones, primary, sensors), zone_state, overrides, suggestions."""
    data = env.runtime.data
    zone = await env.sim.async_add_zone("Room TRV")
    other = await env.sim.async_add_zone("Study TRV")
    room = add_room(
        data,
        "Room",
        [zone.entity_id],
        primary_zone=zone.entity_id,
        sensors={
            "temperature": zone.entity_id,  # unusual but exercises the rewrite
            "humidity": None,
            "window_contacts": [zone.entity_id],
        },
    )
    data["zone_state"][zone.entity_id] = {
        "room_id": room["id"],
        "last_cmd": None,
        "last_write_ok_at": None,
        "last_verified_at": None,
        "lease_due_at": None,
        "dirty": False,
        "consecutive_failures": 0,
    }
    data["overrides"][room["id"]] = {
        "room_id": room["id"],
        "source": "external",
        "sub_source": "device",
        "target": 21.0,
        "end": {"type": "until_resumed", "ends_at": None},
        "created_at": "2026-11-22T12:00:00Z",
        "created_by_user_id": None,
        "context_id": None,
        "origin_zone": zone.entity_id,
        "suppresses_window_episode": False,
    }
    await env.manager.async_start()
    pending = env.pending_for(other.entity_id)
    assert pending is not None
    env.ignored.append(
        {
            "entity_id": "climate.gone",
            "reason": "dismissed",
            "ignored_at": "2026-11-22T12:00:00Z",
        }
    )
    old = zone.entity_id
    other_old = other.entity_id

    er.async_get(env.hass).async_update_entity(
        other_old, new_entity_id="climate.study_new"
    )
    er.async_get(env.hass).async_update_entity(old, new_entity_id="climate.room_new")
    await env.hass.async_block_till_done()

    assert env.renames == [
        (other_old, "climate.study_new"),
        (old, "climate.room_new"),
    ]
    assert data["rooms"][room["id"]]["zones"][0]["entity_id"] == "climate.room_new"
    assert data["rooms"][room["id"]]["primary_zone"] == "climate.room_new"
    sensors = data["rooms"][room["id"]]["sensors"]
    assert sensors["temperature"] == "climate.room_new"
    assert sensors["window_contacts"] == ["climate.room_new"]
    assert "climate.room_new" in data["zone_state"] and old not in data["zone_state"]
    assert data["overrides"][room["id"]]["origin_zone"] == "climate.room_new"
    assert pending["entity_id"] == "climate.study_new"  # id kept, entity rewritten

    await env.flush_saves()
    await env.hass.async_block_till_done()
    stored = hass_storage["heatwise"]["data"]
    assert (
        stored["rooms"][room["id"]]["zones"][0]["entity_id"] == "climate.room_new"
    )  # delayed save


async def test_rename_of_ignored_entity(env: Env) -> None:
    """FR-117: ignored entries follow a rename."""
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    await env.manager.async_dismiss(env.pending_for(zone.entity_id)["id"])
    er.async_get(env.hass).async_update_entity(
        zone.entity_id, new_entity_id="climate.renamed"
    )
    await env.hass.async_block_till_done()
    assert [i["entity_id"] for i in env.ignored] == ["climate.renamed"]


async def test_zone_removal_raises_zone_missing_and_recreation_clears(env: Env) -> None:
    """FR-118: removed zone -> reference kept + zone_missing_<room_id>; re-created -> cleared."""
    zone = await env.sim.async_add_zone("Room TRV")
    room = add_room(env.runtime.data, "Room", [zone.entity_id])
    await env.manager.async_start()
    issues = ir.async_get(env.hass)
    issue_key = (DOMAIN, f"zone_missing_{room['id']}")
    assert issues.async_get_issue(*issue_key) is None

    registry = er.async_get(env.hass)
    unique_id = registry.async_get(zone.entity_id).unique_id
    registry.async_remove(zone.entity_id)
    await env.hass.async_block_till_done()

    assert (
        env.runtime.data["rooms"][room["id"]]["zones"][0]["entity_id"] == zone.entity_id
    )
    issue = issues.async_get_issue(*issue_key)
    assert issue is not None
    assert issue.severity == ir.IssueSeverity.ERROR and issue.is_fixable
    assert issue.translation_placeholders == {
        "room": "Room",
        "entities": zone.entity_id,
    }
    assert issue.data == {"room_id": room["id"]}

    registry.async_get_or_create(
        "climate",
        "heatwise_testsim",
        unique_id,
        suggested_object_id=zone.entity_id.split(".")[1],
    )
    await env.hass.async_block_till_done()
    assert issues.async_get_issue(*issue_key) is None


async def test_rescan_evaluates_now_and_returns_pending(env: Env) -> None:
    """04 rescan: immediate (no debounce), returns ``{pending}``."""
    await env.manager.async_start()
    zone = await env.sim.async_add_zone("Study TRV")
    assert env.pending == []

    result = await env.manager.async_rescan()

    assert set(result) == {"pending"}
    assert [p["entity_id"] for p in result["pending"]] == [zone.entity_id]
    assert result["pending"][0]["device_name"] == "Study TRV"


async def test_rescan_syncs_issues_with_the_setting(env: Env) -> None:
    """FR-116 / 04 Repairs: issues are (re)created at start and follow the setting."""
    zone = await env.sim.async_add_zone("Study TRV")
    await env.manager.async_start()
    p = env.pending_for(zone.entity_id)
    assert env.issue(p["id"]) is None

    env.enable_repairs()
    await env.manager.async_rescan()
    assert env.issue(p["id"]) is not None
    assert env.pending_for(zone.entity_id)["issue_id"] == f"new_climate_{p['id']}"

    env.enable_repairs(False)
    await env.manager.async_rescan()
    assert env.issue(p["id"]) is None
    assert env.pending_for(zone.entity_id)["issue_id"] is None


async def test_rescan_areas_import(env: Env) -> None:
    """04 rescan ``areas_import``: one new_room suggestion per candidate area."""
    living = await env.sim.async_create_area("Living room")
    bed = await env.sim.async_create_area("Bedroom")
    taken = await env.sim.async_create_area("Taken")
    l1 = await env.sim.async_add_zone("Living A", area_id=living)
    l2 = await env.sim.async_add_zone("Living B", area_id=living)
    b1 = await env.sim.async_add_zone("Bed A", area_id=bed)
    t1 = await env.sim.async_add_zone("Taken A", area_id=taken)
    add_room(env.runtime.data, "Taken", ["climate.other"], area_id=taken)
    # as after a partial first import: all three were ignored as not imported
    for z in (l1, l2, b1):
        env.ignored.append(
            {
                "entity_id": z.entity_id,
                "reason": "not_imported",
                "ignored_at": "2026-11-22T12:00:00Z",
            }
        )
    await env.manager.async_start()
    assert env.pending_for(t1.entity_id)["kind"] == "add_to_room"
    assert env.pending_for(l1.entity_id) is None  # ignored

    result = await env.manager.async_rescan(areas_import=True)

    by_entity = {p["entity_id"]: p for p in result["pending"]}
    assert set(by_entity) == {l1.entity_id, b1.entity_id, t1.entity_id}  # one per area
    assert by_entity[l1.entity_id]["kind"] == "new_room"
    assert by_entity[l1.entity_id]["area_id"] == living
    assert by_entity[b1.entity_id]["area_id"] == bed
    assert env.ignored == []  # not_imported ignores of the area are lifted

    defaults = env.manager.async_defaults(by_entity[l1.entity_id]["id"])
    assert defaults["name"] == "Living room"
    assert [z["entity_id"] for z in defaults["zones"]] == [l1.entity_id, l2.entity_id]

    await env.manager.async_accept(by_entity[l1.entity_id]["id"])
    assert [z["entity_id"] for z in env.rooms.created[0]["zones"]] == [
        l1.entity_id,
        l2.entity_id,
    ]
    assert env.pending_for(l2.entity_id) is None  # folded: no own suggestion


async def test_stop_ends_listening(env: Env) -> None:
    """``async_stop`` removes the listeners and the debounce timer."""
    await env.manager.async_start()
    await env.manager.async_stop()
    await env.sim.async_add_zone("Study TRV")
    await env.settle()
    assert env.pending == []
