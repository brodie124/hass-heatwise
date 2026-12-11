"""WebSocket API: every MVP command of 04 § Catalogue over a real HA WebSocket.

Requirements: FR-101/FR-102 (rooms, permissions), FR-115 (suggestions), FR-201/FR-202/
FR-205/FR-206/FR-208 (schedules), FR-211/FR-214/FR-215/FR-240 (control), FR-301 (mode),
FR-011/FR-012 (settings), FR-815 (UI version guard), NFR-011 (server-side permissions),
NFR-012 (context), 04 Conventions (units, errors).

The sim harness provides the zones; ``hass_ws_client`` talks to the real
``websocket_api`` component with an admin, a regular and a read-only user.
"""

from __future__ import annotations

from typing import Any

from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.components.websocket_api import ERR_INVALID_FORMAT
from homeassistant.setup import async_setup_component
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM
import pytest

from custom_components.heatwise.suggestions import SuggestionManager
from tests.harness import MANIFEST_VERSION, SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running, week_of

CLIENT_ID = "https://example.com/app"

type Ws = Any


@pytest.fixture
async def env(hass, hass_storage, sim: SimHeating, freezer) -> RunningEnv:
    """Return a running integration (two rooms) behind the real WebSocket API."""
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "websocket_api", {})
    running = await async_setup_running(
        hass,
        hass_storage,
        sim,
        freezer,
        rooms=(("Living room", 1), ("Bedroom", 1)),
    )
    await running.advance(seconds=5)
    return running


async def _token(hass, user_id: str) -> str:
    user = await hass.auth.async_get_user(user_id)
    refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)
    return hass.auth.async_create_access_token(refresh)


@pytest.fixture
async def admin_ws(hass, hass_ws_client, env: RunningEnv) -> Ws:
    """Return a client authenticated as the (owner) admin."""
    return await hass_ws_client(hass, await _token(hass, env.admin.id))


@pytest.fixture
async def user_ws(hass, hass_ws_client, env: RunningEnv) -> Ws:
    """Return a client authenticated as a regular (non-admin) user."""
    return await hass_ws_client(hass, await _token(hass, env.user.id))


@pytest.fixture
async def ro_ws(hass, hass_ws_client, env: RunningEnv) -> Ws:
    """Return a client authenticated as a read-only user."""
    user = await hass.auth.async_create_user("Reader", group_ids=[GROUP_ID_READ_ONLY])
    return await hass_ws_client(hass, await _token(hass, user.id))


_EVENTS: dict[int, list[dict[str, Any]]] = {}


async def _next_result(ws: Ws) -> dict[str, Any]:
    """Read until a result message arrives; events seen on the way are buffered."""
    while True:
        message = await ws.receive_json()
        if message["type"] == "event":
            _EVENTS.setdefault(id(ws), []).append(message)
        else:
            return message


async def call(ws: Ws, command: str, **params: Any) -> dict[str, Any]:
    """Send one command and return the raw result message."""
    await ws.send_json_auto_id({"type": command, **params})
    return await _next_result(ws)


async def ok(ws: Ws, command: str, **params: Any) -> Any:
    """Send a command and return its ``result`` (asserting success)."""
    response = await call(ws, command, **params)
    assert response["success"], response
    return response["result"]


async def err(ws: Ws, command: str, **params: Any) -> dict[str, Any]:
    """Send a command and return its ``error`` object (asserting failure)."""
    response = await call(ws, command, **params)
    assert not response["success"], response
    return response["error"]


async def sync(ws: Ws) -> list[dict[str, Any]]:
    """Round-trip ``heatwise/info``; return the events received since the last call."""
    await ok(ws, "heatwise/info")
    return _EVENTS.pop(id(ws), [])


def make_week(*blocks: tuple[str, Any]) -> dict[str, Any]:
    """Return a JSON week with the same blocks on every day."""
    return dict(week_of(*blocks))


async def _new_zone(sim: SimHeating, name: str) -> str:
    return (await sim.async_add_zone(name)).entity_id


# --- info, state ---------------------------------------------------------------------------


async def test_info_reports_user_and_flags(env, admin_ws, user_ws, ro_ws):
    """04 Catalogue ``heatwise/info`` (Read): any user; ``can_control`` is false for read-only."""
    info = await ok(admin_ws, "heatwise/info")
    assert info["integration_version"] == MANIFEST_VERSION
    assert info["api_version"] == 1 and info["phases"] == ["mvp"]
    assert info["unit"] == "°C" and info["time_zone"] == "Europe/Amsterdam"
    assert info["user"] == {
        "id": env.admin.id,
        "name": "Admin",
        "is_admin": True,
        "can_control": True,
    }
    member = await ok(user_ws, "heatwise/info")
    assert member["user"]["is_admin"] is False and member["user"]["can_control"] is True
    reader = await ok(ro_ws, "heatwise/info")
    assert (
        reader["user"]["is_admin"] is False and reader["user"]["can_control"] is False
    )


