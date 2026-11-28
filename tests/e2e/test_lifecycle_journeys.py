"""MVP lifecycle journeys end to end: restart, leases, rooms, suggestions, backup, settings.

Requirements: FR-213 (overrides survive restarts, an ended one is discarded), FR-231..FR-235
(startup reconciliation, RM-1), FR-227/FR-228/NFR-201 (lease renewals), FR-113/FR-114/
FR-115/FR-124 (suggestions), FR-125 (room split), FR-110/FR-111/NFR-102 (soft delete and
restore keep the unique ids), FR-801..FR-803 (export, import), FR-011/FR-012 (settings),
FR-815 (UI version guard), FR-817/NFR-013 (version endpoint), FR-501 (static UI) and
FR-006..FR-010 (config flow with area import).
"""

from __future__ import annotations

from datetime import timedelta
import itertools
import json
from pathlib import Path
from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest

from custom_components.heatwise import http as heatwise_http
from custom_components.heatwise.const import (
    CONF_IMPORT_AREA_IDS,
    DOMAIN,
    ZoneProfile,
)
from tests.harness import SimHeating, stub_heatwise_dependencies
from tests.harness.coordinator import RunningEnv

# --- restart and startup reconciliation ---------------------------------------------------


async def _down_for(e: Any, **delta: float) -> None:
    """Unload the entry, let ``delta`` pass while HA is "down", set it up again."""
    env: RunningEnv = e.env
    env.data["settings"]["writes"]["spacing_ms"] = 100  # the Store validates >= 100
    assert await env.unload()
    env.freezer.tick(timedelta(**delta))
    assert await env.hass.config_entries.async_setup(env.entry.entry_id)
    await env.hass.async_block_till_done()
    env.data["settings"]["writes"]["spacing_ms"] = 0
    await env.settle()


