"""Repairs issue helpers (04 § Repairs, "Issues raised by Heatwise").

One place to create and delete the MVP issues, so the coordinator, the engine modules and
later packages (new-device detection, entity-registry listeners, fix flows) all use the
same ``issue_id``, severity and translation keys. Every issue is created with
``config_entry_id = entry.entry_id`` (HA clears it when the entry is removed, NFR-005)
and ``is_persistent = False``; conditions are re-evaluated at every start (04 Mechanics).

Issue ids and translation keys
------------------------------
Static ids use the id as translation key. Ids with a suffix (``<prefix><suffix>``) use the
prefix without its trailing ``_`` as translation key (``zones_unavailable_<room_id>`` ->
``zones_unavailable``), exactly as p5's ``writer``/``lease``/``reconcile`` do, so both
creators replace each other's issue (re-creating the same ``issue_id`` replaces it).
Texts are in ``translations/en.json`` under ``issues.<translation_key>``.

Fix flows
---------
:func:`async_create_fix_flow` (HA's Repairs platform entry point) builds the fix flows of
the three issues 04 marks fixable for the MVP (Repairs table, "Fixable: yes", Phase MVP):

``new_climate_<suggestion_id>``
    Menu: "Add to <room>" (only for an ``add_to_room`` suggestion) / "Create room <area>"
    ("<device>" when ``area_id`` is null) / "Ignore". Add and create call
    ``runtime.suggestions.async_accept``, Ignore ``async_dismiss`` (forever). The issue is
    created by the suggestion manager (``suggestions.py``) with
    ``data = {suggestion_id, kind, entity_id, area_id, target_room_id}``; a failure aborts
    the flow (the issue stays) with the error code as the reason.
``zone_missing_<room_id>``
    Menu: "Remove it from the room" (drops the missing zones and sensors from the room
    through the room operations, FR-118) / "Keep waiting" (ignores the issue, the
    reference stays). The room id comes from the issue id (the coordinator creates the
    issue without ``data``).
``tado_settings_check``
    Confirm step listing the Tado app settings (08 items 1-5); confirming acknowledges the
    notice ``tado_settings`` through the service layer, exactly as ``heatwise/notices/ack``
    does (FR-013).

The flow manager deletes the issue when a flow ends with ``create_entry`` and leaves it
when a flow aborts. Texts are under ``issues.<translation_key>.fix_flow`` in
``translations/en.json`` (menu option labels receive the issue's placeholders).
:data:`FIX_FLOWS_AVAILABLE` is the single switch that makes the helpers below create these
issues ``is_fixable=True``.

Tado settings check (FR-013)
----------------------------
Raised by the coordinator (``HeatwiseCoordinator.evaluate_issues``, at every start and
after every room change) while a ``tado_homekit`` zone exists and ``meta.acknowledged_notices``
has no ``tado_settings``; adding a ``tado_homekit`` zone clears the acknowledgement
(``HeatwiseCoordinator.zones_added``), so the question is asked again. It is acknowledged
by the fix flow here or by ``heatwise/notices/ack`` with ``tado_settings`` (both go through
``HeatwiseService.ack_notice``): the acknowledgement is stored, the issue deleted and the
snapshot notices refreshed. It is listed in ``snapshot.notices[]`` as ``tado_settings``.

Requirements: FR-013 (Tado settings check), FR-116 (new-device Repairs issue), FR-118
(``zone_missing``), FR-229 (``lease_config_invalid``), FR-230 (``lease_renewal_failing``),
FR-238 (``write_failing``), FR-015 (documented Tado settings), NFR-005.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from homeassistant.components.repairs import ConfirmRepairFlow, RepairsFlow
from homeassistant.core import Context, HomeAssistant
from homeassistant.data_entry_flow import FlowResult
from homeassistant.helpers import entity_registry as er, issue_registry as ir
import probatio

from .const import (
    DOMAIN,
    ERR_ENTITY_NOT_ELIGIBLE,
    ERR_NAME_CONFLICT,
    ERR_ROOM_NOT_FOUND,
    ERR_SUGGESTION_NOT_FOUND,
    ERR_ZONE_IN_USE,
    ISSUE_ALL_ZONES_UNAVAILABLE,
    ISSUE_LEASE_CONFIG_INVALID,
    ISSUE_LEASE_RENEWAL_FAILING_PREFIX,
    ISSUE_NEW_CLIMATE_PREFIX,
    ISSUE_TADO_SETTINGS_CHECK,
    ISSUE_TO_NOTICE_ID,
    ISSUE_WRITE_FAILING_PREFIX,
    ISSUE_ZONE_MISSING_PREFIX,
    ISSUE_ZONES_UNAVAILABLE_PREFIX,
    NoticeId,
    SuggestionKind,
)
from .engine.errors import ServiceError
from .models import Room, SnapshotNotice
from .runtime import HeatwiseRuntime
from .suggestions import SuggestionError

__all__ = [
    "FIX_FLOWS_AVAILABLE",
    "async_active_notices",
    "async_clear_all_zones_unavailable",
    "async_clear_lease_config_invalid",
    "async_clear_lease_renewal_failing",
    "async_clear_new_climate",
    "async_clear_tado_settings_check",
    "async_clear_write_failing",
    "async_clear_zone_missing",
    "async_clear_zones_unavailable",
    "async_create_fix_flow",
    "async_raise_all_zones_unavailable",
    "async_raise_lease_config_invalid",
    "async_raise_lease_renewal_failing",
    "async_raise_new_climate",
    "async_raise_tado_settings_check",
    "async_raise_write_failing",
    "async_raise_zone_missing",
    "async_raise_zones_unavailable",
    "notice_severity",
]

# True: ``async_create_fix_flow`` below serves the fixable issues
# (``new_climate_*``, ``zone_missing_*``, ``tado_settings_check``).
FIX_FLOWS_AVAILABLE = True

_SEVERITY_NAMES = {
    ir.IssueSeverity.CRITICAL: "critical",
    ir.IssueSeverity.ERROR: "error",
    ir.IssueSeverity.WARNING: "warning",
}


def _translation_key(prefix: str) -> str:
    return prefix.rstrip("_")


def _create(  # noqa: PLR0917
    hass: HomeAssistant,
    entry_id: str,
    issue_id: str,
    severity: ir.IssueSeverity,
    translation_key: str,
    placeholders: dict[str, str] | None = None,
    *,
    fixable: bool = False,
) -> None:
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=fixable and FIX_FLOWS_AVAILABLE,
        is_persistent=False,
        severity=severity,
        translation_key=translation_key,
        translation_placeholders=placeholders,
        config_entry_id=entry_id,
    )


def _delete(hass: HomeAssistant, issue_id: str) -> None:
    ir.async_delete_issue(hass, DOMAIN, issue_id)


# --- tado_settings_check (WARNING, fixable: confirm = acknowledge) ----------------------


def async_raise_tado_settings_check(hass: HomeAssistant, entry_id: str) -> None:
    """Raise ``tado_settings_check`` (04: first setup / a ``tado_homekit`` zone added)."""
    _create(
        hass,
        entry_id,
        ISSUE_TADO_SETTINGS_CHECK,
        ir.IssueSeverity.WARNING,
        ISSUE_TADO_SETTINGS_CHECK,
        fixable=True,
    )


def async_clear_tado_settings_check(hass: HomeAssistant) -> None:
    """Delete ``tado_settings_check`` (acknowledged)."""
    _delete(hass, ISSUE_TADO_SETTINGS_CHECK)


# --- zone_missing_<room_id> (ERROR, fixable) --------------------------------------------


def async_raise_zone_missing(
    hass: HomeAssistant,
    entry_id: str,
    room_id: str,
    room_name: str,
    entity_ids: Iterable[str],
) -> None:
    """Raise ``zone_missing_<room_id>``: zone/sensor entities left the entity registry."""
    _create(
        hass,
        entry_id,
        f"{ISSUE_ZONE_MISSING_PREFIX}{room_id}",
        ir.IssueSeverity.ERROR,
        _translation_key(ISSUE_ZONE_MISSING_PREFIX),
        {"room": room_name, "entities": ", ".join(sorted(entity_ids))},
        fixable=True,
    )


def async_clear_zone_missing(hass: HomeAssistant, room_id: str) -> None:
    """Delete ``zone_missing_<room_id>``."""
    _delete(hass, f"{ISSUE_ZONE_MISSING_PREFIX}{room_id}")


# --- new_climate_<suggestion_id> (WARNING, fixable) -------------------------------------


def async_raise_new_climate(
    hass: HomeAssistant,
    entry_id: str,
    suggestion_id: str,
    entity_id: str,
    name: str,
) -> None:
    """Raise ``new_climate_<suggestion_id>`` (only with ``new_device_repairs_issue``)."""
    _create(
        hass,
        entry_id,
        f"{ISSUE_NEW_CLIMATE_PREFIX}{suggestion_id}",
        ir.IssueSeverity.WARNING,
        _translation_key(ISSUE_NEW_CLIMATE_PREFIX),
        {"entity_id": entity_id, "name": name},
        fixable=True,
    )


def async_clear_new_climate(hass: HomeAssistant, suggestion_id: str) -> None:
    """Delete ``new_climate_<suggestion_id>`` (accepted, dismissed or withdrawn)."""
    _delete(hass, f"{ISSUE_NEW_CLIMATE_PREFIX}{suggestion_id}")


# --- zones_unavailable_<room_id> / all_zones_unavailable -------------------------------
# p5's reconciler tracks the unavailability durations and raises these itself; these
# helpers create the *same* issues (idempotent) for other callers and for tests.


def async_raise_zones_unavailable(
    hass: HomeAssistant, entry_id: str, room_id: str, room_name: str
) -> None:
    """Raise ``zones_unavailable_<room_id>`` (ERROR, not fixable)."""
    _create(
        hass,
        entry_id,
        f"{ISSUE_ZONES_UNAVAILABLE_PREFIX}{room_id}",
        ir.IssueSeverity.ERROR,
        _translation_key(ISSUE_ZONES_UNAVAILABLE_PREFIX),
        {"room": room_name},
    )


def async_clear_zones_unavailable(hass: HomeAssistant, room_id: str) -> None:
    """Delete ``zones_unavailable_<room_id>``."""
    _delete(hass, f"{ISSUE_ZONES_UNAVAILABLE_PREFIX}{room_id}")


def async_raise_all_zones_unavailable(hass: HomeAssistant, entry_id: str) -> None:
    """Raise ``all_zones_unavailable`` (CRITICAL, not fixable)."""
    _create(
        hass,
        entry_id,
        ISSUE_ALL_ZONES_UNAVAILABLE,
        ir.IssueSeverity.CRITICAL,
        ISSUE_ALL_ZONES_UNAVAILABLE,
    )


def async_clear_all_zones_unavailable(hass: HomeAssistant) -> None:
    """Delete ``all_zones_unavailable``."""
    _delete(hass, ISSUE_ALL_ZONES_UNAVAILABLE)


# --- lease_renewal_failing_<entity_id> / write_failing_<entity_id> -----------------------


def async_raise_lease_renewal_failing(
    hass: HomeAssistant, entry_id: str, entity_id: str
) -> None:
    """Raise ``lease_renewal_failing_<entity_id>`` (ERROR, not fixable)."""
    _create(
        hass,
        entry_id,
        f"{ISSUE_LEASE_RENEWAL_FAILING_PREFIX}{entity_id}",
        ir.IssueSeverity.ERROR,
        _translation_key(ISSUE_LEASE_RENEWAL_FAILING_PREFIX),
        {"entity_id": entity_id},
    )


def async_clear_lease_renewal_failing(hass: HomeAssistant, entity_id: str) -> None:
    """Delete ``lease_renewal_failing_<entity_id>``."""
    _delete(hass, f"{ISSUE_LEASE_RENEWAL_FAILING_PREFIX}{entity_id}")


def async_raise_write_failing(
    hass: HomeAssistant, entry_id: str, entity_id: str
) -> None:
    """Raise ``write_failing_<entity_id>`` (WARNING, not fixable)."""
    _create(
        hass,
        entry_id,
        f"{ISSUE_WRITE_FAILING_PREFIX}{entity_id}",
        ir.IssueSeverity.WARNING,
        _translation_key(ISSUE_WRITE_FAILING_PREFIX),
        {"entity_id": entity_id},
    )


def async_clear_write_failing(hass: HomeAssistant, entity_id: str) -> None:
    """Delete ``write_failing_<entity_id>``."""
    _delete(hass, f"{ISSUE_WRITE_FAILING_PREFIX}{entity_id}")


# --- lease_config_invalid (ERROR, not fixable) --------------------------------------------


def async_raise_lease_config_invalid(
    hass: HomeAssistant, entry_id: str, interval_min: int, timer_min: int
) -> None:
    """Raise ``lease_config_invalid`` (``interval_min > timer_min - 20``)."""
    _create(
        hass,
        entry_id,
        ISSUE_LEASE_CONFIG_INVALID,
        ir.IssueSeverity.ERROR,
        ISSUE_LEASE_CONFIG_INVALID,
        {"interval_min": str(interval_min), "timer_min": str(timer_min)},
    )


def async_clear_lease_config_invalid(hass: HomeAssistant) -> None:
    """Delete ``lease_config_invalid``."""
    _delete(hass, ISSUE_LEASE_CONFIG_INVALID)


# --- Mirroring in the app (04 Repairs: "Every issue is mirrored in the app") -------------


def notice_severity(severity: ir.IssueSeverity | str | None) -> str:
    """Return the lowercase severity name used in ``snapshot.notices[]``."""
    if isinstance(severity, ir.IssueSeverity):
        return _SEVERITY_NAMES[severity]
    return str(severity or "warning")


def async_active_notices(hass: HomeAssistant) -> list[SnapshotNotice]:
    """Return ``snapshot.notices[]`` entries for Heatwise's active Repairs issues.

    ``tado_settings_check`` is listed under its acknowledgement id ``tado_settings``
    (04: known notice ids ``tado_settings``, ``data_reset``).
    """
    registry = ir.async_get(hass)
    out: list[SnapshotNotice] = []
    for (domain, issue_id), issue in sorted(registry.issues.items()):
        if domain != DOMAIN or not getattr(issue, "active", True):
            continue
        out.append(
            {
                "id": ISSUE_TO_NOTICE_ID.get(issue_id, issue_id),
                "severity": notice_severity(issue.severity),
            }
        )
    return out


def acknowledged_notice_ids() -> tuple[str, ...]:
    """Return the ids ``heatwise/notices/ack`` accepts."""
    return tuple(n.value for n in NoticeId)


# --- Fix flows (04 Repairs: "Fix flow" column) -----------------------------------------

# Error codes a fix flow reports as abort reasons (``issues.<key>.fix_flow.abort.<reason>``).
_ABORT_REASONS = frozenset(
    {
        ERR_ENTITY_NOT_ELIGIBLE,
        ERR_NAME_CONFLICT,
        ERR_ROOM_NOT_FOUND,
        ERR_SUGGESTION_NOT_FOUND,
        ERR_ZONE_IN_USE,
    }
)
ABORT_NOT_LOADED = "not_loaded"
ABORT_FAILED = "failed"
ABORT_ROOM_NEEDS_ZONE = "room_needs_zone"
ABORT_KEEP_WAITING = "keep_waiting"


def _abort_reason(code: str) -> str:
    return code if code in _ABORT_REASONS else ABORT_FAILED


def _loaded_runtime(hass: HomeAssistant) -> HeatwiseRuntime | None:
    """Return the runtime of the loaded Heatwise entry (``None`` while not loaded)."""
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    return entries[0].runtime_data if entries else None


def missing_entities(hass: HomeAssistant, room: Room) -> list[str]:
    """Return the room's zone and sensor entities that no longer exist (FR-118).

    "Missing" is the coordinator's rule: neither in the entity registry nor in the state
    machine (``HeatwiseCoordinator.evaluate_issues``).
    """
    registry = er.async_get(hass)
    sensors = room["sensors"]
    referenced = [z["entity_id"] for z in room["zones"]]
    referenced += [e for e in (sensors["temperature"], sensors["humidity"]) if e]
    referenced += list(sensors["window_contacts"])
    return [
        e
        for e in referenced
        if registry.async_get(e) is None and hass.states.get(e) is None
    ]


async def async_create_fix_flow(
    hass: HomeAssistant,
    issue_id: str,
    data: dict[str, str | int | float | None] | None,
) -> RepairsFlow:
    """Create the fix flow of a fixable Heatwise issue (HA Repairs platform hook)."""
    if issue_id.startswith(ISSUE_NEW_CLIMATE_PREFIX):
        return NewClimateFixFlow(data)
    if issue_id.startswith(ISSUE_ZONE_MISSING_PREFIX):
        return ZoneMissingFixFlow()
    if issue_id == ISSUE_TADO_SETTINGS_CHECK:
        return TadoSettingsFixFlow()
    return ConfirmRepairFlow()


def _issue_placeholders(hass: HomeAssistant, issue_id: str) -> dict[str, str] | None:
    """Return the issue's placeholders (menu labels such as "Add to {room}" use them)."""
    issue = ir.async_get(hass).async_get_issue(DOMAIN, issue_id)
    return dict(issue.translation_placeholders or {}) if issue else None