async def test_state_get_returns_snapshot(env, admin_ws, user_ws):
    """04 ``heatwise/state/get``: the subscription's snapshot shape; admin-only fields."""
    snap = await ok(admin_ws, "heatwise/state/get")
    assert set(snap) == {
        "config_revision",
        "server_time",
        "unit",
        "time_zone",
        "integration_version",
        "api_version",
        "user",
        "global",
        "rooms",
        "pending_suggestions",
        "data_reset",
        "notices",
    }
    assert [r["name"] for r in snap["rooms"]] == ["Living room", "Bedroom"]
    # RoomState field names as 04 defines them (the Angular client models the same names)
    assert set(snap["rooms"][0]) == {
        "room_id",
        "name",
        "sort_order",
        "enabled",
        "current_temperature",
        "current_temperature_at",
        "humidity",
        "effective_target",
        "scheduled_target",
        "reason",
        "override",
        "next_change",
        "preheat",
        "window",
        "heating",
        "heating_demand",
        "min_target",
        "max_target",
        "zones",
        "entities",
    }
    assert snap["user"] == {"id": env.admin.id, "is_admin": True, "can_control": True}
    assert snap["global"]["mode"] == "home"
    member = await ok(user_ws, "heatwise/state/get")
    assert member["pending_suggestions"] == 0 and member["notices"] == []
    assert member["user"]["is_admin"] is False


# --- rooms -----------------------------------------------------------------------------------


async def test_rooms_list_and_get(env, admin_ws, user_ws):
    """FR-102: any user lists and reads rooms; ``include_archived`` is admin-only."""
    listed = await ok(user_ws, "heatwise/rooms/list")
    assert [r["name"] for r in listed["rooms"]] == ["Living room", "Bedroom"]
    assert listed["unit"] == "°C"
    rid = env.room_id()
    got = await ok(user_ws, "heatwise/rooms/get", room_id=rid)
    assert got["room"]["id"] == rid
    assert got["schedule"]["days"]["mon"][0] == {"start": "00:00", "target": 17.0}
    assert set(got["entities"]) >= {"climate", "override"}
    assert (await err(user_ws, "heatwise/rooms/get", room_id="nope"))["code"] == (
        "room_not_found"
    )
    # include_archived: false/absent is fine for everyone, true needs admin
    assert (await err(user_ws, "heatwise/rooms/list", include_archived=True))[
        "code"
    ] == "unauthorized"
    assert (
        len((await ok(admin_ws, "heatwise/rooms/list", include_archived=True))["rooms"])
        == 2
    )


async def test_rooms_create_update_delete_restore_purge_reorder(env, sim, admin_ws):
    """FR-101: admin room lifecycle; FR-206 ``expected_revision``; FR-110/FR-111 archive."""
    plain = await _new_zone(sim, "Study TRV")
    created = await ok(
        admin_ws,
        "heatwise/rooms/create",
        name="Study",
        zones=[plain],
        away_temp=15,
    )
    room = created["room"]
    assert room["name"] == "Study" and room["revision"] == 1
    assert room["zones"] == [{"entity_id": plain, "profile": "generic"}]
    assert room["away_temp"] == 15
    rid = room["id"]

    updated = await ok(
        admin_ws,
        "heatwise/rooms/update",
        room_id=rid,
        name="Study room",
        expected_revision=1,
        enabled=False,
    )
    assert updated["room"]["name"] == "Study room" and updated["room"]["revision"] == 2
    assert updated["room"]["enabled"] is False
    conflict = await err(
        admin_ws, "heatwise/rooms/update", room_id=rid, name="X", expected_revision=1
    )
    assert conflict["code"] == "revision_conflict"
    assert conflict["data"]["current"]["revision"] == 2
    assert conflict["data"]["current"]["id"] == rid

    order = [env.room_id("Bedroom"), env.room_id("Living room"), rid]
    reordered = await ok(admin_ws, "heatwise/rooms/reorder", room_ids=order)
    assert [r["id"] for r in reordered["rooms"]] == order

    deleted = await ok(admin_ws, "heatwise/rooms/delete", room_id=rid)
    assert deleted["room"]["deleted_at"] is not None
    assert (await err(admin_ws, "heatwise/rooms/delete", room_id=rid))["code"] == (
        "room_not_found"
    )
    archived = await ok(admin_ws, "heatwise/rooms/list", include_archived=True)
    assert rid in [r["id"] for r in archived["rooms"]]
    restored = await ok(admin_ws, "heatwise/rooms/restore", room_id=rid)
    assert restored["room"]["deleted_at"] is None and restored["dropped_zones"] == []
    await ok(admin_ws, "heatwise/rooms/delete", room_id=rid)
    assert await ok(admin_ws, "heatwise/rooms/purge", room_id=rid) == {}
    assert (await err(admin_ws, "heatwise/rooms/purge", room_id=rid))["code"] == (
        "room_not_found"
    )


