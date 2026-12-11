"""WebSocket API of the integration (04 § WebSocket commands).

Every MVP command of the 04 catalogue except ``heatwise/export`` / ``heatwise/import``
(registered from the backup module, p15). The handlers are thin: they check the
permission tier, resolve the loaded entry, call the service layer
(``entry.runtime_data.coordinator.service``, ``engine/service.py``) or the suggestion
manager, and send the result. No control logic lives here.

Registration (04 Registration)
    :func:`async_register_commands` is called once per process from ``async_setup``;
    Home Assistant has no unregister function. Schemas use Probatio (``probatio``, the
    validation engine of HA 2026.9+); a failing schema reaches the client as
    ``invalid_format``. A handler answers ``not_loaded`` when no entry is loaded.

Permissions (04 Permissions)
    *Admin*: ``connection.user.is_admin`` else ``unauthorized``. *User* (control
    commands): ``connection.user.permissions.check_entity(<room climate>, POLICY_CONTROL)``
    else ``unauthorized`` (rejects read-only users). *Read*: any authenticated user. The
    caller's ``connection.context(msg)`` is passed to every write (NFR-012).

Errors
    A :class:`~.engine.errors.ServiceError` becomes ``{code, message[, data]}``. HA's
    ``ActiveConnection.send_error`` has no ``data`` argument, so the message is built
    here (``revision_conflict`` ``data.current``, ``invalid_schedule`` /
    ``invalid_setting`` ``data.violations[]``, ``ui_version_mismatch`` ``data``).

Wire decisions where 04 is silent (kept in step with ``frontend/src/app/core/api``)
    * Subscription events are sent as ``{"type": <event>, "data": <payload>}`` in the
      ``event`` field of HA's event message.
    * ``heatwise/settings/set`` takes the partial settings sections as top-level
      params (``{"type": ..., "general": {...}}``); a ``settings`` object holding the
      sections is accepted too.
    * ``heatwise/rooms/update`` takes the changed room fields as top-level params.
    * ``zones`` of ``rooms/create`` / ``rooms/update`` items are entity ids or
      ``{entity_id, profile?}``.
    * ``invalid_schedule`` violations are ``{day, index, rule}`` with a 0-based block
      ``index``; ``index`` is ``null`` for a day-level problem.

Requirements: FR-011, FR-012 (settings), FR-101..FR-112 (rooms), FR-201..FR-208
(schedules), FR-210..FR-218, FR-240 (control), FR-301 (mode), NFR-011, NFR-012.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
import inspect
import logging
from typing import Any, Final

from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components import websocket_api
from homeassistant.components.websocket_api import ActiveConnection
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import Unauthorized
import probatio

from . import websocket_backup
from .const import (
    DOMAIN,
    ERR_UI_VERSION_MISMATCH,
    ScheduleKind,
)
from .engine.coordinator import HeatwiseCoordinator
from .engine.errors import InvalidFormatError, NotLoadedError, ServiceError
from .engine.events import ServiceUser
from .suggestions import SuggestionError

_LOGGER = logging.getLogger(__name__)

__all__ = ["async_register_commands"]

# Guard for the once-per-process registration (the commands live in ``hass.data`` of the
# websocket_api component, which this integration does not own).
_REGISTERED_KEY: Final = f"{DOMAIN}_ws_commands_registered"

# Used for the control check when a room's own climate entity is not (yet) registered:
# every HA policy treats entity ids uniformly, so any climate id gives the same answer.
_FALLBACK_CONTROL_ENTITY: Final = "climate.heatwise"

_OVERRIDE_END_TYPES: Final = ("until_next_block", "fixed_duration", "until_resumed")
_NOTICES: Final = ("data_reset", "tado_settings")
_PROFILES: Final = ("tado_homekit", "generic")
_MODES: Final = ("home", "away", "off")

TIER_READ: Final = "read"
TIER_ADMIN: Final = "admin"
TIER_CONTROL: Final = "control"

type Params = dict[str, Any]


@dataclass(frozen=True, slots=True)
class Call:
    """Everything a command function needs (one per received command)."""

    hass: HomeAssistant
    connection: ActiveConnection
    msg: Params
    coordinator: HeatwiseCoordinator
    runtime: Any
    user: ServiceUser
    context: Context

    @property
    def service(self) -> Any:
        """Return the service layer."""
        return self.coordinator.service


type CommandFn = Callable[[Call], Any | Awaitable[Any]]


# --- schema helpers ----------------------------------------------------------------------


def _target(value: Any) -> Any:
    """A target is a number (not a bool) or ``"off"``."""
    if value == "off":
        return value
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise probatio.Invalid("target must be a number or 'off'")
    return value


def _positive_int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise probatio.Invalid("expected an integer")
    return value


def _zone_item() -> Any:
    return probatio.Any(
        str,
        {
            probatio.Required("entity_id"): str,
            probatio.Optional("profile"): probatio.In(_PROFILES),
        },
    )


_CREATE_FIELDS: Final[dict[Any, Any]] = {
    probatio.Required("name"): str,
    probatio.Required("zones"): [_zone_item()],
    probatio.Optional("sensors"): dict,
    probatio.Optional("area_id"): probatio.Any(str, None),
    probatio.Optional("override_policy"): probatio.Any(dict, None),
    probatio.Optional("away_temp"): probatio.Any(_target, None),
    probatio.Optional("presence_enabled"): bool,
    probatio.Optional("window_enabled"): bool,
    probatio.Optional("preheat_enabled"): bool,
    probatio.Optional("schedule"): dict,
    probatio.Optional("from_suggestion_id"): str,
}

# Keys of the envelope that are not part of a partial room / settings update.
_ENVELOPE_KEYS: Final = frozenset({"id", "type"})


def _open_schema(fields: dict[Any, Any]) -> probatio.All:
    """Return a schema that keeps unknown keys (the service layer validates them)."""
    return probatio.All(probatio.Schema(fields, extra=probatio.ALLOW_EXTRA))


# --- permission and entry resolution -----------------------------------------------------


def _loaded_coordinator(hass: HomeAssistant) -> tuple[Any, HeatwiseCoordinator]:
    """Return ``(runtime, coordinator)`` of the loaded entry, else ``not_loaded``."""
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        runtime = getattr(entry, "runtime_data", None)
        coordinator = getattr(runtime, "coordinator", None)
        if coordinator is not None:
            return runtime, coordinator
    raise NotLoadedError("Heatwise is not loaded")


def _control_entities(
    coordinator: HeatwiseCoordinator, room_id: str | None
) -> list[str]:
    """Return the entity ids to check for control (04: the room climate entities)."""
    builder = coordinator.builder
    rooms = (
        [room_id]
        if room_id is not None
        else [r["id"] for r in coordinator.rooms.active_rooms()]
    )
    out: list[str] = []
    for rid in rooms:
        climate = builder.entity_map(rid).get("climate")
        if climate:
            out.append(climate)
    return out or [_FALLBACK_CONTROL_ENTITY]


def _can_control(
    connection: ActiveConnection,
    coordinator: HeatwiseCoordinator,
    room_id: str | None = None,
) -> bool:
    """Return whether the connection's user may control the room (all rooms: ``None``)."""
    user = connection.user
    if user is None or not user.is_active:
        return False
    permissions = user.permissions
    return all(
        permissions.check_entity(entity_id, POLICY_CONTROL)
        for entity_id in _control_entities(coordinator, room_id)
    )


