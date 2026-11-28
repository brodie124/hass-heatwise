"""``heatwise/export`` and ``heatwise/import`` (04 § Export, import, diagnostics).

Both commands are **admin only** (10 IM-1, NFR-011): ``@require_admin`` raises
``Unauthorized``, which reaches the client as error ``unauthorized``. The commands are
thin: the work is done by :mod:`.backup` (document building, validation, planning) and
``coordinator.async_apply_import`` (swap, immediate save, runtime room changes,
reconciliation with trigger ``import``).

Errors (04 § Conventions): ``not_loaded`` (no loaded entry), ``import_invalid`` with
``data.violations[]`` and ``import_unsupported_version`` (``data.format_version``,
``data.supported_format_version``); malformed parameters are ``invalid_format`` (schema).
HA's ``send_error`` cannot carry ``data``, so errors are sent as
``{code, message, data}`` results exactly like the other commands of the catalogue.

The orchestrator wires this module with one line in ``websocket_api.async_register_commands``::

    websocket_backup.async_register_commands(hass)
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
from homeassistant.components.websocket_api import messages
from homeassistant.core import HomeAssistant, callback
import probatio as vol

from .backup import IMPORT_MODES, async_export, async_import
from .const import DOMAIN, ERR_NOT_LOADED
from .engine.errors import ServiceError

if TYPE_CHECKING:
    from .runtime import HeatwiseRuntime

_LOGGER = logging.getLogger(__name__)

__all__ = ["async_register_commands"]


@callback
def async_register_commands(hass: HomeAssistant) -> None:
    """Register ``heatwise/export`` and ``heatwise/import`` (call once per process)."""
    websocket_api.async_register_command(hass, _ws_export)
    websocket_api.async_register_command(hass, _ws_import)


def _runtime(hass: HomeAssistant) -> HeatwiseRuntime | None:
    """Return the runtime of the loaded entry, or ``None`` (04 Registration)."""
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        runtime = getattr(entry, "runtime_data", None)
        if runtime is not None and runtime.coordinator is not None:
            return runtime
    return None


def _send_error(
    connection: websocket_api.ActiveConnection,
    msg_id: int,
    code: str,
    message: str,
    data: dict[str, Any] | None = None,
) -> None:
    """Send ``{code, message, data?}`` (HA's ``send_error`` has no ``data`` argument)."""
    payload = messages.error_message(msg_id, code, message)
    if data is not None:
        payload["error"]["data"] = data
    connection.send_message(messages.message_to_json_bytes(payload))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "heatwise/export",
        vol.Optional("include_archived", default=False): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_export(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return the export document per 10 § JSON export format (FR-801, FR-802)."""
    runtime = _runtime(hass)
    if runtime is None:
        _send_error(connection, msg["id"], ERR_NOT_LOADED, "Heatwise is not loaded")
        return
    connection.send_result(
        msg["id"], async_export(runtime, include_archived=msg["include_archived"])
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "heatwise/import",
        vol.Required("document"): dict,
        vol.Required("mode"): vol.In(IMPORT_MODES),
        vol.Optional("entity_map"): vol.Any(None, {str: vol.Any(None, str)}),
        vol.Optional("dry_run", default=True): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_import(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Dry run -> ``{summary, remap_required, warnings}``; real run -> ``{summary}``.

    Validation covers the whole document before anything changes (IM-4); the real run
    saves immediately and leaves the zones to the reconciliation (IM-8, FR-802, FR-803).
    """
    runtime = _runtime(hass)
    if runtime is None:
        _send_error(connection, msg["id"], ERR_NOT_LOADED, "Heatwise is not loaded")
        return
    try:
        result = await async_import(
            hass,
            runtime,
            document=msg["document"],
            mode=msg["mode"],
            entity_map=msg.get("entity_map"),
            dry_run=msg["dry_run"],
            context=connection.context(msg),
        )
    except ServiceError as err:
        _send_error(connection, msg["id"], err.code, err.message, err.data)
        return
    connection.send_result(msg["id"], result)