async def test_rooms_create_errors(env, sim, admin_ws):
    """04 rooms/create errors: zone_in_use, entity_not_eligible, name_conflict,
    invalid_schedule (violations), invalid_format."""
    taken = env.zone().entity_id
    assert (await err(admin_ws, "heatwise/rooms/create", name="A", zones=[taken]))[
        "code"
    ] == "zone_in_use"
    assert (
        await err(admin_ws, "heatwise/rooms/create", name="A", zones=["climate.nope"])
    )["code"] == "entity_not_eligible"
    free = await _new_zone(sim, "Free TRV")
    assert (
        await err(admin_ws, "heatwise/rooms/create", name="living room", zones=[free])
    )["code"] == "name_conflict"
    bad = make_week(("00:00", 17.0), ("06:00", 999.0))
    error = await err(
        admin_ws,
        "heatwise/rooms/create",
        name="B",
        zones=[{"entity_id": free, "profile": "generic"}],
        schedule=bad,
    )
    assert error["code"] == "invalid_schedule"
    assert {"day": "mon", "index": 1, "rule": "SCH-5"} in error["data"][
        "violations"
    ] or any(v["index"] == 1 and v["day"] == "mon" for v in error["data"]["violations"])
    # structural problems: missing/typed params fail the schema
    assert (await err(admin_ws, "heatwise/rooms/create", zones=[free]))["code"] == (
        ERR_INVALID_FORMAT
    )
    assert (await err(admin_ws, "heatwise/rooms/create", name="C", zones="climate.x"))[
        "code"
    ] == ERR_INVALID_FORMAT


async def test_entity_candidates_uses_provider(env, admin_ws):
    """04 ``heatwise/entities/candidates``: ``not_loaded`` without a provider, else delegates."""
    # Setup wires the real discovery provider (``discovery.py``): it answers the 04 shape.
    assert env.service.candidates_provider is not None
    wired = await ok(admin_ws, "heatwise/entities/candidates")
    assert set(wired) == {
        "climates",
        "temperature_sensors",
        "humidity_sensors",
        "window_contacts",
        "areas",
    }
    # Without any provider the command answers ``not_loaded``.
    env.service.candidates_provider = None
    assert (await err(admin_ws, "heatwise/entities/candidates"))["code"] == "not_loaded"
    seen: list[Any] = []

    def provider(area_id):
        seen.append(area_id)
        return {
            "climates": [],
            "temperature_sensors": [],
            "humidity_sensors": [],
            "window_contacts": [],
            "areas": [],
        }

    env.service.candidates_provider = provider
    result = await ok(admin_ws, "heatwise/entities/candidates", area_id="kitchen")
    assert result["areas"] == [] and seen == ["kitchen"]
    await ok(admin_ws, "heatwise/entities/candidates")
    assert seen == ["kitchen", None]


# --- schedules -------------------------------------------------------------------------------


async def test_schedules_get_set_copy_days(env, admin_ws, user_ws):
    """FR-201/FR-205/FR-206/FR-208: week set, copy, revision, ``copy:<day>``."""
    rid = env.room_id()
    got = await ok(user_ws, "heatwise/schedules/get", room_id=rid)
    assert got["schedule"]["revision"] == 1 and got["unit"] == "°C"
    assert (await ok(user_ws, "heatwise/schedules/get", room_id=rid, kind="fallback"))[
        "schedule"
    ] is None

    days = make_week(("00:00", 16.0), ("07:00", 21.0))
    days["tue"] = "copy:mon"
    result = await ok(
        admin_ws, "heatwise/schedules/set", room_id=rid, days=days, expected_revision=1
    )
    schedule = result["schedule"]
    assert schedule["revision"] == 2 and schedule["updated_by_user_id"] == env.admin.id
    assert schedule["days"]["tue"] == [
        {"start": "00:00", "target": 16.0},
        {"start": "07:00", "target": 21.0},
    ]

    copied = await ok(
        admin_ws,
        "heatwise/schedules/copy_days",
        room_id=rid,
        from_day="mon",
        to_days=["sat", "sun"],
        expected_revision=2,
    )
    assert copied["schedule"]["revision"] == 3
    assert copied["schedule"]["days"]["sun"] == copied["schedule"]["days"]["mon"]
    # a stale revision answers revision_conflict with the current schedule
    for command, params in (
        ("heatwise/schedules/set", {"days": days}),
        (
            "heatwise/schedules/copy_days",
            {"from_day": "mon", "to_days": ["fri"]},
        ),
    ):
        conflict = await err(
            admin_ws, command, room_id=rid, expected_revision=1, **params
        )
        assert conflict["code"] == "revision_conflict"
        assert conflict["data"]["current"]["revision"] == 3
        assert conflict["data"]["current"]["room_id"] == rid


async def test_schedules_errors(env, admin_ws):
    """FR-202: ``invalid_schedule`` violations ``{day, index, rule}`` (0-based index);
    design decision: ``kind=fallback`` is ``phase_disabled``."""
    rid = env.room_id()
    days = make_week(("00:00", 17.0), ("06:00", 20.0))
    days["wed"] = [{"start": "00:00", "target": 17.0}, {"start": "06:00", "target": 99}]
    error = await err(admin_ws, "heatwise/schedules/set", room_id=rid, days=days)
    assert error["code"] == "invalid_schedule"
    violations = error["data"]["violations"]
    assert violations and all(set(v) == {"day", "index", "rule"} for v in violations)
    assert {v["day"] for v in violations} == {"wed"}
    assert violations[0]["index"] == 1
    # a day-level violation has index null
    days = make_week(("00:00", 17.0))
    days["thu"] = []
    error = await err(admin_ws, "heatwise/schedules/set", room_id=rid, days=days)
    assert {"day": "thu", "index": None, "rule": "SCH-1"} in error["data"]["violations"]
    # fallback is not available in the MVP
    assert (
        await err(
            admin_ws,
            "heatwise/schedules/set",
            room_id=rid,
            kind="fallback",
            days=make_week(("00:00", 17.0)),
        )
    )["code"] == "phase_disabled"
    assert (await err(admin_ws, "heatwise/schedules/get", room_id="nope"))[
        "code"
    ] == "room_not_found"
    assert (
        await err(
            admin_ws,
            "heatwise/schedules/copy_days",
            room_id=rid,
            from_day="xyz",
            to_days=["mon"],
        )
    )["code"] == "invalid_format"
    assert (
        await err(
            admin_ws,
            "heatwise/schedules/get",
            room_id=rid,
            kind="bogus",
        )
    )["code"] == ERR_INVALID_FORMAT