def _service_user(
    connection: ActiveConnection, coordinator: HeatwiseCoordinator
) -> ServiceUser:
    user = connection.user
    return ServiceUser(
        id=user.id,
        name=user.name or "",
        is_admin=user.is_admin,
        can_control=_can_control(connection, coordinator),
    )


# --- error output ------------------------------------------------------------------------


def _send_error(
    connection: ActiveConnection,
    msg_id: int,
    code: str,
    message: str,
    data: dict[str, Any] | None = None,
) -> None:
    """Send an error message, with ``error.data`` when given (04 Conventions)."""
    payload = websocket_api.messages.error_message(msg_id, code, message)
    if data is not None:
        payload["error"]["data"] = data
    connection.send_message(payload)


# --- command plumbing --------------------------------------------------------------------


def _build_handler(
    command: str,
    fn: CommandFn,
    tier: str,
    *,
    room_param: bool = False,
    admin_if: Callable[[Params], bool] | None = None,
) -> Callable[[HomeAssistant, ActiveConnection, Params], Any]:
    """Return the HA handler for ``fn``: permissions, entry lookup, errors, result."""

    async def run(
        hass: HomeAssistant, connection: ActiveConnection, msg: Params
    ) -> None:
        msg_id = msg["id"]
        user = connection.user
        needs_admin = tier == TIER_ADMIN or (admin_if is not None and admin_if(msg))
        if needs_admin and (user is None or not user.is_admin):
            raise Unauthorized
        try:
            runtime, coordinator = _loaded_coordinator(hass)
            if tier == TIER_CONTROL:
                room_id = msg.get("room_id") if room_param else None
                if not _can_control(connection, coordinator, room_id):
                    raise Unauthorized
            call = Call(
                hass=hass,
                connection=connection,
                msg=msg,
                coordinator=coordinator,
                runtime=runtime,
                user=_service_user(connection, coordinator),
                context=connection.context(msg),
            )
            result = fn(call)
            if inspect.isawaitable(result):
                result = await result
        except ServiceError as err:
            _send_error(connection, msg_id, err.code, err.message, err.data)
            return
        except SuggestionError as err:
            _send_error(connection, msg_id, err.code, str(err))
            return
        if result is not None:  # subscribe sends its own result
            connection.send_result(msg_id, result)

    run.__name__ = f"ws_{command.replace('/', '_')}"
    return websocket_api.async_response(run)