async def test_restart_keeps_an_override_and_discards_one_that_ended_while_down(
    start,
) -> None:
    """FR-213/FR-235: persisted overrides survive; an ended one is gone before reconcile;
    the zone that still holds its last command gets the missed target (RM-1)."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    living, bedroom = e.rid(), e.rid("Bedroom")
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=living,
        target=24.0,
        end={"type": "until_resumed"},
    )
    await e.user.ok(
        "heatwise/rooms/override/set",
        room_id=bedroom,
        target=19.0,
        end={"type": "fixed_duration", "duration_min": 30},
    )
    await e.env.advance(seconds=30)
    assert e.env.zone("Bedroom").target == 19.0
    e.env.sim.clear_calls()

    await _down_for(e, minutes=45)  # 10:45: the Bedroom override ended at ~10:30

    rooms = {r["name"]: r for r in (await e.state())["rooms"]}
    assert rooms["Living room"]["override"]["target"] == 24.0  # kept, still in sync
    assert rooms["Bedroom"]["override"] is None  # ended while down: discarded
    assert e.env.zone("Living room").calls == []  # nothing to write for Living room
    assert e.env.zone("Bedroom").target == 21.0  # RM-1: the 10:15 block, written
    assert rooms["Bedroom"]["reason"] == "schedule"


@pytest.mark.parametrize("reconcile_missed", [True, False])
async def test_startup_mismatch_is_written_or_overridden_per_the_setting(
    start, reconcile_missed
) -> None:
    """FR-235/FR-232: a block missed while down is written (default) or, with
    ``detection.reconcile_missed_transitions`` off, kept as "found on device"."""
    e = await start()
    await e.settings(
        detection={"reconcile_missed_transitions": reconcile_missed},
    )
    zone = e.env.zone()
    e.env.sim.clear_calls()
    await _down_for(e, minutes=30)  # the 10:15 boundary (20 -> 21) passes while down
    room = await e.room()
    if reconcile_missed:
        assert room["override"] is None and zone.target == 21.0
        assert [c.data["temperature"] for c in zone.calls_of("set_temperature")] == [
            21.0
        ]
    else:
        assert room["override"]["source"] == "reconciled"
        assert room["override"]["target"] == 20.0 and zone.calls == []


async def test_nothing_is_written_to_a_room_before_it_is_reconciled(start) -> None:
    """FR-233: a command received during reconciliation is stored and applied after it."""
    e = await start(settle=False)  # ``start`` already advanced 5 s: still settling
    zone, rid = e.env.zone(), e.rid()
    assert not e.env.reconciler.is_reconciled(rid)
    await e.user.ok("heatwise/rooms/override/set", room_id=rid, target=22.5)
    assert zone.calls == []  # stored, not written
    await e.env.settle()
    assert zone.target == 22.5
    assert (await e.room())["override"]["target"] == 22.5


# --- leases -----------------------------------------------------------------------------


async def test_lease_renewals_keep_every_tado_zone_alive_for_hours(start) -> None:
    """FR-227/FR-228/NFR-201: each zone is re-sent at ``interval_min`` - jitter, heat first,
    never a tighter loop; renewals never become overrides.

    Simulated zones only: whether a same-value re-send really renews Tado's timer is the
    hardware question HV-02/HV-03 (see TRACEABILITY.md).
    """
    e = await start(profile="tado_homekit", rooms=(("Living room", 2), ("Bedroom", 1)))
    zones = [z for name in ("Living room", "Bedroom") for z in e.env.zones[name]]
    await e.env.advance(minutes=1)
    for _ in range(40):  # 10 hours in 15 minute steps
        await e.env.advance(minutes=15)
        assert all(r["override"] is None for r in (await e.state())["rooms"])
    for zone in zones:
        sets = zone.calls_of("set_temperature")
        times = [c.at for c in sets]
        assert len(times) >= 6, zone.entity_id  # 10 h at ~85-90 min plus block changes
        gaps = [(b - a).total_seconds() / 60 for a, b in itertools.pairwise(times)]
        assert max(gaps) <= 90.5, (zone.entity_id, gaps)  # never lets the lease lapse
        modes = zone.calls_of("set_hvac_mode")
        assert len(modes) == len(sets)  # heat first, every time (FR-236)
    renewal_gaps = [
        (b.at - a.at).total_seconds() / 60
        for z in zones
        for a, b in zip(
            z.calls_of("set_temperature"),
            z.calls_of("set_temperature")[1:],
            strict=False,
        )
    ]
    assert min(renewal_gaps) > 5  # never a tight loop (NFR-201)
    dues = {
        z["lease_due_at"]
        for name in ("Living room", "Bedroom")
        for z in (await e.room(name))["zones"]
    }
    assert None not in dues and len(dues) > 1  # next renewal planned, jitter spreads


async def test_changing_the_lease_interval_replans_the_renewals(start) -> None:
    """NFR-101/FR-011: a settings change applies at runtime (no reload)."""
    e = await start(profile="tado_homekit")
    zone = e.env.zone()
    await e.env.advance(minutes=2)
    await e.settings(lease={"interval_min": 60, "jitter_min": 0})
    e.env.sim.clear_calls()
    await e.env.advance(minutes=65)
    await e.env.advance(seconds=1)  # the 100 ms call spacing of the settings save
    assert len(zone.calls_of("set_temperature")) >= 1  # renewed at ~60 min, not 90
    error = await e.settings(error=True, lease={"interval_min": 119, "timer_min": 120})
    assert error["code"] == "invalid_setting"  # FR-229: interval <= timer - 20


# --- rooms ------------------------------------------------------------------------------


async def test_new_thermostat_becomes_a_suggestion_and_is_accepted(start, sim) -> None:
    """FR-113/FR-124/FR-115: a thermostat without area -> new_room suggestion -> accept."""
    e = await start()
    assert (await e.state())["pending_suggestions"] == 0
    loft = await sim.async_add_zone("Loft TRV", initial_target=18.0)
    await e.env.advance(seconds=30)  # the suggestion manager debounces registry events
    listed = await e.admin.ok("heatwise/suggestions/list")
    assert [p["entity_id"] for p in listed["pending"]] == [loft.entity_id]
    assert listed["pending"][0]["kind"] == "new_room"
    assert listed["pending"][0]["area_id"] is None  # FR-124
    assert (await e.state())["pending_suggestions"] == 1
    assert (await e.user.err("heatwise/suggestions/list"))["code"] == "unauthorized"

    accepted = await e.admin.ok(
        "heatwise/suggestions/accept",
        suggestion_id=listed["pending"][0]["id"],
        room={"name": "Loft"},
    )
    assert accepted["room"]["zones"][0]["entity_id"] == loft.entity_id
    await e.env.advance(seconds=30)
    room = await e.room("Loft")
    assert room["zones"][0]["entity_id"] == loft.entity_id
    # Reconciled before any write: the zone at 18.0 (not 20.0) is "found on device".
    assert loft.calls == [] and room["override"]["source"] == "reconciled"
    assert (await e.admin.ok("heatwise/suggestions/list"))["pending"] == []
    assert (await e.state())["pending_suggestions"] == 0


async def test_a_thermostat_in_a_rooms_area_is_suggested_for_that_room(
    start, sim
) -> None:
    """FR-114: an entity whose area matches an active room is an add_to_room suggestion."""
    e = await start()
    area = await sim.async_create_area("Study")
    first = await sim.async_add_zone("Study TRV 1", area_id=area)
    created = await e.admin.ok(
        "heatwise/rooms/create",
        name="Study",
        zones=[first.entity_id],
        area_id=area,
    )
    second = await sim.async_add_zone("Study TRV 2", area_id=area)
    await e.env.advance(seconds=30)
    pending = (await e.admin.ok("heatwise/suggestions/list"))["pending"]
    assert [(p["entity_id"], p["kind"]) for p in pending] == [
        (second.entity_id, "add_to_room")
    ]
    assert pending[0]["target_room_id"] == created["room"]["id"]
    result = await e.admin.ok(
        "heatwise/suggestions/accept", suggestion_id=pending[0]["id"]
    )
    assert {z["entity_id"] for z in result["room"]["zones"]} == {
        first.entity_id,
        second.entity_id,
    }


async def test_a_room_can_be_split_with_update_and_create(start) -> None:
    """FR-125: update frees the zone, create takes it with a copy of the schedule/policy;
    nothing is written to the moved zone except through reconciliation."""
    e = await start(rooms=(("Living room", 2),))
    living = e.rid()
    first, second = e.env.zones["Living room"]
    schedule = (await e.admin.ok("heatwise/schedules/get", room_id=living))["schedule"]
    room = (await e.admin.ok("heatwise/rooms/get", room_id=living))["room"]
    policy = {"type": "fixed_duration", "duration_min": 90}
    await e.admin.ok(
        "heatwise/rooms/update",
        room_id=living,
        expected_revision=room["revision"],
        zones=[{"entity_id": first.entity_id, "profile": "generic"}],
        override_policy=policy,
    )
    created = await e.admin.ok(
        "heatwise/rooms/create",
        name="Study",
        zones=[{"entity_id": second.entity_id, "profile": "generic"}],
        schedule=schedule["days"],
        override_policy=policy,
    )
    await e.env.advance(seconds=30)
    rooms = {r["name"]: r for r in (await e.state())["rooms"]}
    assert [z["entity_id"] for z in rooms["Living room"]["zones"]] == [first.entity_id]
    assert [z["entity_id"] for z in rooms["Study"]["zones"]] == [second.entity_id]
    new_schedule = (
        await e.admin.ok("heatwise/schedules/get", room_id=created["room"]["id"])
    )["schedule"]
    assert new_schedule["days"] == schedule["days"]  # copy of the source schedule
    assert created["room"]["override_policy"] == policy
    assert first.calls == [] and second.calls == []  # in sync: no write at all
    assert rooms["Study"]["effective_target"] == 20.0


async def test_soft_delete_and_restore_keep_the_unique_ids_and_write_nothing(
    start,
) -> None:
    """FR-110/FR-111/NFR-102: entities leave on delete and return with the same ids."""
    e = await start(rooms=(("Living room", 1), ("Bedroom", 1)))
    rid = e.rid("Bedroom")
    registry = er.async_get(e.hass)
    mapping = e.env.coordinator.builder.entity_map(rid)
    entity_ids = {k: v for k, v in mapping.items() if v}
    unique_ids = {k: registry.async_get(v).unique_id for k, v in entity_ids.items()}
    with_state = {k for k, v in entity_ids.items() if e.hass.states.get(v)}
    assert "climate" in with_state
    assert entity_ids and all(rid in u for u in unique_ids.values())  # NFR-102
    zone = e.env.zone("Bedroom")
    e.env.sim.clear_calls()

    await e.admin.ok("heatwise/rooms/delete", room_id=rid)
    await e.env.advance(seconds=5)
    assert all(e.hass.states.get(v) is None for v in entity_ids.values())
    assert rid not in [r["room_id"] for r in (await e.state())["rooms"]]
    await e.env.advance(hours=3)
    assert zone.calls == []  # an archived room is never written (FR-110)

    restored = await e.admin.ok("heatwise/rooms/restore", room_id=rid)
    assert restored["dropped_zones"] == []
    await e.env.advance(seconds=30)
    again = e.env.coordinator.builder.entity_map(rid)
    assert {k: v for k, v in again.items() if v} == entity_ids
    for key, entity_id in entity_ids.items():
        assert (e.hass.states.get(entity_id) is not None) == (key in with_state)
        assert registry.async_get(entity_id).unique_id == unique_ids[key]
    # Reconciled before writing: the zone still holds 20.0 (the 3 h old command), the
    # schedule has moved on to 18.0/21.0 -> found-on-device override, still no write.
    assert (await e.room("Bedroom"))["override"]["source"] == "reconciled"
    assert zone.calls == []


# --- backup -----------------------------------------------------------------------------


async def test_export_then_import_replace_on_a_fresh_instance(start) -> None:
    """FR-801..FR-803: export, start from an empty Store, import (replace) -> same rooms,
    same ids and schedules, reconciled, nothing written to zones."""
    e = await start(rooms=(("Living room", 2), ("Bedroom", 1)))
    living = e.rid()
    await e.settings(general={"boost_temp": 23.5})
    document = await e.admin.ok("heatwise/export")
    assert document["format"] == "heatwise-export" and "devices" not in document
    before = {r["id"]: r for r in document["rooms"].values()}
    e.env.sim.clear_calls()

    # A fresh instance: the Store is gone, the zones still exist in HA.
    e.env.data["settings"]["writes"]["spacing_ms"] = 100
    assert await e.env.unload()
    e.env.hass_storage.pop("heatwise")
    assert await e.hass.config_entries.async_setup(e.env.entry.entry_id)
    await e.hass.async_block_till_done()
    assert (await e.state())["rooms"] == []

    dry = await e.admin.ok("heatwise/import", document=document, mode="replace")
    assert dry["summary"]["rooms_added"] == 2  # the dry run is the default
    assert (await e.state())["rooms"] == []
    real = await e.admin.ok(
        "heatwise/import", document=document, mode="replace", dry_run=False
    )
    assert real["summary"]["rooms_added"] == 2
    await e.env.advance(seconds=30)
    again = await e.admin.ok("heatwise/export")
    assert {r["id"] for r in again["rooms"].values()} == set(before)
    assert living in again["rooms"]  # the UUID identity survives (FR-103)
    assert again["settings"]["general"]["boost_temp"] == 23.5
    assert {s["room_id"]: s["days"] for s in again["schedules"].values()} == {
        s["room_id"]: s["days"] for s in document["schedules"].values()
    }
    assert [r["name"] for r in (await e.state())["rooms"]] == [
        "Living room",
        "Bedroom",
    ]
    assert all(z.calls == [] for zs in e.env.zones.values() for z in zs)
    assert (await e.user.err("heatwise/export"))["code"] == "unauthorized"


# --- settings --------------------------------------------------------------------------


async def test_settings_changes_take_effect_without_a_reload(start) -> None:
    """FR-011/FR-012/NFR-101: boost temperature and duration apply to the next boost."""
    e = await start()
    zone, rid = e.env.zone(), e.rid()
    result = await e.settings(general={"boost_temp": 23.0, "boost_duration_min": 15})
    assert result["settings"]["general"]["boost_temp"] == 23.0
    await e.user.ok("heatwise/rooms/boost/start", room_id=rid)
    await e.env.advance(seconds=1)
    assert zone.target == 23.0
    await e.env.advance(minutes=14)
    assert (await e.room())["reason"] == "boost"
    await e.env.advance(minutes=2)
    assert (await e.room())["reason"] == "schedule" and zone.target == 21.0
    bad = await e.settings(error=True, general={"boost_temp": 99})
    assert bad["code"] == "invalid_setting" and bad["data"]["violations"]
    assert (await e.user.err("heatwise/settings/set", general={}))["code"] == (
        "unauthorized"
    )
    assert (await e.admin.ok("heatwise/settings/get"))["settings"]["general"][
        "boost_temp"
    ] == 23.0  # the rejected update changed nothing


async def test_a_global_mode_and_override_survive_a_settings_save(start) -> None:
    """The settings save is partial: other groups and runtime state stay untouched."""
    e = await start()
    await e.user.ok("heatwise/rooms/override/set", room_id=e.rid(), target=22.0)
    await e.settings(detection={"debounce_s": 5})
    room = await e.room()
    assert room["override"]["target"] == 22.0
    assert (await e.admin.ok("heatwise/settings/get"))["settings"]["detection"][
        "debounce_s"
    ] == 5


# --- subscription, version guard, HTTP -----------------------------------------------------


async def test_subscribe_guards_the_ui_version_then_streams_events(start) -> None:
    """FR-815: a UI of another version is refused; a matching one gets snapshot + deltas."""
    e = await start()
    version = (await e.admin.ok("heatwise/info"))["integration_version"]
    error = await e.admin.err("heatwise/subscribe", ui_version="0.0.1")
    assert error["code"] == "ui_version_mismatch"
    assert error["data"] == {"integration_version": version, "ui_version": "0.0.1"}
    assert e.admin.events == []  # nothing is delivered after a refusal

    await e.admin.ok("heatwise/subscribe", ui_version=version)
    first = await e.admin.sync()
    assert [ev["type"] for ev in first] == ["snapshot"]
    assert first[0]["data"]["rooms"][0]["name"] == "Living room"
    await e.user.ok("heatwise/rooms/override/set", room_id=e.rid(), target=22.0)
    await e.env.advance(seconds=3)
    deltas = await e.admin.sync()
    room_states = [ev["data"] for ev in deltas if ev["type"] == "room_state"]
    assert room_states and room_states[-1]["override"]["target"] == 22.0


@pytest.fixture
def built_ui(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temporary built UI (``www/``) served by the integration's HTTP registration."""
    root = tmp_path / "www"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><app-root></app-root>")
    (root / "sw.js").write_text("self.addEventListener('install', () => {});")
    (root / "manifest.webmanifest").write_text('{"name": "Heatwise"}')
    (root / "assets" / "main-ABC123.js").write_text("console.log(1);")
    monkeypatch.setattr(heatwise_http, "default_www_dir", lambda: root)
    return root