# --- control ---------------------------------------------------------------------------------


async def test_override_set_resume_boost_and_context(env, sim, user_ws):
    """FR-211/FR-214/FR-215/FR-240, NFR-012: the caller's user id reaches the zone call."""
    rid, zone = env.room_id(), env.zone()
    sim.clear_calls()
    result = await ok(user_ws, "heatwise/rooms/override/set", room_id=rid, target=22.5)
    await env.advance(seconds=1)
    state = result["room_state"]
    assert state["room_id"] == rid and state["override"] is not None
    assert zone.target == 22.5
    context = zone.last_call_context
    assert context is not None and context.user_id == env.user.id
    assert context.parent_id is not None  # the command context (NFR-012)

    fixed = await ok(
        user_ws,
        "heatwise/rooms/override/set",
        room_id=rid,
        target="off",
        end={"type": "fixed_duration", "duration_min": 30},
    )
    assert fixed["room_state"]["room_id"] == rid
    resumed = await ok(user_ws, "heatwise/rooms/override/resume", room_id=rid)
    assert resumed["room_state"]["override"] is None
    await ok(user_ws, "heatwise/rooms/override/resume", room_id=rid)  # no-op

    boosted = await ok(user_ws, "heatwise/rooms/boost/start", room_id=rid)
    assert boosted["room_state"]["override"]["label_key"] == "boost"
    other = env.room_id("Bedroom")
    await ok(user_ws, "heatwise/rooms/override/set", room_id=other, target=19.0)
    assert set((await ok(user_ws, "heatwise/overrides/resume_all"))["resumed"]) == {
        rid,
        other,
    }


async def test_control_errors(env, user_ws, admin_ws):
    """04 control errors: invalid_target, room_disabled, invalid_format (``end``),
    room_not_found."""
    rid = env.room_id()
    assert (await err(user_ws, "heatwise/rooms/override/set", room_id=rid, target=99))[
        "code"
    ] == "invalid_target"
    assert (
        await err(user_ws, "heatwise/rooms/override/set", room_id=rid, target=20.3)
    )["code"] == "invalid_target"
    for end in (
        {"type": "sometime"},
        {"type": "fixed_duration"},
        {"type": "fixed_duration", "duration_min": 4},
        {"type": "fixed_duration", "duration_min": 721},
        {"type": "until_next_block", "duration_min": "x"},
    ):
        bad_end = await err(
            user_ws, "heatwise/rooms/override/set", room_id=rid, target=21, end=end
        )
        assert bad_end["code"] == ERR_INVALID_FORMAT, end
    assert (
        await err(user_ws, "heatwise/rooms/override/set", room_id="nope", target=20)
    )["code"] == "room_not_found"
    assert (await err(user_ws, "heatwise/rooms/override/resume", room_id="nope"))[
        "code"
    ] == "room_not_found"
    await ok(admin_ws, "heatwise/rooms/update", room_id=rid, enabled=False)
    assert (await err(user_ws, "heatwise/rooms/override/set", room_id=rid, target=20))[
        "code"
    ] == "room_disabled"
    assert (await err(user_ws, "heatwise/rooms/boost/start", room_id=rid))[
        "code"
    ] == "room_disabled"


async def test_mode_set(env, user_ws, admin_ws):
    """FR-301/FR-217: home/off/away (manual, FR-312); bad mode invalid_format."""
    rid = env.room_id()
    await ok(user_ws, "heatwise/rooms/override/set", room_id=rid, target=22)
    result = await ok(user_ws, "heatwise/mode/set", mode="off")
    assert result["global_state"]["mode"] == "off"
    assert result["global_state"]["mode_source"] == "manual"
    state = await ok(user_ws, "heatwise/state/get")
    assert all(r["override"] is None for r in state["rooms"])  # off clears overrides
    assert (await ok(admin_ws, "heatwise/mode/set", mode="home"))["global_state"][
        "mode"
    ] == "home"
    away = (await ok(user_ws, "heatwise/mode/set", mode="away"))["global_state"]
    assert away["mode"] == "away" and away["mode_source"] == "manual"
    assert (
        away["reason_text_key"] is None
    )  # no participants: nothing could override it (FR-312)
    assert (await err(user_ws, "heatwise/mode/set", mode="eco"))["code"] == (
        ERR_INVALID_FORMAT
    )