def _register(
    hass: HomeAssistant,
    command: str,
    fields: dict[Any, Any] | probatio.All,
    tier: str,
    fn: CommandFn,
    *,
    room_param: bool = False,
    admin_if: Callable[[Params], bool] | None = None,
) -> None:
    """Register one command (schema + handler)."""
    if isinstance(fields, dict):
        schema: Any = {probatio.Required("type"): command, **fields}
    else:
        first = fields.validators[0]
        schema = probatio.All(
            first.extend({probatio.Required("type"): command}),
            *fields.validators[1:],
        )
    handler = _build_handler(
        command, fn, tier, room_param=room_param, admin_if=admin_if
    )
    websocket_api.async_register_command(
        hass, websocket_api.websocket_command(schema)(handler)
    )


def _changes(msg: Params, *drop: str) -> Params:
    """Return the message without the envelope keys and ``drop``."""
    skip = _ENVELOPE_KEYS | set(drop)
    return {k: v for k, v in msg.items() if k not in skip}


# --- command functions -------------------------------------------------------------------


def _info(call: Call) -> Any:
    return call.service.info(call.user)


def _state_get(call: Call) -> Any:
    return call.service.state_get(call.user)


def _subscribe(call: Call) -> None:
    """``heatwise/subscribe``: version guard, result, then the snapshot and deltas."""
    ui_version = call.msg.get("ui_version")
    integration_version = call.runtime.integration_version
    if ui_version is not None and ui_version != integration_version:
        _send_error(
            call.connection,
            call.msg["id"],
            ERR_UI_VERSION_MISMATCH,
            "UI version does not match the integration version",
            {"integration_version": integration_version, "ui_version": ui_version},
        )
        return
    connection, msg_id = call.connection, call.msg["id"]

    def forward(event_type: str, payload: Any) -> None:
        connection.send_event(msg_id, {"type": event_type, "data": payload})

    sub = call.coordinator.hub.subscribe(forward, call.user)
    connection.subscriptions[msg_id] = sub.unsubscribe
    connection.send_result(msg_id)
    sub.send_snapshot()


def _rooms_list(call: Call) -> Any:
    return call.service.list_rooms(bool(call.msg.get("include_archived", False)))


def _rooms_get(call: Call) -> Any:
    return call.service.get_room(call.msg["room_id"])


def _rooms_create(call: Call) -> Any:
    return call.service.create_room(_changes(call.msg), call.context)


def _rooms_update(call: Call) -> Any:
    return call.service.update_room(
        call.msg["room_id"],
        _changes(call.msg, "room_id", "expected_revision"),
        call.msg.get("expected_revision"),
        call.context,
    )


def _rooms_delete(call: Call) -> Any:
    return call.service.delete_room(call.msg["room_id"], call.context)


def _rooms_restore(call: Call) -> Any:
    return call.service.restore_room(
        call.msg["room_id"], call.msg.get("zones"), call.context
    )


def _rooms_purge(call: Call) -> Any:
    return call.service.purge_room(call.msg["room_id"])


def _rooms_reorder(call: Call) -> Any:
    return call.service.reorder_rooms(call.msg["room_ids"])


def _candidates(call: Call) -> Any:
    return call.service.entity_candidates(call.msg.get("area_id"))


def _presence_candidates(call: Call) -> Any:
    return call.service.presence_candidates()