class NewClimateFixFlow(RepairsFlow):
    """``new_climate_<suggestion_id>``: add to the room / create a room / ignore."""

    def __init__(self, data: dict[str, str | int | float | None] | None) -> None:
        """Keep the issue data (``suggestion_id``, ``kind``, ``target_room_id`` ...)."""
        self._issue_data = data or {}

    @property
    def _suggestion_id(self) -> str:
        found = self._issue_data.get("suggestion_id")
        if isinstance(found, str):
            return found
        return self.issue_id.removeprefix(ISSUE_NEW_CLIMATE_PREFIX)

    async def async_step_init(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Show the menu; "Add to <room>" only for an ``add_to_room`` suggestion."""
        options = ["create", "ignore"]
        if self._issue_data.get("kind") == SuggestionKind.ADD_TO_ROOM.value:
            options.insert(0, "add")
        return self.async_show_menu(
            step_id="init",
            menu_options=options,
            description_placeholders=_issue_placeholders(self.hass, self.issue_id),
        )

    async def async_step_add(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Add the thermostat to the suggested room (04 ``suggestions/accept``)."""
        return await self._async_accept(create=False)

    async def async_step_create(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Create a room for the thermostat with the suggestion's defaults."""
        return await self._async_accept(create=True)

    async def async_step_ignore(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Ignore the thermostat (``suggestions/dismiss`` forever; FR-115)."""
        runtime = _loaded_runtime(self.hass)
        if runtime is None or runtime.suggestions is None:
            return self.async_abort(reason=ABORT_NOT_LOADED)
        try:
            await runtime.suggestions.async_dismiss(self._suggestion_id, forever=True)
        except SuggestionError as err:
            return self.async_abort(reason=_abort_reason(err.code))
        return self.async_create_entry(data={})

    async def _async_accept(self, *, create: bool) -> FlowResult:
        runtime = _loaded_runtime(self.hass)
        if runtime is None or runtime.suggestions is None:
            return self.async_abort(reason=ABORT_NOT_LOADED)
        try:
            # ``room={}`` forces "create a room" even for an ``add_to_room`` suggestion;
            # without it the suggestion's own kind decides.
            await runtime.suggestions.async_accept(
                self._suggestion_id, room={} if create else None
            )
        except (SuggestionError, ServiceError) as err:
            return self.async_abort(reason=_abort_reason(err.code))
        return self.async_create_entry(data={})


class ZoneMissingFixFlow(RepairsFlow):
    """``zone_missing_<room_id>``: remove the missing entities / keep waiting (FR-118)."""

    @property
    def _room_id(self) -> str:
        return self.issue_id.removeprefix(ISSUE_ZONE_MISSING_PREFIX)

    async def async_step_init(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Show the two choices; the issue's placeholders list the entities."""
        return self.async_show_menu(
            step_id="init",
            menu_options=["remove", "keep"],
            description_placeholders=_issue_placeholders(self.hass, self.issue_id),
        )

    async def async_step_keep(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Keep the references and wait: the issue is ignored (dismissed), not deleted."""
        ir.async_ignore_issue(self.hass, DOMAIN, self.issue_id, True)
        return self.async_abort(reason=ABORT_KEEP_WAITING)

    async def async_step_remove(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Remove the missing zones and sensors from the room (``rooms/update``)."""
        runtime = _loaded_runtime(self.hass)
        if runtime is None or runtime.coordinator is None:
            return self.async_abort(reason=ABORT_NOT_LOADED)
        room = runtime.data["rooms"].get(self._room_id)
        if room is None or room["deleted_at"] is not None:
            return self.async_create_entry(data={})  # room gone: nothing left to fix
        changes = _changes_without(room, set(missing_entities(self.hass, room)))
        if changes is None:
            return self.async_abort(reason=ABORT_ROOM_NEEDS_ZONE)
        if changes:
            try:
                await runtime.coordinator.rooms.async_update_room(
                    room["id"], changes, context=Context()
                )
            except ServiceError as err:
                return self.async_abort(reason=_abort_reason(err.code))
        return self.async_create_entry(data={})


def _changes_without(room: Room, missing: set[str]) -> dict[str, Any] | None:
    """Return the ``rooms/update`` changes that drop ``missing`` from ``room``.

    ``{}`` when nothing of the room is missing; ``None`` when every zone is missing (a
    room needs at least one zone, 04 rooms map). A missing primary zone returns the room
    to ``zone_write_mode`` ``all``.
    """
    changes: dict[str, Any] = {}
    zones = [z for z in room["zones"] if z["entity_id"] not in missing]
    if len(zones) != len(room["zones"]):
        if not zones:
            return None
        changes["zones"] = zones
        if room["primary_zone"] in missing:
            changes["zone_write_mode"] = "all"
    sensors = room["sensors"]
    kept = {
        "temperature": (
            None if sensors["temperature"] in missing else sensors["temperature"]
        ),
        "humidity": None if sensors["humidity"] in missing else sensors["humidity"],
        "window_contacts": [c for c in sensors["window_contacts"] if c not in missing],
    }
    if kept != dict(sensors):
        changes["sensors"] = kept
    return changes


class TadoSettingsFixFlow(RepairsFlow):
    """``tado_settings_check``: confirm the checklist = acknowledge ``tado_settings``."""

    async def async_step_init(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """Go straight to the confirm step."""
        return await self.async_step_confirm()

    async def async_step_confirm(
        self, user_input: dict[str, str] | None = None
    ) -> FlowResult:
        """List the Tado app settings; Submit acknowledges them (FR-013)."""
        if user_input is None:
            return self.async_show_form(
                step_id="confirm", data_schema=probatio.Schema({})
            )
        runtime = _loaded_runtime(self.hass)
        if runtime is None or runtime.coordinator is None:
            return self.async_abort(reason=ABORT_NOT_LOADED)
        # Same path as ``heatwise/notices/ack``: stores the acknowledgement, deletes the
        # issue and refreshes the notices in the app.
        runtime.coordinator.service.ack_notice(NoticeId.TADO_SETTINGS.value, Context())
        return self.async_create_entry(data={})