async def test_version_endpoint_and_spa_serving(
    start, built_ui: Path, hass_client_no_auth: Any
) -> None:
    """FR-817/NFR-013/FR-501: the version endpoint needs no auth and matches ``info``;
    ``/heatwise/`` serves the built shell, deep links fall back to it, assets are cached."""
    e = await start()
    client = await hass_client_no_auth()
    response = await client.get("/api/heatwise/version")
    assert response.status == 200
    body = await response.json()
    info = await e.admin.ok("heatwise/info")
    assert body["integration_version"] == info["integration_version"]
    assert body["api_version"] == info["api_version"]
    assert set(body) <= {"integration_version", "api_version", "min_client_api_version"}
    assert response.headers["Cache-Control"] == "no-store"

    shell = await client.get("/heatwise/")
    assert shell.status == 200 and "<app-root>" in await shell.text()
    assert "Content-Security-Policy" in shell.headers
    deep = await client.get("/heatwise/rooms/abc")
    assert deep.status == 200 and "<app-root>" in await deep.text()
    asset = await client.get("/heatwise/assets/main-ABC123.js")
    assert asset.status == 200
    assert "max-age=" in asset.headers.get("Cache-Control", "")
    missing = await client.get("/heatwise/assets/nope.js")
    assert missing.status == 404  # a missing file is never the shell
    manifest = json.loads(
        await (await client.get("/heatwise/manifest.webmanifest")).text()
    )
    assert manifest["name"] == "Heatwise"