def _schedules_get(call: Call) -> Any:
    return call.service.get_schedule(
        call.msg["room_id"], call.msg.get("kind", ScheduleKind.ROOM.value)
    )


def _schedules_set(call: Call) -> Any:
    return call.service.set_schedule(
        call.msg["room_id"],
        call.msg["days"],
        call.msg.get("kind", ScheduleKind.ROOM.value),
        call.msg.get("expected_revision"),
        call.context,
    )


def _schedules_copy_days(call: Call) -> Any:
    return call.service.copy_days(
        call.msg["room_id"],
        call.msg["from_day"],
        call.msg["to_days"],
        call.msg.get("expected_revision"),
        call.context,
    )


def _override_set(call: Call) -> Any:
    return call.service.set_override(
        call.msg["room_id"],
        call.msg["target"],
        call.msg.get("end"),
        context=call.context,
    )


def _override_resume(call: Call) -> Any:
    return call.service.resume(call.msg["room_id"], call.context)


def _resume_all(call: Call) -> Any:
    return call.service.resume_all(call.context)


def _boost_start(call: Call) -> Any:
    return call.service.start_boost(call.msg["room_id"], call.context)


def _mode_set(call: Call) -> Any:
    return call.service.set_mode(call.msg["mode"], call.context)


def _mode_auto(call: Call) -> Any:
    return call.service.set_mode_auto(call.context)


def _settings_get(call: Call) -> Any:
    result = call.service.get_settings()
    if not call.user.is_admin:
        # 04 settings/get: ``presence.rings.home`` only for admins.
        rings = (result["settings"].get("presence") or {}).get("rings")
        if isinstance(rings, dict):
            rings.pop("home", None)
    return result


def _settings_set(call: Call) -> Any:
    nested = call.msg.get("settings")
    update = nested if isinstance(nested, dict) else _changes(call.msg)
    if not update:
        raise InvalidFormatError("a partial settings object is required")
    return call.service.set_settings(update, call.context)


def _notices_ack(call: Call) -> Any:
    return call.service.ack_notice(call.msg["notice"], call.context)


def _notices_reset(call: Call) -> Any:
    return call.service.unack_notice(call.msg["notice"], call.context)


def _suggestions(call: Call) -> Any:
    manager = call.runtime.suggestions
    if manager is None:
        raise NotLoadedError("suggestions are not available")
    return manager


def _suggestions_list(call: Call) -> Any:
    return _suggestions(call).async_list()


def _suggestions_accept(call: Call) -> Any:
    return _suggestions(call).async_accept(
        call.msg["suggestion_id"],
        room_id=call.msg.get("room_id"),
        room=call.msg.get("room"),
    )


def _suggestions_dismiss(call: Call) -> Any:
    return _suggestions(call).async_dismiss(
        call.msg["suggestion_id"], forever=call.msg.get("forever", True)
    )


def _suggestions_rescan(call: Call) -> Any:
    return _suggestions(call).async_rescan(
        areas_import=call.msg.get("areas_import", False)
    )


# --- registration ------------------------------------------------------------------------

_ROOM = {probatio.Required("room_id"): str}