async def test_mode_auto(env, user_ws, admin_ws):
    """FR-312: mode/auto ends a manual hold and hands the mode back to presence."""
    off = (await ok(user_ws, "heatwise/mode/set", mode="off"))["global_state"]
    assert off["mode"] == "off" and off["mode_source"] == "manual"
    auto = (await ok(user_ws, "heatwise/mode/auto"))["global_state"]
    assert auto["mode"] == "home" and auto["mode_source"] == "presence"
    # already automatic: a no-op that still answers with the state
    again = (await ok(admin_ws, "heatwise/mode/auto"))["global_state"]
    assert again["mode"] == "home" and again["mode_source"] == "presence"
    state = await ok(user_ws, "heatwise/state/get")
    assert state["global"]["mode_source"] == "presence"


# --- settings and notices ----------------------------------------------------------------------


async def test_settings_get_set(env, admin_ws, user_ws):
    """FR-011/FR-012: read for all, admin-only partial set, ``invalid_setting`` violations."""
    env.data["settings"]["writes"]["spacing_ms"] = (
        100  # the harness uses 0; settings/set validates the whole object
    )
    got = await ok(user_ws, "heatwise/settings/get")
    assert got["unit"] == "°C" and got["settings"]["general"]["boost_temp"] == 25.0
    result = await ok(admin_ws, "heatwise/settings/set", general={"boost_temp": 24.0})
    assert result["settings"]["general"]["boost_temp"] == 24.0
    nested = await ok(
        admin_ws, "heatwise/settings/set", settings={"general": {"boost_temp": 23.0}}
    )
    assert nested["settings"]["general"]["boost_temp"] == 23.0
    bad = await err(
        admin_ws,
        "heatwise/settings/set",
        general={"temp_min": 30.0, "temp_max": 10.0},
    )
    assert bad["code"] == "invalid_setting"
    assert bad["data"]["violations"] and all(
        {"key", "rule"} <= set(v) for v in bad["data"]["violations"]
    )
    unknown = await err(admin_ws, "heatwise/settings/set", nonsense={"a": 1})
    assert unknown["code"] == "invalid_setting"
    assert (await err(admin_ws, "heatwise/settings/set"))["code"] == "invalid_format"
    after = await ok(user_ws, "heatwise/settings/get")
    assert (
        after["settings"]["general"]["boost_temp"] == 23.0
    )  # a rejected set changed nothing


async def test_notices_ack(env, admin_ws):
    """04 ``heatwise/notices/ack``: known notice ids only."""
    assert await ok(admin_ws, "heatwise/notices/ack", notice="data_reset") == {}
    assert await ok(admin_ws, "heatwise/notices/ack", notice="tado_settings") == {}
    assert (await err(admin_ws, "heatwise/notices/ack", notice="other"))["code"] == (
        ERR_INVALID_FORMAT
    )


async def test_notices_reset(env, admin_ws):
    """04 ``heatwise/notices/reset``: only ``tado_settings`` is resettable."""
    assert await ok(admin_ws, "heatwise/notices/reset", notice="tado_settings") == {}
    reply = await err(admin_ws, "heatwise/notices/reset", notice="data_reset")
    assert reply["code"] == ERR_INVALID_FORMAT
    assert (await err(admin_ws, "heatwise/notices/reset", notice="other"))["code"] == (
        ERR_INVALID_FORMAT
    )


# --- suggestions -------------------------------------------------------------------------------


@pytest.fixture
def suggestions(env: RunningEnv) -> SuggestionManager:
    """Return the suggestion manager that ``async_setup_entry`` created and started.

    It is the real one (04 Lifecycle): attaching a second manager would orphan the
    started one, whose debounce timer then outlives the test.
    """
    manager = env.runtime.suggestions
    assert isinstance(manager, SuggestionManager)
    return manager


async def test_suggestions_list_accept_dismiss_rescan(env, sim, admin_ws, suggestions):
    """FR-115: list/rescan/accept/dismiss (admin) with ``suggestion_not_found``."""
    assert await ok(admin_ws, "heatwise/suggestions/list") == {
        "pending": [],
        "ignored_count": 0,
    }
    first = await _new_zone(sim, "Loft TRV")
    second = await _new_zone(sim, "Cellar TRV")
    rescanned = await ok(admin_ws, "heatwise/suggestions/rescan")
    pending = {p["entity_id"]: p for p in rescanned["pending"]}
    assert set(pending) == {first, second}
    assert all(p["kind"] == "new_room" for p in pending.values())

    created = await ok(
        admin_ws,
        "heatwise/suggestions/accept",
        suggestion_id=pending[first]["id"],
        room={"name": "Loft"},
    )
    assert created["room"]["name"] == "Loft"
    assert created["room"]["zones"][0]["entity_id"] == first

    dismissed = await ok(
        admin_ws, "heatwise/suggestions/dismiss", suggestion_id=pending[second]["id"]
    )
    assert dismissed == {}
    listed = await ok(admin_ws, "heatwise/suggestions/list")
    assert listed == {"pending": [], "ignored_count": 1}
    for command in ("accept", "dismiss"):
        error = await err(
            admin_ws, f"heatwise/suggestions/{command}", suggestion_id="nope"
        )
        assert error["code"] == "suggestion_not_found"
    assert (
        await err(
            admin_ws,
            "heatwise/suggestions/dismiss",
            suggestion_id=pending[second]["id"],
            forever="yes",
        )
    )["code"] == ERR_INVALID_FORMAT