# --- config flow ------------------------------------------------------------------------


async def test_config_flow_with_area_import_sets_up_rooms_that_control_zones(
    hass, sim: SimHeating, hass_ws_client: Any, freezer
) -> None:
    """FR-005..FR-010/FR-123: the wizard's one Submit creates a room per area; the rooms
    appear through the WebSocket API and are reconciled (zones in sync: no write)."""
    living = await sim.async_create_area("Living room")
    bedroom = await sim.async_create_area("Bedroom")
    left = await sim.async_add_zone("Living TRV left", area_id=living)
    right = await sim.async_add_zone("Living TRV right", area_id=living)
    bed = await sim.async_add_zone("Bedroom TRV", area_id=bedroom)
    stub_heatwise_dependencies(hass)
    hass.config.components.difference_update({"http", "websocket_api"})
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "websocket_api", {})

    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": "user"}
    )
    assert result["step_id"] == "user"
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["step_id"] == "import_areas"
    ((marker, _),) = result["data_schema"].schema.items()
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_IMPORT_AREA_IDS: list(marker.default())}
    )
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    entry = result["result"]
    assert entry.state is ConfigEntryState.LOADED
    second = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": "user"}
    )
    assert second["type"] is FlowResultType.ABORT
    assert second["reason"] == "single_instance_allowed"  # FR-005

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "heatwise/rooms/list"})
    listed = (await client.receive_json())["result"]
    rooms = {r["name"]: r for r in listed["rooms"]}
    assert set(rooms) == {"Living room", "Bedroom"}
    assert sorted(z["entity_id"] for z in rooms["Living room"]["zones"]) == sorted(
        [left.entity_id, right.entity_id]
    )
    assert rooms["Bedroom"]["zones"][0]["entity_id"] == bed.entity_id
    assert rooms["Bedroom"]["zones"][0]["profile"] in {p.value for p in ZoneProfile}
    await client.send_json_auto_id({"type": "heatwise/state/get"})
    snapshot = (await client.receive_json())["result"]
    assert {r["name"] for r in snapshot["rooms"]} == {"Living room", "Bedroom"}
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_creating_a_room_from_a_suggestion_withdraws_it(start, sim) -> None:
    """FR-115/FR-116: ``rooms/create`` with ``from_suggestion_id`` (the UI's "Create room"
    path) removes the pending suggestion and its Repairs issue, like ``accept`` does."""
    e = await start()
    loft = await sim.async_add_zone("Loft TRV", initial_target=18.0)
    await e.env.advance(seconds=30)
    pending = (await e.admin.ok("heatwise/suggestions/list"))["pending"]
    assert [p["entity_id"] for p in pending] == [loft.entity_id]
    await e.admin.ok(
        "heatwise/rooms/create",
        name="Loft",
        zones=[loft.entity_id],
        from_suggestion_id=pending[0]["id"],
    )
    await e.env.advance(seconds=30)
    assert (await e.admin.ok("heatwise/suggestions/list"))["pending"] == []
    assert (await e.state())["pending_suggestions"] == 0