def async_register_commands(hass: HomeAssistant) -> None:
    """Register every ``heatwise/*`` command once per process (04 Registration)."""
    if hass.data.get(_REGISTERED_KEY):
        return
    hass.data[_REGISTERED_KEY] = True
    # heatwise/export and heatwise/import live in websocket_backup (10, 04 Export/import).
    websocket_backup.async_register_commands(hass)
    reg = _register
    revision = {probatio.Optional("expected_revision"): _positive_int}

    # Info and state (Read)
    reg(hass, "heatwise/info", {}, TIER_READ, _info)
    reg(
        hass,
        "heatwise/subscribe",
        {probatio.Optional("ui_version"): str},
        TIER_READ,
        _subscribe,
    )
    reg(hass, "heatwise/state/get", {}, TIER_READ, _state_get)

    # Rooms (configuration)
    reg(
        hass,
        "heatwise/rooms/list",
        {probatio.Optional("include_archived", default=False): bool},
        TIER_READ,
        _rooms_list,
        admin_if=lambda msg: bool(msg.get("include_archived")),
    )
    reg(hass, "heatwise/rooms/get", _ROOM, TIER_READ, _rooms_get)
    reg(hass, "heatwise/rooms/create", _CREATE_FIELDS, TIER_ADMIN, _rooms_create)
    reg(
        hass,
        "heatwise/rooms/update",
        _open_schema({**_ROOM, **revision}),
        TIER_ADMIN,
        _rooms_update,
    )
    reg(hass, "heatwise/rooms/delete", _ROOM, TIER_ADMIN, _rooms_delete)
    reg(
        hass,
        "heatwise/rooms/restore",
        {**_ROOM, probatio.Optional("zones"): [_zone_item()]},
        TIER_ADMIN,
        _rooms_restore,
    )
    reg(hass, "heatwise/rooms/purge", _ROOM, TIER_ADMIN, _rooms_purge)
    reg(
        hass,
        "heatwise/rooms/reorder",
        {probatio.Required("room_ids"): [str]},
        TIER_ADMIN,
        _rooms_reorder,
    )
    reg(
        hass,
        "heatwise/entities/candidates",
        {probatio.Optional("area_id"): str},
        TIER_ADMIN,
        _candidates,
    )
    reg(
        hass,
        "heatwise/presence/candidates",
        {},
        TIER_ADMIN,
        _presence_candidates,
    )

    # Schedules
    kind = {
        probatio.Optional("kind", default="room"): probatio.In(["room", "fallback"])
    }
    reg(hass, "heatwise/schedules/get", {**_ROOM, **kind}, TIER_READ, _schedules_get)
    reg(
        hass,
        "heatwise/schedules/set",
        {**_ROOM, **kind, probatio.Required("days"): dict, **revision},
        TIER_ADMIN,
        _schedules_set,
    )
    reg(
        hass,
        "heatwise/schedules/copy_days",
        {
            **_ROOM,
            probatio.Required("from_day"): str,
            probatio.Required("to_days"): [str],
            **revision,
        },
        TIER_ADMIN,
        _schedules_copy_days,
    )

    # Control (User + POLICY_CONTROL)
    end = {
        probatio.Required("type"): probatio.In(_OVERRIDE_END_TYPES),
        probatio.Optional("duration_min"): _positive_int,
    }
    reg(
        hass,
        "heatwise/rooms/override/set",
        {**_ROOM, probatio.Required("target"): _target, probatio.Optional("end"): end},
        TIER_CONTROL,
        _override_set,
        room_param=True,
    )
    reg(
        hass,
        "heatwise/rooms/override/resume",
        _ROOM,
        TIER_CONTROL,
        _override_resume,
        room_param=True,
    )
    reg(hass, "heatwise/overrides/resume_all", {}, TIER_CONTROL, _resume_all)
    reg(
        hass,
        "heatwise/rooms/boost/start",
        _ROOM,
        TIER_CONTROL,
        _boost_start,
        room_param=True,
    )
    reg(
        hass,
        "heatwise/mode/set",
        {probatio.Required("mode"): probatio.In(_MODES)},
        TIER_CONTROL,
        _mode_set,
    )
    reg(hass, "heatwise/mode/auto", {}, TIER_CONTROL, _mode_auto)

    # Settings and notices
    reg(hass, "heatwise/settings/get", {}, TIER_READ, _settings_get)
    reg(hass, "heatwise/settings/set", _open_schema({}), TIER_ADMIN, _settings_set)
    reg(
        hass,
        "heatwise/notices/ack",
        {probatio.Required("notice"): probatio.In(_NOTICES)},
        TIER_ADMIN,
        _notices_ack,
    )
    reg(
        hass,
        "heatwise/notices/reset",
        {probatio.Required("notice"): probatio.In(_NOTICES)},
        TIER_ADMIN,
        _notices_reset,
    )

    # Suggestions (Admin)
    sid = {probatio.Required("suggestion_id"): str}
    reg(hass, "heatwise/suggestions/list", {}, TIER_ADMIN, _suggestions_list)
    reg(
        hass,
        "heatwise/suggestions/accept",
        {
            **sid,
            probatio.Optional("room_id"): str,
            probatio.Optional("room"): dict,
        },
        TIER_ADMIN,
        _suggestions_accept,
    )
    reg(
        hass,
        "heatwise/suggestions/dismiss",
        {**sid, probatio.Optional("forever", default=True): bool},
        TIER_ADMIN,
        _suggestions_dismiss,
    )
    reg(
        hass,
        "heatwise/suggestions/rescan",
        {probatio.Optional("areas_import", default=False): bool},
        TIER_ADMIN,
        _suggestions_rescan,
    )