async def test_suggestions_not_loaded_without_manager(env, admin_ws):
    """No manager (stopped and detached, as when unloaded): commands answer ``not_loaded``."""
    assert env.runtime.suggestions is not None  # setup creates one
    await env.runtime.suggestions.async_stop()
    env.runtime.suggestions = None
    assert (await err(admin_ws, "heatwise/suggestions/list"))["code"] == "not_loaded"


# --- permissions, not_loaded, invalid_format ---------------------------------------------------


ADMIN_COMMANDS: list[tuple[str, dict[str, Any]]] = [
    ("heatwise/rooms/create", {"name": "N", "zones": []}),
    ("heatwise/rooms/update", {"room_id": "x", "name": "N"}),
    ("heatwise/rooms/delete", {"room_id": "x"}),
    ("heatwise/rooms/restore", {"room_id": "x"}),
    ("heatwise/rooms/purge", {"room_id": "x"}),
    ("heatwise/rooms/reorder", {"room_ids": []}),
    ("heatwise/entities/candidates", {}),
    ("heatwise/schedules/set", {"room_id": "x", "days": {}}),
    (
        "heatwise/schedules/copy_days",
        {"room_id": "x", "from_day": "mon", "to_days": []},
    ),
    ("heatwise/settings/set", {"general": {"boost_temp": 24.0}}),
    ("heatwise/notices/ack", {"notice": "data_reset"}),
    ("heatwise/suggestions/list", {}),
    ("heatwise/suggestions/accept", {"suggestion_id": "x"}),
    ("heatwise/suggestions/dismiss", {"suggestion_id": "x"}),
    ("heatwise/suggestions/rescan", {}),
]


@pytest.mark.parametrize(("command", "params"), ADMIN_COMMANDS)
async def test_admin_commands_reject_non_admins(env, user_ws, ro_ws, command, params):
    """NFR-011/FR-102: structural and configuration commands are admin-only."""
    for ws in (user_ws, ro_ws):
        assert (await err(ws, command, **params))["code"] == "unauthorized"


CONTROL_COMMANDS: list[tuple[str, dict[str, Any]]] = [
    ("heatwise/rooms/override/set", {"target": 21}),
    ("heatwise/rooms/override/resume", {}),
    ("heatwise/rooms/boost/start", {}),
    ("heatwise/overrides/resume_all", None),
    ("heatwise/mode/set", None),
    ("heatwise/mode/auto", None),
]


@pytest.mark.parametrize(("command", "params"), CONTROL_COMMANDS)
async def test_control_commands_reject_read_only(env, ro_ws, command, params):
    """NFR-011: control commands check POLICY_CONTROL (read-only users are refused)."""
    body: dict[str, Any] = dict(params or {})
    if params is not None:
        body["room_id"] = env.room_id()
    if command == "heatwise/mode/set":
        body["mode"] = "off"
    assert (await err(ro_ws, command, **body))["code"] == "unauthorized"
    # the state is untouched
    assert (await ok(ro_ws, "heatwise/state/get"))["global"]["mode"] == "home"


async def test_read_only_may_read_but_not_write(env, ro_ws):
    """04 Permissions: read-only users have Read commands and the subscription."""
    await ok(ro_ws, "heatwise/rooms/list")
    await ok(ro_ws, "heatwise/schedules/get", room_id=env.room_id())
    await ok(ro_ws, "heatwise/settings/get")
    assert (await call(ro_ws, "heatwise/subscribe"))["success"] is True


async def test_not_loaded_without_entry(env, admin_ws):
    """04 Registration: handlers answer ``not_loaded`` when no entry is loaded."""
    assert await env.unload()
    for command, params in (
        ("heatwise/info", {}),
        ("heatwise/state/get", {}),
        ("heatwise/subscribe", {}),
        ("heatwise/rooms/list", {}),
        ("heatwise/rooms/override/set", {"room_id": "x", "target": 20}),
        ("heatwise/mode/set", {"mode": "off"}),
        ("heatwise/mode/auto", {}),
        ("heatwise/settings/get", {}),
        ("heatwise/suggestions/list", {}),
    ):
        assert (await err(admin_ws, command, **params))["code"] == "not_loaded", command


async def test_invalid_format_on_bad_params(env, admin_ws, user_ws):
    """04 Registration: schema failures reach the client as ``invalid_format``."""
    for command, params in (
        ("heatwise/rooms/get", {}),
        ("heatwise/rooms/get", {"room_id": 5}),
        ("heatwise/rooms/reorder", {"room_ids": "a"}),
        ("heatwise/schedules/set", {"room_id": env.room_id(), "days": "x"}),
        ("heatwise/schedules/copy_days", {"room_id": env.room_id(), "from_day": "mon"}),
        ("heatwise/rooms/update", {"expected_revision": 1}),
        ("heatwise/rooms/update", {"room_id": env.room_id(), "expected_revision": "1"}),
    ):
        assert (await err(admin_ws, command, **params))["code"] == ERR_INVALID_FORMAT
    for params in (
        {},
        {"room_id": env.room_id()},
        {"room_id": env.room_id(), "target": True},
    ):
        assert (await err(user_ws, "heatwise/rooms/override/set", **params))[
            "code"
        ] == ERR_INVALID_FORMAT
    unknown_field = await err(
        admin_ws, "heatwise/rooms/update", room_id=env.room_id(), colour="red"
    )
    assert unknown_field["code"] == ERR_INVALID_FORMAT


