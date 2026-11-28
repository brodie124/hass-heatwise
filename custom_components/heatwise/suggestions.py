"""New-device detection: the suggestion manager.

Spec: ``docs/04-ha-integration.md`` § New-device detection (Event sources, Evaluation,
Lifecycle, Entity renames and removals), § ``suggestions`` object, § WebSocket commands
(Suggestions), § Repairs (``new_climate_<suggestion_id>``, ``zone_missing_<room_id>``).
Requirements: FR-113 (listen to registry updates, create a suggestion, including for an
entity with no area, FR-124), FR-114 (``add_to_room`` vs ``new_room``), FR-115
(accept / dismiss once / ignore; an ignored entity returns only when its effective area
changes), FR-116 (optional fixable Repairs issue, deleted on accept/dismiss/withdrawal),
FR-117 (entity rename rewrites every reference), FR-118 (removed zone or sensor keeps its
reference and raises ``zone_missing_<room_id>``), FR-124 (no-area devices become
``new_room`` suggestions with ``area_id`` null, named after the device).

Wiring (done by the orchestrator in ``__init__.py``)
---------------------------------------------------
In ``async_setup_entry`` after the Store is loaded and the coordinator/room operations
exist::

    manager = SuggestionManager(
        hass,
        runtime,                      # HeatwiseRuntime: .data (live Store data) + saves
        entry_id=entry.entry_id,      # Repairs issues are attached to the entry
        create_room=room_ops.create,  # async (params: dict) -> Room (04 rooms/create)
        update_room=room_ops.update,  # async (room_id: str, changes: dict) -> Room
        on_change=coordinator.push_suggestions,   # sync callback, no args
        on_entity_renamed=coordinator.entity_renamed,   # optional, (old, new)
    )
    runtime.suggestions = manager
    await manager.async_start()
    entry.async_on_unload(manager.async_stop)   # or ``await manager.async_stop()``

``async_stop`` is a coroutine; unload order: stop the manager before the Store flush.

Injected callables (this module imports no p8 module)
-----------------------------------------------------
``create_room(params)``: ``params`` are the 04 ``heatwise/rooms/create`` parameters:
``name``, ``zones`` (list of ``{"entity_id", "profile"}``), ``area_id`` (str | None),
``sensors`` (``{"temperature", "humidity", "window_contacts"}``, only for suggestions with
an area), ``from_suggestion_id``, plus anything the admin passed as ``room`` (which
overrides the defaults). ``update_room(room_id, changes)``: ``changes`` is
``{"zones": <the room's current zones + the new one>}`` as a full replacement list of
``{"entity_id", "profile"}``. Both return the room (any JSON-able value; it becomes the
``room`` of the ``suggestions/accept`` result) and raise their own errors (``zone_in_use``,
``name_conflict``, ...), which propagate unchanged and leave the suggestion pending.

Operations (shaped for the 04 ``heatwise/suggestions/*`` commands)
------------------------------------------------------------------
``async_list()`` -> ``{pending: [...], ignored_count}``; ``async_accept(suggestion_id,
room_id=None, room=None)`` -> ``{room}``; ``async_dismiss(suggestion_id, forever=True)``
-> ``{}``; ``async_rescan(areas_import=False)`` -> ``{pending}``;
``async_defaults(suggestion_id)`` -> the pre-filled create parameters (for the UI's accept
form). Unknown ids raise :class:`SuggestionError` with ``code == "suggestion_not_found"``.

Repairs issues (translations are owned by p8 / wave 4; see the commit message)
-----------------------------------------------------------------------------
``new_climate_<suggestion_id>``: ``translation_key`` ``new_climate_add_to_room`` /
``new_climate_new_room`` / ``new_climate_no_area``; placeholders ``device``, ``entity_id``,
``area``, ``room``; ``data`` ``{suggestion_id, kind, entity_id, area_id, target_room_id}``
(the fix flow accepts or dismisses through this manager). ``zone_missing_<room_id>``:
``translation_key`` ``zone_missing``; placeholders ``room``, ``entities``; ``data``
``{room_id}``. Issues are created with ``config_entry_id`` and ``is_persistent=False``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterable
import logging
from typing import Any, Final
import uuid

from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.start import async_at_started

from . import discovery
from .const import (
    DOMAIN,
    ERR_ROOM_NOT_FOUND,
    ERR_SUGGESTION_NOT_FOUND,
    ISSUE_NEW_CLIMATE_PREFIX,
    ISSUE_ZONE_MISSING_PREFIX,
    SUGGESTION_DETECTION_DEBOUNCE_S,
    SUGGESTIONS_PENDING_MAX,
    IgnoreReason,
    SuggestionKind,
)
from .models import PendingSuggestion, Room
from .runtime import HeatwiseRuntime
from .store import utc_now_iso

_LOGGER = logging.getLogger(__name__)

type CreateRoom = Callable[[dict[str, Any]], Awaitable[Any]]
type UpdateRoom = Callable[[str, dict[str, Any]], Awaitable[Any]]

# 04 Event sources: entity ``update`` events matter when these keys changed.
_ENTITY_UPDATE_KEYS: Final = frozenset({"area_id", "device_id", "disabled_by"})

TRANSLATION_ADD_TO_ROOM: Final = "new_climate_add_to_room"
TRANSLATION_NEW_ROOM: Final = "new_climate_new_room"
TRANSLATION_NO_AREA: Final = "new_climate_no_area"
TRANSLATION_ZONE_MISSING: Final = "zone_missing"


class SuggestionError(Exception):
    """A suggestion operation failed; ``code`` is the 04 error code."""

    def __init__(self, code: str, message: str | None = None) -> None:
        """Create the error with a 04 domain error ``code``."""
        super().__init__(message or code)
        self.code = code


@callback
def _entity_event_filter(data: dict[str, Any]) -> bool:
    """Cheap pre-filter for ``entity_registry_updated`` (04 Event sources)."""
    if data["action"] != "update":
        return True  # create / remove
    return "old_entity_id" in data or bool(
        _ENTITY_UPDATE_KEYS.intersection(data.get("changes", ()))
    )


@callback
def _device_event_filter(data: dict[str, Any]) -> bool:
    """Cheap pre-filter for ``device_registry_updated`` (04 Event sources)."""
    return data["action"] == "update" and "area_id" in data.get("changes", ())


class SuggestionManager:
    """Maintains ``suggestions`` in the Store, its Repairs issues and the operations."""

    def __init__(
        self,
        hass: HomeAssistant,
        runtime: HeatwiseRuntime,
        *,
        entry_id: str,
        create_room: CreateRoom,
        update_room: UpdateRoom,
        on_change: Callable[[], None] | None = None,
        on_entity_renamed: Callable[[str, str], None] | None = None,
        manage_zone_missing_issues: bool = True,
    ) -> None:
        """Create the manager (nothing is listened to until :meth:`async_start`)."""
        self._hass = hass
        self._runtime = runtime
        self._entry_id = entry_id
        self._create_room = create_room
        self._update_room = update_room
        self._on_change = on_change
        self._on_entity_renamed = on_entity_renamed
        self._manage_zone_missing = manage_zone_missing_issues

        self._unsubs: list[CALLBACK_TYPE] = []
        self._timer: CALLBACK_TYPE | None = None
        self._dirty: set[str] = set()
        self._lock = asyncio.Lock()
        # Runtime-only state (reset on restart, 04 does not persist it):
        # entity -> effective area at "dismiss once"; skipped until the area changes
        # or an explicit rescan.
        self._dismissed_once: dict[str, str | None] = {}
        # sibling climate -> suggestion id it is folded into (rescan areas_import).
        self._folded: dict[str, str] = {}
        # room_id -> missing entity ids with a raised zone_missing issue.
        self._zone_missing: dict[str, frozenset[str]] = {}
        self._started = False

    # --- Store access --------------------------------------------------------------

    @property
    def _suggestions(self) -> dict[str, Any]:
        data = self._runtime.data
        return data.setdefault("suggestions", {"pending": [], "ignored": []})  # type: ignore[call-overload]

    @property
    def _pending(self) -> list[PendingSuggestion]:
        return self._suggestions["pending"]

    @property
    def _ignored(self) -> list[dict[str, Any]]:
        return self._suggestions["ignored"]

    def _active_rooms(self) -> list[Room]:
        return sorted(
            (
                r
                for r in self._runtime.data["rooms"].values()
                if r["deleted_at"] is None
            ),
            key=lambda r: (r["sort_order"], r["name"].casefold()),
        )

    def _changed(self, *, notify: bool = True) -> None:
        self._runtime.async_schedule_save()
        if notify and self._on_change is not None:
            self._on_change()

    # --- Lifecycle -----------------------------------------------------------------

    async def async_start(self) -> None:
        """Listen to both registries and run the first full evaluation once HA started."""
        if self._started:
            return
        self._started = True
        bus = self._hass.bus
        self._unsubs.append(
            bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                self._handle_entity_event,
                event_filter=_entity_event_filter,
            )
        )
        self._unsubs.append(
            bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                self._handle_device_event,
                event_filter=_device_event_filter,
            )
        )
        # 04: the full evaluation runs once after ``async_at_started``.
        self._unsubs.append(async_at_started(self._hass, self._at_started))

    async def async_stop(self) -> None:
        """Remove the listeners and the pending debounce timer (issues are kept)."""
        self._started = False
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()
        if self._timer is not None:
            self._timer()
            self._timer = None
        self._dirty.clear()

    @callback
    def _at_started(self, hass: HomeAssistant) -> None:
        if not self._started:
            return
        self._evaluate_all()
        self._sync_issues()
        self._sync_zone_missing()

    # --- Registry events (04 Event sources) -----------------------------------------

    @callback
    def _handle_entity_event(self, event: Event[Any]) -> None:
        data = event.data
        action = data["action"]
        entity_id: str = data["entity_id"]
        registry = er.async_get(self._hass)

        if action == "update" and (old_id := data.get("old_entity_id")):
            self._rename(old_id, entity_id)

        if action == "remove":
            self._on_entity_removed(entity_id)
            return

        if action == "create":
            if any(entity_id in missing for missing in self._zone_missing.values()):
                self._sync_zone_missing()
            if entity_id.startswith("climate."):
                self._queue(entity_id)
            return

        # update: area / device / disabled changes of a (renamed) entity
        changes: dict[str, Any] = data.get("changes", {})
        entry = registry.async_get(entity_id)
        if entry is None or entry.domain != discovery.CLIMATE_DOMAIN:
            return
        if self._entity_area_changed(entry, changes):
            self._area_changed(entity_id)
        self._queue(entity_id)

    @callback
    def _handle_device_event(self, event: Event[Any]) -> None:
        """A device area change reaches entities that inherit it (no entity event)."""
        registry = er.async_get(self._hass)
        device_id: str = event.data["device_id"]
        # A child device inherits its parent's area without an event of its own (HA
        # 2026.11 device registry), so the entities of the children are affected too.
        device_ids = [
            device_id,
            *(
                child.id
                for child in dr.async_entries_for_parent_device(
                    dr.async_get(self._hass), device_id
                )
            ),
        ]
        for entry in (
            e
            for did in device_ids
            for e in er.async_entries_for_device(
                registry, did, include_disabled_entities=True
            )
        ):
            if entry.domain != discovery.CLIMATE_DOMAIN or entry.area_id is not None:
                continue  # own area set: the effective area is unchanged
            self._area_changed(entry.entity_id)
            self._queue(entry.entity_id)

    def _entity_area_changed(
        self, entry: er.RegistryEntry, changes: dict[str, Any]
    ) -> bool:
        """Return whether the entity's *effective* area differs from before the update."""
        if "device_id" in changes:
            return True
        if "area_id" not in changes:
            return False
        device = (
            dr.async_get(self._hass).async_get(entry.device_id)
            if entry.device_id
            else None
        )
        inherited = (
            dr.async_get_effective_area_id(self._hass, device) if device else None
        )
        old = changes["area_id"] or inherited
        new = entry.area_id or inherited
        return old != new

    def _area_changed(self, entity_id: str) -> None:
        """Effective area changed: an ignored / dismissed-once entity may return (FR-115)."""
        self._dismissed_once.pop(entity_id, None)
        before = len(self._ignored)
        self._suggestions["ignored"] = [
            i for i in self._ignored if i["entity_id"] != entity_id
        ]
        if len(self._ignored) != before:
            self._changed()

    @callback
    def _queue(self, entity_id: str) -> None:
        """Debounce evaluation of ``entity_id`` by 5 s (04 Event sources)."""
        self._dirty.add(entity_id)
        if self._timer is None:
            self._timer = async_call_later(
                self._hass, SUGGESTION_DETECTION_DEBOUNCE_S, self._on_timer
            )

    @callback
    def _on_timer(self, _now: Any) -> None:
        self._timer = None
        dirty, self._dirty = self._dirty, set()
        if not self._started:
            return
        self._evaluate(dirty)
        self._sync_issues()

    # --- Rename and removal (04 Entity renames and removals; FR-117, FR-118) ----------

    def _rename(self, old: str, new: str) -> None:
        """Rewrite every reference to ``old`` in rooms, zone_state, overrides, suggestions."""
        data = self._runtime.data
        touched = False

        def swap(value: str | None) -> str | None:
            nonlocal touched
            if value == old:
                touched = True
                return new
            return value

        for room in data["rooms"].values():
            for zone in room["zones"]:
                zone["entity_id"] = swap(zone["entity_id"]) or zone["entity_id"]
            room["primary_zone"] = swap(room["primary_zone"])
            sensors = room["sensors"]
            sensors["temperature"] = swap(sensors["temperature"])
            sensors["humidity"] = swap(sensors["humidity"])
            sensors["window_contacts"] = [
                swap(c) or c for c in sensors["window_contacts"]
            ]
        if old in data["zone_state"]:
            data["zone_state"][new] = data["zone_state"].pop(old)
            touched = True
        for override in data["overrides"].values():
            override["origin_zone"] = swap(override["origin_zone"])
        for pending in self._pending:
            pending["entity_id"] = swap(pending["entity_id"]) or pending["entity_id"]
        for ignored in self._ignored:
            ignored["entity_id"] = swap(ignored["entity_id"]) or ignored["entity_id"]
        if old in self._dismissed_once:
            self._dismissed_once[new] = self._dismissed_once.pop(old)
        if old in self._folded:  # keyed by sibling entity; values are suggestion ids
            self._folded[new] = self._folded.pop(old)
        for room_id, missing in list(self._zone_missing.items()):
            if old in missing:
                self._zone_missing[room_id] = frozenset(
                    new if e == old else e for e in missing
                )
        if touched:
            self._runtime.async_schedule_save()  # delayed save, no other effect (04)
            if self._on_entity_renamed is not None:
                self._on_entity_renamed(old, new)
            self._sync_zone_missing()
            self._notify()

    def _notify(self) -> None:
        if self._on_change is not None:
            self._on_change()

    def _on_entity_removed(self, entity_id: str) -> None:
        """Withdraw the suggestion and forget the ignore; raise zone_missing (FR-118)."""
        changed = self._withdraw(entity_id)
        self._dismissed_once.pop(entity_id, None)
        self._folded.pop(entity_id, None)
        before = len(self._ignored)
        self._suggestions["ignored"] = [
            i for i in self._ignored if i["entity_id"] != entity_id
        ]
        if changed or len(self._ignored) != before:
            self._changed()
        self._sync_zone_missing()

    # --- Evaluation (04 Evaluation) ---------------------------------------------------

    def _evaluate_all(self) -> None:
        """Full evaluation: every candidate climate entity and every pending suggestion."""
        registry = er.async_get(self._hass)
        entity_ids = {
            e.entity_id
            for e in registry.entities.values()
            if discovery.is_candidate_entry(e)
        }
        entity_ids.update(p["entity_id"] for p in self._pending)
        self._evaluate(entity_ids)

    def _evaluate(self, entity_ids: Iterable[str]) -> None:
        registry = er.async_get(self._hass)
        used = discovery.zones_in_use(self._runtime.data)
        changed = False
        for entity_id in sorted(set(entity_ids)):
            entry = registry.async_get(entity_id)
            candidate = (
                discovery.candidate_for_entry(self._hass, entry, used)
                if entry is not None
                else None
            )
            if candidate is None or candidate.assigned_room_id is not None:
                # Withdrawn: entity removed, disabled, not eligible or now a zone.
                changed |= self._withdraw(entity_id)
                continue
            changed |= self._evaluate_candidate(candidate)
        if changed:
            self._changed()

    def rooms_changed(self, room: Room) -> None:
        """Withdraw suggestions for zones a room now holds (FR-115/FR-116).

        Called on room ``created``/``updated``/``restored``: a room created through
        ``heatwise/rooms/create`` (``from_suggestion_id``) or an entity moved into a room
        by hand must not stay suggested until the next registry event.
        """
        if self._started:
            self._evaluate(z["entity_id"] for z in room["zones"])

    def _evaluate_candidate(self, candidate: discovery.ClimateCandidate) -> bool:
        entity_id = candidate.entity_id
        pending = self._find_pending(entity_id)
        if pending is None:
            if any(i["entity_id"] == entity_id for i in self._ignored):
                return False  # ignored until the effective area changes (FR-115)
            if entity_id in self._dismissed_once and (
                self._dismissed_once[entity_id] == candidate.area_id
            ):
                return False
            folded_into = self._folded.get(entity_id)
            if folded_into is not None:
                if self._get(folded_into) is not None:
                    return False
                del self._folded[entity_id]
            if len(self._pending) >= SUGGESTIONS_PENDING_MAX:
                _LOGGER.warning("Too many pending suggestions; %s not added", entity_id)
                return False

        target = self._target_room(candidate.area_id)
        kind = SuggestionKind.ADD_TO_ROOM if target else SuggestionKind.NEW_ROOM
        target_id = target["id"] if target else None

        if pending is None:
            pending = PendingSuggestion(
                id=str(uuid.uuid4()),
                entity_id=entity_id,
                area_id=candidate.area_id,
                target_room_id=target_id,
                kind=kind.value,  # type: ignore[typeddict-item]
                detected_at=utc_now_iso(),
                issue_id=None,
            )
            self._pending.append(pending)
            if self._repairs_enabled():
                self._raise_issue(pending, candidate)
            return True

        # Re-evaluate in place: keep the id, take new area / kind / target (04).
        if (
            pending["area_id"] == candidate.area_id
            and pending["kind"] == kind.value
            and pending["target_room_id"] == target_id
        ):
            return False
        pending["area_id"] = candidate.area_id
        pending["kind"] = kind.value  # type: ignore[typeddict-item]
        pending["target_room_id"] = target_id
        if pending["issue_id"] is not None or self._repairs_enabled():
            self._delete_issue(pending)
            if self._repairs_enabled():
                self._raise_issue(pending, candidate)
        return True

    def _target_room(self, area_id: str | None) -> Room | None:
        """First active room (room order) whose ``area_id`` is ``area_id``."""
        if area_id is None:
            return None
        return next((r for r in self._active_rooms() if r["area_id"] == area_id), None)

    def _find_pending(self, entity_id: str) -> PendingSuggestion | None:
        return next((p for p in self._pending if p["entity_id"] == entity_id), None)

    def _get(self, suggestion_id: str) -> PendingSuggestion | None:
        return next((p for p in self._pending if p["id"] == suggestion_id), None)

    def _withdraw(self, entity_id: str) -> bool:
        """Remove the pending suggestion of ``entity_id`` and its issue; True if any."""
        pending = self._find_pending(entity_id)
        if pending is None:
            return False
        self._remove_pending(pending)
        return True

    def _remove_pending(self, pending: PendingSuggestion) -> None:
        self._delete_issue(pending)
        self._suggestions["pending"] = [p for p in self._pending if p is not pending]
        for sibling, target in list(self._folded.items()):
            if target == pending["id"]:
                del self._folded[sibling]

    # --- Repairs issues (04 Repairs) --------------------------------------------------

    def _repairs_enabled(self) -> bool:
        general = self._runtime.data["settings"]["general"]
        return bool(general.get("new_device_repairs_issue", False))

    def _issue_id(self, pending: PendingSuggestion) -> str:
        return f"{ISSUE_NEW_CLIMATE_PREFIX}{pending['id']}"

    def _raise_issue(
        self,
        pending: PendingSuggestion,
        candidate: discovery.ClimateCandidate | None = None,
    ) -> None:
        registry = er.async_get(self._hass)
        if candidate is None:
            entry = registry.async_get(pending["entity_id"])
            candidate = (
                discovery.candidate_for_entry(self._hass, entry, {})
                if entry is not None
                else None
            )
        target = (
            self._runtime.data["rooms"].get(pending["target_room_id"])
            if pending["target_room_id"]
            else None
        )
        if pending["kind"] == SuggestionKind.ADD_TO_ROOM.value:
            key = TRANSLATION_ADD_TO_ROOM
        elif pending["area_id"] is None:
            key = TRANSLATION_NO_AREA
        else:
            key = TRANSLATION_NEW_ROOM
        issue_id = self._issue_id(pending)
        ir.async_create_issue(
            self._hass,
            DOMAIN,
            issue_id,
            is_fixable=True,
            is_persistent=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=key,
            translation_placeholders={
                "entity_id": pending["entity_id"],
                "device": candidate.device_name if candidate else pending["entity_id"],
                "area": (candidate.area_name if candidate else None) or "",
                "room": target["name"] if target else "",
            },
            data={
                "suggestion_id": pending["id"],
                "kind": pending["kind"],
                "entity_id": pending["entity_id"],
                "area_id": pending["area_id"],
                "target_room_id": pending["target_room_id"],
            },
            config_entry_id=self._entry_id,
        )
        pending["issue_id"] = issue_id

    def _delete_issue(self, pending: PendingSuggestion) -> None:
        ir.async_delete_issue(self._hass, DOMAIN, self._issue_id(pending))
        pending["issue_id"] = None

    @callback
    def async_sync_issues(self) -> None:
        """Raise or delete the ``new_climate_*`` issues after ``settings/set`` (FR-116).

        ``general.new_device_repairs_issue`` is a runtime setting: switching it on must
        give the suggestions that are already pending their issue, and switching it off
        must remove the issues, without waiting for the next start or rescan.
        """
        if self._started:
            self._sync_issues()

    def _sync_issues(self) -> None:
        """Make the issues match ``new_device_repairs_issue`` (re-created at every start)."""
        enabled = self._repairs_enabled()
        issues = ir.async_get(self._hass)
        changed = False
        for pending in self._pending:
            exists = issues.async_get_issue(DOMAIN, self._issue_id(pending)) is not None
            if enabled and (not exists or pending["issue_id"] is None):
                self._raise_issue(pending)
                changed = True
            elif not enabled and (exists or pending["issue_id"] is not None):
                self._delete_issue(pending)
                changed = True
        if changed:
            self._runtime.async_schedule_save()

    def _sync_zone_missing(self) -> None:
        """Raise / clear ``zone_missing_<room_id>`` (FR-118); references are kept."""
        if not self._manage_zone_missing:
            return
        registry = er.async_get(self._hass)
        missing_now: dict[str, frozenset[str]] = {}
        for room in self._active_rooms():
            refs = [z["entity_id"] for z in room["zones"]]
            sensors = room["sensors"]
            refs += [s for s in (sensors["temperature"], sensors["humidity"]) if s]
            refs += sensors["window_contacts"]
            missing = frozenset(
                e
                for e in refs
                if registry.async_get(e) is None and self._hass.states.get(e) is None
            )
            if missing:
                missing_now[room["id"]] = missing
        for room_id in set(self._zone_missing) - set(missing_now):
            ir.async_delete_issue(
                self._hass, DOMAIN, f"{ISSUE_ZONE_MISSING_PREFIX}{room_id}"
            )
        rooms = self._runtime.data["rooms"]
        for room_id, missing in missing_now.items():
            if self._zone_missing.get(room_id) == missing:
                continue
            ir.async_create_issue(
                self._hass,
                DOMAIN,
                f"{ISSUE_ZONE_MISSING_PREFIX}{room_id}",
                is_fixable=True,
                is_persistent=False,
                severity=ir.IssueSeverity.ERROR,
                translation_key=TRANSLATION_ZONE_MISSING,
                translation_placeholders={
                    "room": rooms[room_id]["name"],
                    "entities": ", ".join(sorted(missing)),
                },
                data={"room_id": room_id},
                config_entry_id=self._entry_id,
            )
        self._zone_missing = missing_now

    # --- Operations (04 heatwise/suggestions/*) ---------------------------------------

    def _view(self, pending: PendingSuggestion) -> dict[str, Any]:
        """Return a pending suggestion with entity, device and area names (04 list)."""
        entry = er.async_get(self._hass).async_get(pending["entity_id"])
        area_id = pending["area_id"]
        return {
            **pending,
            "entity_name": (
                discovery.entity_name(self._hass, entry)
                if entry
                else pending["entity_id"]
            ),
            "device_name": (
                discovery.device_name_for(self._hass, entry)
                if entry
                else pending["entity_id"]
            ),
            "area_name": discovery.area_name(self._hass, area_id),
        }

    def async_list(self) -> dict[str, Any]:
        """``heatwise/suggestions/list`` result: ``{pending, ignored_count}``."""
        return {
            "pending": [self._view(p) for p in self._pending],
            "ignored_count": len(self._ignored),
        }

    def async_defaults(self, suggestion_id: str) -> dict[str, Any]:
        """Return the pre-filled ``rooms/create`` parameters of a suggestion (04).

        Room name = the area name, or the device name when ``area_id`` is null; the
        entity (plus, after a rescan with ``areas_import``, the area's other thermostats)
        as zones; sensors found in the area (none without an area).
        """
        pending = self._get(suggestion_id)
        if pending is None:
            raise SuggestionError(ERR_SUGGESTION_NOT_FOUND)
        registry = er.async_get(self._hass)
        entity_ids = [pending["entity_id"]] + [
            e for e, target in self._folded.items() if target == suggestion_id
        ]
        zones = []
        for entity_id in entity_ids:
            entry = registry.async_get(entity_id)
            profile = (
                discovery.suggested_profile(self._hass, entry) if entry else "generic"
            )
            zones.append({"entity_id": entity_id, "profile": profile})
        view = self._view(pending)
        params: dict[str, Any] = {
            "name": view["area_name"] or view["device_name"],
            "zones": zones,
            "area_id": pending["area_id"],
            "from_suggestion_id": suggestion_id,
        }
        if pending["area_id"] is not None:
            params["sensors"] = discovery.area_prefill(
                self._hass, pending["area_id"], entity_ids
            )
        return params

    async def async_accept(
        self,
        suggestion_id: str,
        *,
        room_id: str | None = None,
        room: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """``heatwise/suggestions/accept``: add to ``room_id``, or create a room.

        ``room_id``: add the entity to that room. ``room``: create-parameter overrides.
        Neither: the suggestion's own kind (``add_to_room`` -> its target room,
        ``new_room`` -> create with the defaults). On success the suggestion and its
        Repairs issue are removed and ``{"room": <result>}`` is returned.
        """
        async with self._lock:
            pending = self._get(suggestion_id)
            if pending is None:
                raise SuggestionError(ERR_SUGGESTION_NOT_FOUND)
            defaults = self.async_defaults(suggestion_id)
            if (
                room_id is None
                and room is None
                and (pending["kind"] == SuggestionKind.ADD_TO_ROOM.value)
            ):
                room_id = pending["target_room_id"]
            if room_id is not None:
                existing = self._runtime.data["rooms"].get(room_id)
                if existing is None or existing["deleted_at"] is not None:
                    raise SuggestionError(ERR_ROOM_NOT_FOUND)
                zones = [dict(z) for z in existing["zones"]] + [
                    z
                    for z in defaults["zones"]
                    if z["entity_id"] not in {x["entity_id"] for x in existing["zones"]}
                ]
                result = await self._update_room(room_id, {"zones": zones})
            else:
                params = {**defaults, **(room or {})}
                params.setdefault("from_suggestion_id", suggestion_id)
                result = await self._create_room(params)

            accepted = {z["entity_id"] for z in defaults["zones"]}
            self._remove_pending(pending)
            self._suggestions["ignored"] = [
                i for i in self._ignored if i["entity_id"] not in accepted
            ]
            for entity_id in accepted:
                self._dismissed_once.pop(entity_id, None)
            self._changed()
            if self._started:
                # Others in the same area may now be ``add_to_room`` (04 Evaluation).
                self._queue(pending["entity_id"])
            return {"room": result}

    async def async_dismiss(
        self, suggestion_id: str, *, forever: bool = True
    ) -> dict[str, Any]:
        """``heatwise/suggestions/dismiss``: ignore (default) or just remove once.

        ``forever=True`` records the entity in ``ignored`` (reason ``dismissed``); it
        returns only when its effective area changes. ``forever=False`` removes the
        suggestion; it may reappear on the next area change (or an explicit rescan or a
        restart; the once-dismissal is not persisted).
        """
        async with self._lock:
            pending = self._get(suggestion_id)
            if pending is None:
                raise SuggestionError(ERR_SUGGESTION_NOT_FOUND)
            entity_id = pending["entity_id"]
            self._remove_pending(pending)
            if forever:
                self._ignored.append(
                    {
                        "entity_id": entity_id,
                        "reason": IgnoreReason.DISMISSED.value,
                        "ignored_at": utc_now_iso(),
                    }
                )
            else:
                self._dismissed_once[entity_id] = pending["area_id"]
            self._changed()
            return {}

    async def async_rescan(self, *, areas_import: bool = False) -> dict[str, Any]:
        """``heatwise/suggestions/rescan``: evaluate everything now; ``{pending}``.

        An explicit rescan also re-offers entities dismissed "once". With
        ``areas_import`` one ``new_room`` suggestion is produced per candidate area as
        in the config flow: areas that already have an active room are skipped (their
        thermostats are ``add_to_room``); the area's first non-dismissed thermostat
        carries the suggestion, the area's other thermostats are folded into it (accepting
        it creates one room with all of them as zones) and any ``not_imported`` ignore of
        the area's thermostats is lifted. The folding is runtime-only; after a restart
        the other thermostats simply get their own suggestions.
        """
        async with self._lock:
            self._dismissed_once.clear()
            if areas_import:
                self._import_areas()
            self._evaluate_all()
            self._sync_issues()
            self._sync_zone_missing()
            return {"pending": [self._view(p) for p in self._pending]}

    def _import_areas(self) -> None:
        used = discovery.zones_in_use(self._runtime.data)
        dismissed = {
            i["entity_id"]
            for i in self._ignored
            if i["reason"] == IgnoreReason.DISMISSED.value
        }
        for area in discovery.async_discover(self._hass, used).areas:
            if self._target_room(area.area_id) is not None:
                continue
            members = [c for c in area.climates if c.entity_id not in dismissed]
            if not members:
                continue
            lifted = {c.entity_id for c in members}
            self._suggestions["ignored"] = [
                i for i in self._ignored if i["entity_id"] not in lifted
            ]
            lead, *others = members
            for other in others:  # fold: drop their own suggestions
                self._withdraw(other.entity_id)
            self._evaluate_candidate(lead)
            lead_pending = self._find_pending(lead.entity_id)
            if lead_pending is not None:
                for other in others:
                    self._folded[other.entity_id] = lead_pending["id"]
        self._changed()