async def test_registration_is_idempotent(hass, env):
    """04 Registration: registering again does not replace or duplicate anything."""
    from custom_components.heatwise import websocket_api

    before = dict(hass.data["websocket_api"])
    websocket_api.async_register_commands(hass)
    assert dict(hass.data["websocket_api"]) == before
    assert {c for c in before if str(c).startswith("heatwise/")} >= {
        "heatwise/info",
        "heatwise/subscribe",
        "heatwise/rooms/override/set",
        "heatwise/suggestions/rescan",
    }


# --- units -----------------------------------------------------------------------------------


async def test_fahrenheit_installs_convert_in_and_out(hass, env, user_ws, admin_ws):
    """04 Conventions: payloads carry ``unit`` and values convert; input rounds to 0.5 °C."""
    hass.config.units = US_CUSTOMARY_SYSTEM
    rid = env.room_id()
    snap = await ok(user_ws, "heatwise/state/get")
    assert snap["unit"] == "°F"
    living = next(r for r in snap["rooms"] if r["room_id"] == rid)
    assert living["scheduled_target"] == pytest.approx(68.0)  # 20 °C
    schedule = await ok(admin_ws, "heatwise/schedules/get", room_id=rid)
    assert schedule["unit"] == "°F"
    assert schedule["schedule"]["days"]["mon"][0]["target"] == pytest.approx(62.6)
    result = await ok(user_ws, "heatwise/rooms/override/set", room_id=rid, target=72)
    # 72 °F = 22.2 °C, rounded to the 0.5 °C step (22.0 °C = 71.6 °F) and shown back in °F
    assert result["room_state"]["override"]["target"] == pytest.approx(71.6)
    assert env.overrides.get_active(rid)["target"] == 22.0
    settings = await ok(user_ws, "heatwise/settings/get")
    assert settings["unit"] == "°F"
    assert settings["settings"]["general"]["boost_temp"] == pytest.approx(77.0)
    info = await ok(user_ws, "heatwise/info")
    assert info["unit"] == "°F"


# --- subscription --------------------------------------------------------------------------------


async def _subscribe(ws: Ws, **params: Any) -> tuple[int, list[dict[str, Any]]]:
    """Subscribe; return the subscription id and the events that arrived with the result."""
    await ws.send_json_auto_id({"type": "heatwise/subscribe", **params})
    first = await _next_result(ws)
    msg_id = first["id"]
    assert first["type"] == "result" and first["success"]
    events = [await ws.receive_json()]
    assert events[0]["type"] == "event" and events[0]["id"] == msg_id
    return msg_id, events


async def test_subscribe_snapshot_first_then_deltas(env, admin_ws, user_ws):
    """04 Subscription events: ``{type, data}`` envelope; snapshot first, then
    ``room_state``/``global_state``/``config``; unsubscribe stops delivery."""
    sub_id, events = await _subscribe(user_ws, ui_version=MANIFEST_VERSION)
    snapshot = events[0]["event"]
    assert snapshot["type"] == "snapshot"
    assert set(snapshot["data"]["user"]) == {"id", "is_admin", "can_control"}
    assert [r["name"] for r in snapshot["data"]["rooms"]] == ["Living room", "Bedroom"]
    assert env.coordinator.hub.subscriber_count == 1

    rid = env.room_id()
    await env.advance(seconds=3)
    await ok(admin_ws, "heatwise/mode/set", mode="off")
    await ok(
        admin_ws, "heatwise/schedules/set", room_id=rid, days=make_week(("00:00", 18.0))
    )
    await env.advance(seconds=1)
    received = await sync(user_ws)
    kinds = [e["event"]["type"] for e in received]
    assert "global_state" in kinds and "config" in kinds and "room_state" in kinds
    config = next(
        e["event"]["data"] for e in received if e["event"]["type"] == "config"
    )
    assert config["what"] == "schedules" and config["ids"] == [rid]
    assert isinstance(config["config_revision"], int)
    global_state = next(
        e["event"]["data"] for e in received if e["event"]["type"] == "global_state"
    )
    assert global_state["mode"] == "off"
    assert all(e["id"] == sub_id for e in received)

    # HA's own unsubscribe_events ends the subscription
    await ok(user_ws, "unsubscribe_events", subscription=sub_id)
    assert env.coordinator.hub.subscriber_count == 0
    await ok(admin_ws, "heatwise/mode/set", mode="home")
    assert await sync(user_ws) == []


async def test_subscribe_throttles_room_state_per_room(env, user_ws):
    """04: events per room are throttled to one per second (latest state wins)."""
    await _subscribe(user_ws)
    rid = env.room_id()
    await env.advance(seconds=3)
    for target in (21.0, 21.5, 22.0, 22.5):
        await ok(user_ws, "heatwise/rooms/override/set", room_id=rid, target=target)
    first = [e for e in await sync(user_ws) if e["event"]["type"] == "room_state"]
    assert len(first) == 1  # only the leading event so far
    assert first[0]["event"]["data"]["room_id"] == rid
    await env.advance(seconds=1.1)
    trailing = [e for e in await sync(user_ws) if e["event"]["type"] == "room_state"]
    assert len(trailing) == 1
    assert trailing[0]["event"]["data"]["override"]["target"] == pytest.approx(22.5)


async def test_subscribe_cancelled_on_disconnect(env, user_ws):
    """04: the subscription is cancelled automatically on disconnect."""
    await _subscribe(user_ws)
    assert env.coordinator.hub.subscriber_count == 1
    await user_ws.close()
    await env.hass.async_block_till_done()
    assert env.coordinator.hub.subscriber_count == 0


async def test_subscribe_notice_and_suggestions_events(
    env, sim, admin_ws, user_ws, suggestions
):
    """04 events: ``suggestions`` is admin-only, ``notice`` reaches subscribers."""
    _, _ = await _subscribe(admin_ws)
    _, _ = await _subscribe(user_ws)
    await _new_zone(sim, "Attic TRV")
    await ok(admin_ws, "heatwise/suggestions/rescan")
    env.coordinator.hub.notice(
        "write_failed", {"room_id": env.room_id(), "entity_id": "climate.x"}
    )
    admin_events = [e["event"] for e in await sync(admin_ws)]
    user_events = [e["event"] for e in await sync(user_ws)]
    assert {"type": "suggestions", "data": {"pending_count": 1}} in admin_events
    assert all(e["type"] != "suggestions" for e in user_events)
    notice = next(e for e in user_events if e["type"] == "notice")
    assert notice["data"]["code"] == "write_failed"
    assert notice["data"]["room_id"] == env.room_id()


async def test_subscribe_ui_version_mismatch(env, admin_ws):
    """FR-815 / 04 UI version guard: a differing ``ui_version`` is refused with data."""
    error = await err(admin_ws, "heatwise/subscribe", ui_version="0.9.0")
    assert error["code"] == "ui_version_mismatch"
    assert error["data"] == {
        "integration_version": MANIFEST_VERSION,
        "ui_version": "0.9.0",
    }
    assert env.coordinator.hub.subscriber_count == 0
    # other commands are not version-checked
    await ok(admin_ws, "heatwise/info")
    # without ui_version no check is made (third-party clients)
    _, events = await _subscribe(admin_ws)
    assert events[0]["event"]["type"] == "snapshot"


async def test_subscribe_invalid_ui_version_type(env, admin_ws):
    """``ui_version`` must be a string."""
    assert (await err(admin_ws, "heatwise/subscribe", ui_version=1))["code"] == (
        ERR_INVALID_FORMAT
    )


async def test_rooms_override_policy_null_over_the_websocket(sim, admin_ws):
    """FR-218: null = use household default, through the WS create/update schema."""
    zone = await _new_zone(sim, "Policy TRV")
    created = await ok(
        admin_ws,
        "heatwise/rooms/create",
        name="Inherit",
        zones=[zone],
        override_policy=None,
    )
    assert created["room"]["override_policy"] is None
    rid = created["room"]["id"]

    fixed = {"type": "fixed_duration", "duration_min": 30}
    set_fixed = await ok(
        admin_ws,
        "heatwise/rooms/update",
        room_id=rid,
        override_policy=fixed,
        expected_revision=1,
    )
    assert set_fixed["room"]["override_policy"] == fixed

    cleared = await ok(
        admin_ws,
        "heatwise/rooms/update",
        room_id=rid,
        override_policy=None,
        expected_revision=2,
    )
    assert cleared["room"]["override_policy"] is None
    stored = await ok(admin_ws, "heatwise/rooms/get", room_id=rid)
    assert stored["room"]["override_policy"] is None


async def test_presence_candidates_admin_only(hass, env, admin_ws, user_ws):
    """FR-330/04 ``presence/candidates``: persons and zones (``zone.home`` included), admin only."""
    hass.states.async_set("person.alice", "home", {"friendly_name": "Alice"})
    hass.states.async_set("person.bob", "not_home")
    hass.states.async_set("zone.home", "1", {"radius": 100.0})
    hass.states.async_set("zone.work", "0", {"radius": 250.0, "friendly_name": "Work"})
    result = await ok(admin_ws, "heatwise/presence/candidates")
    assert result["persons"] == [
        {"entity_id": "person.alice", "name": "Alice", "state": "home"},
        {"entity_id": "person.bob", "name": "person.bob", "state": "not_home"},
    ]
    assert result["zones"] == [
        {"entity_id": "zone.home", "name": "zone.home", "radius_m": 100.0},
        {"entity_id": "zone.work", "name": "Work", "radius_m": 250.0},
    ]
    assert (await err(user_ws, "heatwise/presence/candidates"))["code"] == (
        "unauthorized"
    )
