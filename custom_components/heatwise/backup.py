"""JSON export and import (10 § JSON export format, § Import rules IM-1..IM-10).

The export is a portable, versioned copy of ``settings``, ``rooms`` and ``schedules`` with
the names and nesting of the Store (04 § Store schema), minus secrets, devices and runtime
state (10 § Mapping to the Store, § Explicitly excluded). Requirements: FR-801 (export),
FR-802 (modes, dry run, all-or-nothing validation, re-mapping), FR-803 (no device writes,
no secrets, reconciliation, summary), FR-804 (format upgrade chain), NFR-004 (immediate
save), NFR-011 (admin only).

Export
------
:func:`build_export` is pure. :func:`async_export` adds the clock and the integration
version.

Import pipeline (all pure except where noted; nothing is changed until the end)
-------------------------------------------------------------------------------
1. :func:`check_envelope` - JSON object, size limit, ``format`` (IM-2), ``format_version``.
2. :func:`upgrade_document` - the export upgrade chain (IM-3): forward-only, stepwise and
   pure, ``EXPORT_UPGRADES`` maps ``from_version`` -> step (empty for version 1). A newer
   version raises :class:`ImportUnsupportedVersionError` (``import_unsupported_version``).
3. :func:`plan_import` - sanitise (unknown and never-imported fields are ignored with a
   warning, IM-3/IM-9), apply the entity re-mapping (IM-5), validate **everything** with
   the validators the commands use (IM-4) and compute the new ``settings`` / ``rooms`` /
   ``schedules`` plus the summary (IM-10). Any violation raises :class:`ImportInvalidError`
   (``import_invalid``, ``data.violations[] = {path, rule[, detail]}``).
4. :func:`async_import` - dry run returns ``{summary, remap_required, warnings}``; a real
   run hands the plan to ``coordinator.async_apply_import`` (swap, immediate save, runtime
   room changes, reconciliation with trigger ``import``; IM-8: never a direct device
   write) and returns ``{summary}``.

Decisions where 10 is silent (see the commit message of package p15):

* wrong ``format``, a malformed ``format_version`` and an oversize document are
  ``import_invalid`` (violations ``format`` / ``format_version`` / ``too_large``); only a
  *newer* ``format_version`` is ``import_unsupported_version``;
* ``replace`` archives (soft deletes, FR-110/FR-111) active rooms that are not in the
  document instead of purging them; archived rooms stay; ``merge`` leaves rooms that are
  not in the document alone; ``copy`` never touches existing rooms or settings;
* ``settings`` of the document are overlaid on the defaults (``replace``) or on the current
  settings (``merge``), so an export of an older minor version stays importable; the result
  is validated as a whole, the lease interval/timer rule excepted (04 Repairs raises
  ``lease_config_invalid`` instead);
* zones that would belong to two active rooms (``merge``/``copy`` onto existing rooms) are
  dropped with a warning (like a room restore); a copy gets a `` (copy)`` name suffix when
  its name is already used by an active room.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
import json
from typing import TYPE_CHECKING, Any, Final, Protocol
import uuid

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

from .const import (
    DOMAIN,
    ERR_IMPORT_INVALID,
    ERR_IMPORT_UNSUPPORTED_VERSION,
    ROOM_NAME_MAX_LEN,
    SETTINGS_BY_KEY,
    ScheduleKind,
    ZoneWriteMode,
)
from .engine.errors import ServiceError
from .store import default_settings, to_utc_iso
from .validation import (
    expand_week,
    is_utc_timestamp,
    is_uuid4,
    validate_room,
    validate_schedule,
    validate_settings,
    validate_store_data,
)

if TYPE_CHECKING:
    from homeassistant.core import Context, HomeAssistant

    from .engine.coordinator import HeatwiseCoordinator
    from .runtime import HeatwiseRuntime

__all__ = [
    "EXPORT_FORMAT",
    "EXPORT_FORMAT_VERSION",
    "EXPORT_UPGRADES",
    "MAX_IMPORT_BYTES",
    "EntityCatalog",
    "HassEntityCatalog",
    "ImportInvalidError",
    "ImportPlan",
    "ImportUnsupportedVersionError",
    "async_export",
    "async_import",
    "build_export",
    "check_envelope",
    "plan_import",
    "upgrade_document",
]

EXPORT_FORMAT: Final = "heatwise-export"
EXPORT_FORMAT_VERSION: Final = 1
MAX_IMPORT_BYTES: Final = (
    1024 * 1024
)  # 10 IM-2 "for example 1 MiB"; the UI checks it too

IMPORT_MODES: Final = ("replace", "merge", "copy")
MAX_REMAP_CANDIDATES: Final = 25
COPY_SUFFIX: Final = " (copy)"

# Entity roles of the re-mapping list (04 ``remap_required[].role``).
ROLE_ZONE: Final = "zone"
ROLE_TEMPERATURE: Final = "temperature"
ROLE_HUMIDITY: Final = "humidity"
ROLE_WINDOW_CONTACT: Final = "window_contact"
_ROLE_DOMAIN: Final = {
    ROLE_ZONE: "climate",
    ROLE_TEMPERATURE: "sensor",
    ROLE_HUMIDITY: "sensor",
    ROLE_WINDOW_CONTACT: "binary_sensor",
}

_ENVELOPE_KEYS: Final = (
    "format",
    "format_version",
    "exported_at",
    "exported_by_integration_version",
)
_SECTIONS: Final = ("settings", "rooms", "schedules")
# 10 § Explicitly excluded: ignored with a warning if present (IM-9).
_EXCLUDED_KEYS: Final = frozenset(
    {
        "devices",
        "mirror",
        "meta",
        "global",
        "overrides",
        "zone_state",
        "presence",
        "suggestions",
        "heating_model",
    }
)
# Room / schedule fields the export carries (10 § Mapping to the Store).
ROOM_EXPORT_FIELDS: Final = (
    "id",
    "name",
    "enabled",
    "sort_order",
    "area_id",
    "zones",
    "zone_write_mode",
    "primary_zone",
    "sensors",
    "schedule_id",
    "fallback_schedule_id",
    "override_policy",
    "away_temp",
    "presence_enabled",
    "window_enabled",
    "preheat_enabled",
    "preheat_level",
    "deleted_at",
)
SCHEDULE_EXPORT_FIELDS: Final = ("id", "room_id", "kind", "days", "deleted_at")
# Settings groups / keys never exported (10 § Mapping: ``devices`` group, the home
# location and the rings config version, which are not MVP keys but are dropped if a
# later Store version holds them).
_EXCLUDED_SETTING_GROUPS: Final = frozenset({"devices"})
_EXCLUDED_SETTING_PATHS: Final = (
    ("presence", "rings", "home"),
    ("presence", "rings", "config_version"),
)


# --- Errors ------------------------------------------------------------------------------


class ImportInvalidError(ServiceError):
    """The document failed validation (``import_invalid``; ``data.violations[]``)."""

    code = ERR_IMPORT_INVALID

    def __init__(self, violations: list[dict[str, Any]], message: str = "") -> None:
        """Create the error; ``violations`` are ``{path, rule[, detail]}``."""
        super().__init__(
            message or f"{len(violations)} violation(s)",
            data={"violations": violations},
        )
        self.violations = violations


class ImportUnsupportedVersionError(ServiceError):
    """The document is newer than this integration reads (``import_unsupported_version``)."""

    code = ERR_IMPORT_UNSUPPORTED_VERSION

    def __init__(self, found: int, supported: int) -> None:
        """Create the error ("update the integration", 10 IM-3)."""
        super().__init__(
            f"export format_version {found} is newer than {supported}: "
            "update the integration",
            data={"format_version": found, "supported_format_version": supported},
        )


# --- Export ------------------------------------------------------------------------------

type ExportUpgrade = Callable[[dict[str, Any]], dict[str, Any]]

# ``from_version -> step``. A step is pure: it returns the document of ``from_version + 1``
# (the chain sets ``format_version``). Empty while only version 1 exists (10 IM-3, 11
# Migration policy). A Store change that renames, removes or restructures an exported
# field must increase EXPORT_FORMAT_VERSION and add its step here.
EXPORT_UPGRADES: Final[dict[int, ExportUpgrade]] = {}


def _strip_excluded_settings(settings: dict[str, Any]) -> None:
    for group in _EXCLUDED_SETTING_GROUPS:
        settings.pop(group, None)
    for path in _EXCLUDED_SETTING_PATHS:
        node: Any = settings
        for part in path[:-1]:
            node = node.get(part) if isinstance(node, dict) else None
        if isinstance(node, dict):
            node.pop(path[-1], None)


def _json_copy(value: Any) -> Any:
    """Deep-copy JSON data (faster and stricter than ``copy.deepcopy``)."""
    return json.loads(json.dumps(value))


def build_export(
    data: Mapping[str, Any],
    *,
    integration_version: str,
    exported_at: str,
    include_archived: bool = False,
) -> dict[str, Any]:
    """Build the export document of ``data`` (the Store data) per 10 § JSON export format.

    Same names and nesting as the Store for ``settings``, ``rooms`` and ``schedules``;
    left out: the ``devices`` settings group, ``revision`` / ``created_at`` /
    ``updated_at`` of rooms, ``revision`` / ``updated_at`` / ``updated_by_user_id`` of
    schedules, and every other Store key (``devices``, ``mirror``, ``meta``, ``global``,
    ``overrides``, ``zone_state``, ``presence``, ``suggestions``, ``heating_model``).
    Archived rooms (and their schedules) are included only with ``include_archived``
    and keep their ``deleted_at``. Temperatures stay in °C (no unit field).
    """
    settings = _json_copy(data["settings"])
    _strip_excluded_settings(settings)
    rooms = sorted(
        (
            r
            for r in data["rooms"].values()
            if include_archived or r["deleted_at"] is None
        ),
        key=lambda r: (r["sort_order"], r["name"].casefold()),
    )
    room_ids = {r["id"] for r in rooms}
    schedules = [s for s in data["schedules"].values() if s["room_id"] in room_ids]
    return {
        "format": EXPORT_FORMAT,
        "format_version": EXPORT_FORMAT_VERSION,
        "exported_at": exported_at,
        "exported_by_integration_version": integration_version,
        "settings": settings,
        "rooms": {
            r["id"]: _json_copy({k: r[k] for k in ROOM_EXPORT_FIELDS}) for r in rooms
        },
        "schedules": {
            s["id"]: _json_copy({k: s[k] for k in SCHEDULE_EXPORT_FIELDS})
            for s in sorted(schedules, key=lambda s: s["id"])
        },
    }


def async_export(
    runtime: HeatwiseRuntime, *, include_archived: bool = False
) -> dict[str, Any]:
    """Return the export document of the running integration (``heatwise/export``)."""
    coordinator = runtime.coordinator
    assert coordinator is not None
    return build_export(
        runtime.data,
        integration_version=runtime.integration_version,
        exported_at=to_utc_iso(coordinator.clock.now()),
        include_archived=include_archived,
    )


# --- Envelope, size and the upgrade chain (IM-2, IM-3) -----------------------------------


def check_envelope(
    document: Any, *, max_bytes: int = MAX_IMPORT_BYTES
) -> dict[str, Any]:
    """Check size, JSON object and ``format`` (IM-2); return the document.

    Raises :class:`ImportInvalidError` (violations ``too_large``, ``type``, ``format``,
    ``format_version``). The ``format_version`` must be an integer >= 1; whether it is
    known is decided by :func:`upgrade_document`.
    """
    if not isinstance(document, Mapping):
        raise ImportInvalidError([{"path": "", "rule": "type"}])
    try:
        size = len(json.dumps(document, separators=(",", ":")).encode())
    except (TypeError, ValueError) as err:
        raise ImportInvalidError([{"path": "", "rule": "type"}]) from err
    if size > max_bytes:
        raise ImportInvalidError(
            [{"path": "", "rule": "too_large", "detail": f"{size}>{max_bytes}"}]
        )
    violations: list[dict[str, Any]] = []
    if document.get("format") != EXPORT_FORMAT:
        violations.append({"path": "format", "rule": "format"})
    version = document.get("format_version")
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        violations.append({"path": "format_version", "rule": "format_version"})
    if violations:
        raise ImportInvalidError(violations)
    return dict(document)


def upgrade_document(
    document: Mapping[str, Any],
    *,
    current: int = EXPORT_FORMAT_VERSION,
    steps: Mapping[int, ExportUpgrade] | None = None,
) -> dict[str, Any]:
    """Upgrade ``document`` to ``current`` step by step (IM-3; forward-only, pure).

    A newer ``format_version`` raises :class:`ImportUnsupportedVersionError`; a gap in the
    chain raises :class:`ImportInvalidError` (``no_upgrade_path``). The input is not
    modified.
    """
    chain = EXPORT_UPGRADES if steps is None else steps
    version = document["format_version"]
    if version > current:
        raise ImportUnsupportedVersionError(version, current)
    upgraded = _json_copy(dict(document))
    while version < current:
        step = chain.get(version)
        if step is None:
            raise ImportInvalidError(
                [{"path": "format_version", "rule": "no_upgrade_path"}]
            )
        upgraded = step(upgraded)
        version += 1
        upgraded["format_version"] = version
    return upgraded


# --- Entity catalog (IM-5) -----------------------------------------------------------------


class EntityCatalog(Protocol):
    """What the import needs to know about Home Assistant's entities."""

    def usable(self, entity_id: str, role: str) -> bool:
        """Return True when the entity exists and may fill ``role``."""

    def area_exists(self, area_id: str) -> bool:
        """Return True when the area exists."""

    def candidates(self, entity_id: str, role: str, area_id: str | None) -> list[str]:
        """Return replacement candidates: same area first, then the same domain."""


class HassEntityCatalog:
    """:class:`EntityCatalog` over the entity, device and area registries."""

    def __init__(self, hass: HomeAssistant, in_use: set[str] | None = None) -> None:
        """Create the catalog; ``in_use`` zones are not offered as candidates."""
        self._hass = hass
        self._in_use = in_use or set()

    def usable(self, entity_id: str, role: str) -> bool:
        """Return True when ``entity_id`` exists in the right domain (04 eligibility).

        No role may be filled by an entity this integration owns (04 rule 3 and
        ``entity_not_eligible``: a room's own entities are outputs, never inputs).
        Zones need a registry entry that is not disabled; sensors may also exist only
        as a state.
        """
        if not entity_id.startswith(f"{_ROLE_DOMAIN[role]}."):
            return False
        entry = er.async_get(self._hass).async_get(entity_id)
        if entry is not None and entry.platform == DOMAIN:
            return False
        if role == ROLE_ZONE:
            return entry is not None and entry.disabled_by is None
        if entry is not None:
            return entry.disabled_by is None
        return self._hass.states.get(entity_id) is not None

    def area_exists(self, area_id: str) -> bool:
        """Return True when ``area_id`` is a known area."""
        return ar.async_get(self._hass).async_get_area(area_id) is not None

    def _area(self, entry: er.RegistryEntry) -> str | None:
        if entry.area_id:
            return entry.area_id
        if entry.device_id:
            device = dr.async_get(self._hass).async_get(entry.device_id)
            return device.area_id if device is not None else None
        return None

    def candidates(self, entity_id: str, role: str, area_id: str | None) -> list[str]:
        """Return up to 25 entity ids of the role's domain, the room's area first."""
        domain = _ROLE_DOMAIN[role]
        known_area = (
            area_id
            if area_id and ar.async_get(self._hass).async_get_area(area_id)
            else None
        )
        ranked: list[tuple[int, str]] = []
        for entry in er.async_get(self._hass).entities.values():
            if (
                entry.domain != domain
                or entry.entity_id == entity_id
                or entry.disabled_by is not None
                or entry.platform == DOMAIN
                or (role == ROLE_ZONE and entry.entity_id in self._in_use)
            ):
                continue
            same_area = known_area is not None and self._area(entry) == known_area
            ranked.append((0 if same_area else 1, entry.entity_id))
        ranked.sort()
        return [e for _, e in ranked[:MAX_REMAP_CANDIDATES]]


# --- The plan ----------------------------------------------------------------------------


@dataclass(slots=True)
class ImportPlan:
    """The outcome of :func:`plan_import`: the complete new state and what to tell."""

    #: New ``settings`` object, or ``None`` when settings stay as they are.
    settings: dict[str, Any] | None
    #: The complete new ``rooms`` map (existing rooms kept or archived included).
    rooms: dict[str, dict[str, Any]]
    #: The complete new ``schedules`` map.
    schedules: dict[str, dict[str, Any]]
    summary: dict[str, Any]
    remap_required: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


class _Violations:
    """Collects ``{path, rule[, detail]}`` violations."""

    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []

    def add(self, path: str, rule: str, detail: str | None = None) -> None:
        item: dict[str, Any] = {"path": path, "rule": rule}
        if detail is not None:
            item["detail"] = detail
        self.items.append(item)

    def __bool__(self) -> bool:
        return bool(self.items)


class _Ignored:
    """Collects the warnings of ignored fields (IM-3, IM-9, IM-10 ``fields_ignored``)."""

    def __init__(self) -> None:
        self.paths: list[str] = []

    def add(self, path: str) -> None:
        self.paths.append(path)


def _is_map(value: Any) -> bool:
    return isinstance(value, Mapping)


def _sanitise_settings(
    raw: Any, violations: _Violations, ignored: _Ignored
) -> dict[str, dict[str, Any]]:
    """Keep the known MVP settings keys of the document (others are ignored)."""
    out: dict[str, dict[str, Any]] = {}
    if not _is_map(raw):
        violations.add("settings", "type")
        return out
    for group, values in raw.items():
        if not _is_map(values):
            violations.add(f"settings.{group}", "type")
            continue
        for name, value in values.items():
            if f"{group}.{name}" in SETTINGS_BY_KEY:
                out.setdefault(str(group), {})[str(name)] = _json_copy(value)
            else:
                ignored.add(f"settings.{group}.{name}")
    return out


def _sanitise_objects(
    raw: Any,
    section: str,
    keep: tuple[str, ...],
    violations: _Violations,
    ignored: _Ignored,
) -> dict[str, dict[str, Any]]:
    """Return ``{id: object}`` with only the fields of ``keep`` (others are ignored)."""
    out: dict[str, dict[str, Any]] = {}
    if not _is_map(raw):
        violations.add(section, "type")
        return out
    for key, obj in raw.items():
        path = f"{section}.{key}"
        if not _is_map(obj):
            violations.add(path, "type")
            continue
        for name in obj:
            if name not in keep:
                ignored.add(f"{path}.{name}")
        out[str(key)] = {k: _json_copy(v) for k, v in obj.items() if k in keep}
        if out[str(key)].get("id") != key:
            violations.add(f"{path}.id", "id")
    return out


def _entity_refs(room: Mapping[str, Any]) -> list[tuple[str, str]]:
    """Return the ``(entity_id, role)`` references of a (sanitised) room."""
    refs: list[tuple[str, str]] = []
    for zone in room.get("zones") or ():
        if _is_map(zone) and isinstance(zone.get("entity_id"), str):
            refs.append((zone["entity_id"], ROLE_ZONE))
    sensors = room.get("sensors")
    if _is_map(sensors):
        for role in (ROLE_TEMPERATURE, ROLE_HUMIDITY):
            if isinstance(sensors.get(role), str):
                refs.append((sensors[role], role))
        contacts = sensors.get("window_contacts")
        if isinstance(contacts, list):
            refs.extend(
                (c, ROLE_WINDOW_CONTACT) for c in contacts if isinstance(c, str)
            )
    return refs


def _clean_entity_map(raw: Any, violations: _Violations) -> dict[str, str | None]:
    out: dict[str, str | None] = {}
    if raw is None:
        return out
    if not _is_map(raw):
        violations.add("entity_map", "type")
        return out
    for old, new in raw.items():
        if not isinstance(old, str) or not (new is None or isinstance(new, str)):
            violations.add(f"entity_map.{old}", "type")
        else:
            out[old] = new
    return out


def _remap_room(room: dict[str, Any], mapping: Mapping[str, str | None]) -> None:
    """Apply ``{old: new | None}`` to a room's zones, ``primary_zone`` and sensors."""
    if isinstance(room.get("zones"), list):
        zones = []
        for zone in room["zones"]:
            old = zone.get("entity_id") if _is_map(zone) else None
            if isinstance(old, str) and old in mapping:
                new = mapping[old]
                if new is None:
                    continue
                zone = {**zone, "entity_id": new}  # noqa: PLW2901
            zones.append(zone)
        room["zones"] = zones
    primary = room.get("primary_zone")
    if isinstance(primary, str) and primary in mapping:
        room["primary_zone"] = mapping[primary]
        if mapping[primary] is None:  # the primary zone was skipped
            room["zone_write_mode"] = ZoneWriteMode.ALL.value
    sensors = room.get("sensors")
    if _is_map(sensors):
        sensors = dict(sensors)
        for role in (ROLE_TEMPERATURE, ROLE_HUMIDITY):
            value = sensors.get(role)
            if isinstance(value, str) and value in mapping:
                sensors[role] = mapping[value]
        contacts = sensors.get("window_contacts")
        if isinstance(contacts, list):
            sensors["window_contacts"] = [
                mapping[c] if isinstance(c, str) and c in mapping else c
                for c in contacts
                if not (isinstance(c, str) and c in mapping and mapping[c] is None)
            ]
        room["sensors"] = sensors


def _fix_primary_zone(room: dict[str, Any]) -> None:
    """A ``primary_zone`` that is no longer a zone falls back to write mode ``all``."""
    zone_ids = {
        z["entity_id"]
        for z in room.get("zones", ())
        if _is_map(z) and isinstance(z.get("entity_id"), str)
    }
    primary = room.get("primary_zone")
    if isinstance(primary, str) and primary not in zone_ids:
        room["primary_zone"] = None
        if room.get("zone_write_mode") == ZoneWriteMode.PRIMARY.value:
            room["zone_write_mode"] = ZoneWriteMode.ALL.value


def _comparable(obj: Mapping[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    return {k: obj.get(k) for k in keys}


def plan_import(
    document: Mapping[str, Any],
    *,
    mode: str,
    current: Mapping[str, Any],
    catalog: EntityCatalog,
    entity_map: Mapping[str, str | None] | None = None,
    now: str,
    user_id: str | None = None,
    new_id: Callable[[], str] | None = None,
) -> ImportPlan:
    """Validate an *upgraded* document and compute the new state (IM-4..IM-6, IM-9, IM-10).

    ``current`` is the live Store data (never modified), ``mode`` one of ``replace``,
    ``merge``, ``copy``. Everything is validated before anything is returned; failures
    raise :class:`ImportInvalidError` with all violations found. The plan is pure: the
    caller applies it (``HeatwiseCoordinator.async_apply_import``) or, for a dry run,
    reports it.
    """
    new_uuid = new_id or (lambda: str(uuid.uuid4()))
    violations = _Violations()
    ignored = _Ignored()
    warnings: list[str] = []
    if mode not in IMPORT_MODES:
        raise ImportInvalidError([{"path": "mode", "rule": "choice"}])
    mapping = _clean_entity_map(entity_map, violations)

    # --- top level: sections present, never-imported keys ignored (IM-9) ------------------
    for key in document:
        if key not in (*_ENVELOPE_KEYS, *_SECTIONS):
            ignored.add(str(key))
    for section in _SECTIONS:
        if section not in document:
            violations.add(section, "missing")

    imported_settings = _sanitise_settings(
        document.get("settings"), violations, ignored
    )
    doc_rooms = _sanitise_objects(
        document.get("rooms"), "rooms", ROOM_EXPORT_FIELDS, violations, ignored
    )
    doc_schedules = _sanitise_objects(
        document.get("schedules"),
        "schedules",
        SCHEDULE_EXPORT_FIELDS,
        violations,
        ignored,
    )

    # --- settings, validated as a whole (IM-4) ------------------------------------------
    cur_settings = current["settings"]
    if mode == "copy":
        # A copy adds rooms only: the document's settings are validated (IM-4) but never
        # applied, and the rooms are checked against the settings that stay.
        base = _json_copy(default_settings())
        effective: Mapping[str, Any] = cur_settings
    else:
        base = _json_copy(default_settings() if mode == "replace" else cur_settings)
        effective = base
    for group, values in imported_settings.items():
        base.setdefault(group, {}).update(values)
    for v in validate_settings(base, allow_unknown=True, tolerate_lease_config=True):
        violations.add(f"settings.{v['key']}", v["rule"], v.get("detail"))  # type: ignore[arg-type]
    general = effective.get("general", {})
    t_min = general.get("temp_min", 5.0)
    t_max = general.get("temp_max", 25.0)
    new_settings = None if mode == "copy" or base == cur_settings else base

    # --- copy: new identities (IM-6) -----------------------------------------------------
    origin: dict[str, str] = {}  # final room id -> id in the document (violation paths)
    if mode == "copy":
        doc_rooms, doc_schedules, origin = _copy_identities(
            doc_rooms, doc_schedules, new_uuid, warnings, ignored
        )
    else:
        origin = {rid: rid for rid in doc_rooms}

    def room_path(room_id: str) -> str:
        return f"rooms.{origin.get(room_id, room_id)}"

    # --- existing rooms that stay and constrain the import --------------------------------
    existing_rooms: Mapping[str, Any] = current["rooms"]
    retained_active = [
        r
        for rid, r in existing_rooms.items()
        if r["deleted_at"] is None and mode != "replace" and rid not in doc_rooms
    ]

    # --- entity re-mapping (IM-5) ---------------------------------------------------------
    remap_required: list[dict[str, Any]] = []
    remapped: set[str] = set()
    skipped: set[str] = set()
    seen_unresolved: set[str] = set()
    for room in doc_rooms.values():
        if room.get("deleted_at") is not None:
            continue
        for entity_id, role in _entity_refs(room):
            if entity_id in mapping:
                new = mapping[entity_id]
                if new is None:
                    skipped.add(entity_id)
                else:
                    remapped.add(entity_id)
                    if not catalog.usable(new, role):
                        violations.add(f"entity_map.{entity_id}", "entity_not_eligible")
            elif (
                not catalog.usable(entity_id, role) and entity_id not in seen_unresolved
            ):
                seen_unresolved.add(entity_id)
                area = room.get("area_id")
                remap_required.append(
                    {
                        "entity_id": entity_id,
                        "role": role,
                        "candidates": catalog.candidates(
                            entity_id, role, area if isinstance(area, str) else None
                        ),
                    }
                )
        _remap_room(room, mapping)
    if remap_required:
        warnings.append(
            f"{len(remap_required)} entity reference(s) not found in Home Assistant"
        )

    # --- zones used elsewhere, rooms without zones (IM-5, 04 restore rule) -----------------
    taken = {z["entity_id"]: r["name"] for r in retained_active for z in r["zones"]}
    disabled_by_import: list[str] = []
    for room_id, room in doc_rooms.items():
        if room.get("deleted_at") is not None or not isinstance(
            room.get("zones"), list
        ):
            continue
        kept = []
        for zone in room["zones"]:
            entity_id = zone.get("entity_id") if _is_map(zone) else None
            if isinstance(entity_id, str) and entity_id in taken:
                warnings.append(
                    f"{entity_id} is already a zone of room {taken[entity_id]!r}: "
                    f"dropped from room {room.get('name')!r}"
                )
                continue
            kept.append(zone)
        room["zones"] = kept
        _fix_primary_zone(room)
        area = room.get("area_id")
        if isinstance(area, str) and not catalog.area_exists(area):
            warnings.append(
                f"area {area!r} of room {room.get('name')!r} does not exist: cleared"
            )
            room["area_id"] = None
        if not kept and room.get("enabled") is True:
            room["enabled"] = False
            disabled_by_import.append(room_id)
            warnings.append(
                f"room {room.get('name')!r} has no zones left and is imported disabled"
            )

    # --- build full rooms and schedules, then validate them (IM-4) ------------------------
    final_rooms, final_schedules = _assemble(
        mode=mode,
        current=current,
        doc_rooms=doc_rooms,
        doc_schedules=doc_schedules,
        now=now,
        user_id=user_id,
        violations=violations,
        t_range=(t_min, t_max),
        room_path=room_path,
        retained_active=retained_active,
        warnings=warnings,
    )

    if violations:
        raise ImportInvalidError(violations.items)

    # --- the whole candidate must be a valid Store (safety net) ---------------------------
    candidate = _json_copy(dict(current))
    candidate["rooms"] = final_rooms
    candidate["schedules"] = final_schedules
    candidate["settings"] = new_settings or candidate["settings"]
    watched = ("rooms.", "schedules.", *(("settings.",) if new_settings else ()))
    for v in validate_store_data(candidate):
        if v["path"].startswith(watched):
            violations.add(v["path"], v["rule"])
    if violations:
        raise ImportInvalidError(violations.items)

    summary = _summary(
        current=current,
        rooms=final_rooms,
        schedules=final_schedules,
        settings_changed=new_settings is not None,
        disabled=len(disabled_by_import),
        remapped=len(remapped),
        skipped=len(skipped),
        ignored=len(ignored.paths),
    )
    warnings.extend(f"ignored field: {p}" for p in ignored.paths)
    return ImportPlan(
        settings=new_settings,
        rooms=final_rooms,
        schedules=final_schedules,
        summary=summary,
        remap_required=remap_required,
        warnings=warnings,
    )


def _copy_identities(
    rooms: dict[str, dict[str, Any]],
    schedules: dict[str, dict[str, Any]],
    new_uuid: Callable[[], str],
    warnings: list[str],
    ignored: _Ignored,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]], dict[str, str]]:
    """Give rooms and schedules new UUIDs and rewrite every reference (IM-6)."""
    room_ids: dict[str, str] = {}
    schedule_ids: dict[str, str] = {}
    for old, room in rooms.items():
        if room.get("deleted_at") is None:
            room_ids[old] = new_uuid()
        else:
            warnings.append(f"archived room {room.get('name')!r} is not copied")
    for old, schedule in schedules.items():
        owner = schedule.get("room_id")
        if isinstance(owner, str) and owner in room_ids:
            schedule_ids[old] = new_uuid()
    out_rooms: dict[str, dict[str, Any]] = {}
    out_schedules: dict[str, dict[str, Any]] = {}
    origin: dict[str, str] = {}
    for old, room in rooms.items():
        if old not in room_ids:
            continue
        new = room_ids[old]
        room = {**room, "id": new}  # noqa: PLW2901
        for ref in ("schedule_id", "fallback_schedule_id"):
            value = room.get(ref)
            if isinstance(value, str):
                room[ref] = schedule_ids.get(value, value)
        out_rooms[new] = room
        origin[new] = old
    for old, schedule in schedules.items():
        if old in schedule_ids:
            new = schedule_ids[old]
            out_schedules[new] = {
                **schedule,
                "id": new,
                "room_id": room_ids[schedule["room_id"]],
            }
    return out_rooms, out_schedules, origin


def _unique_name(name: Any, used: set[str]) -> Any:
    """Return ``name`` with `` (copy)`` / `` (copy N)`` appended until it is unused."""
    if not isinstance(name, str):
        return name
    candidate = name
    counter = 1
    while candidate.strip().casefold() in used:
        suffix = COPY_SUFFIX if counter == 1 else f" (copy {counter})"
        candidate = name[: ROOM_NAME_MAX_LEN - len(suffix)] + suffix
        counter += 1
    used.add(candidate.strip().casefold())
    return candidate


def _assemble(
    *,
    mode: str,
    current: Mapping[str, Any],
    doc_rooms: dict[str, dict[str, Any]],
    doc_schedules: dict[str, dict[str, Any]],
    now: str,
    user_id: str | None,
    violations: _Violations,
    t_range: tuple[float, float],
    room_path: Callable[[str], str],
    retained_active: list[dict[str, Any]],
    warnings: list[str],
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Validate the document's rooms and schedules and build the new Store maps."""
    t_min, t_max = t_range
    existing_rooms: Mapping[str, Any] = current["rooms"]
    existing_schedules: Mapping[str, Any] = current["schedules"]

    # Schedules: expand ``copy:<day>``, then validate (SCH-1..SCH-7).
    new_schedules: dict[str, dict[str, Any]] = {}
    for sid, schedule in doc_schedules.items():
        path = f"schedules.{sid}"
        if not is_uuid4(sid):
            violations.add(f"{path}.id", "id")
        kind = schedule.get("kind")
        if kind not in {k.value for k in ScheduleKind}:
            violations.add(f"{path}.kind", "choice")
        deleted = schedule.get("deleted_at")
        if deleted is not None and not is_utc_timestamp(deleted):
            violations.add(f"{path}.deleted_at", "timestamp")
        for field_name in SCHEDULE_EXPORT_FIELDS:
            if field_name not in schedule:
                violations.add(f"{path}.{field_name}", "missing")
        if "days" not in schedule:
            continue
        days, copy_violations = expand_week(schedule["days"])
        found = list(copy_violations) + validate_schedule(
            days,
            temp_min=t_min,
            temp_max=t_max,
            kind=kind if isinstance(kind, str) else ScheduleKind.ROOM,
        )
        seen: set[tuple[str, int | None, str]] = set()
        for v in found:
            key = (v["day"], v["index"], v["rule"])
            if key in seen:
                continue
            seen.add(key)
            index = "" if v["index"] is None else f".{v['index']}"
            violations.add(f"{path}.days.{v['day']}{index}", v["rule"])
        new_schedules[sid] = {**schedule, "days": days}

    # Rooms: complete the Store-only fields, validate with the room validator.
    used_names = {r["name"].strip().casefold() for r in retained_active}
    prepared: dict[str, dict[str, Any]] = {}
    for rid, room in doc_rooms.items():
        full = {"revision": 1, "created_at": now, "updated_at": now, **room}
        if mode == "copy" and full.get("deleted_at") is None:
            full["name"] = _unique_name(full.get("name"), used_names)
        prepared[rid] = full
    doc_active = [r for r in prepared.values() if r.get("deleted_at") is None]
    for rid, full in prepared.items():
        path = room_path(rid)
        others = [*retained_active, *doc_active]
        for v in validate_room(
            full,
            other_rooms=others,
            temp_min=t_min,
            temp_max=t_max,
        ):
            violations.add(f"{path}.{v['field']}" if v["field"] else path, v["rule"])
        _check_references(rid, full, new_schedules, path, violations)
    for sid, schedule in new_schedules.items():
        if schedule.get("room_id") not in prepared:
            violations.add(f"schedules.{sid}.room_id", "room_ref")

    # New Store maps: start from the existing data, then apply the mode.
    final_rooms: dict[str, dict[str, Any]] = _json_copy(dict(existing_rooms))
    final_schedules: dict[str, dict[str, Any]] = _json_copy(dict(existing_schedules))
    if mode == "replace":
        for rid, room in final_rooms.items():
            if room["deleted_at"] is None and rid not in prepared:
                room["deleted_at"] = now
                room["updated_at"] = now
                room["revision"] += 1
                for schedule in final_schedules.values():
                    if schedule["room_id"] == rid and schedule["deleted_at"] is None:
                        schedule["deleted_at"] = now
                warnings.append(f"room {room['name']!r} is not in the file: archived")
    next_order = (
        max(
            (r["sort_order"] for r in final_rooms.values() if r["deleted_at"] is None),
            default=-1,
        )
        + 1
    )

    def order_key(room_id: str) -> tuple[int, str]:
        order = prepared[room_id].get("sort_order")
        return (order if isinstance(order, int) else 0, room_id)

    for rid in sorted(prepared, key=order_key):
        room = prepared[rid]
        old = final_rooms.get(rid)
        if old is not None:
            # The document replaces the room: schedules it does not carry are dropped.
            for sid in [
                s["id"]
                for s in final_schedules.values()
                if s["room_id"] == rid and s["id"] not in new_schedules
            ]:
                del final_schedules[sid]
        if mode != "replace" and room.get("deleted_at") is None:
            if old is not None and old["deleted_at"] is None:
                room["sort_order"] = old["sort_order"]  # the user's arrangement stays
            else:
                room["sort_order"] = next_order
                next_order += 1
        if old is not None:
            room["created_at"] = old["created_at"]
            if _comparable(old, ROOM_EXPORT_FIELDS) == _comparable(
                room, ROOM_EXPORT_FIELDS
            ):
                continue  # unchanged: keep the object (no revision bump)
            room["revision"] = old["revision"] + 1
        final_rooms[rid] = room
    for sid, schedule in new_schedules.items():
        old_schedule = final_schedules.get(sid)
        if old_schedule is not None and _comparable(
            old_schedule, SCHEDULE_EXPORT_FIELDS
        ) == _comparable(schedule, SCHEDULE_EXPORT_FIELDS):
            continue
        if old_schedule is not None and old_schedule["room_id"] != schedule["room_id"]:
            violations.add(f"schedules.{sid}.id", "id_conflict")
            continue
        final_schedules[sid] = {
            **schedule,
            "revision": old_schedule["revision"] + 1 if old_schedule else 1,
            "updated_at": now,
            "updated_by_user_id": user_id,
        }
    return final_rooms, final_schedules


def _check_references(
    room_id: str,
    room: Mapping[str, Any],
    schedules: Mapping[str, Mapping[str, Any]],
    path: str,
    violations: _Violations,
) -> None:
    """``schedule_id`` and ``fallback_schedule_id`` must name the room's own schedules."""
    for ref, kind in (
        ("schedule_id", ScheduleKind.ROOM.value),
        ("fallback_schedule_id", ScheduleKind.FALLBACK.value),
    ):
        schedule_id = room.get(ref)
        if schedule_id is None:
            if ref == "schedule_id":
                violations.add(f"{path}.{ref}", "schedule_ref")
            continue
        schedule = schedules.get(schedule_id) if isinstance(schedule_id, str) else None
        if (
            schedule is None
            or schedule.get("kind") != kind
            or schedule.get("room_id") != room_id
        ):
            violations.add(f"{path}.{ref}", "schedule_ref")


def _summary(
    *,
    current: Mapping[str, Any],
    rooms: Mapping[str, Mapping[str, Any]],
    schedules: Mapping[str, Mapping[str, Any]],
    settings_changed: bool,
    disabled: int,
    remapped: int,
    skipped: int,
    ignored: int,
) -> dict[str, Any]:
    """The IM-10 summary: rooms added/updated/disabled, entities re-mapped, fields ignored."""
    old_rooms: Mapping[str, Mapping[str, Any]] = current["rooms"]
    old_schedules: Mapping[str, Mapping[str, Any]] = current["schedules"]

    added = updated = unchanged = archived = 0
    for rid, room in rooms.items():
        before = old_rooms.get(rid)
        now_active = room["deleted_at"] is None
        was_active = before is not None and before["deleted_at"] is None
        if now_active and not was_active:
            added += 1
        elif now_active and before is not None:
            if before["revision"] == room["revision"]:
                unchanged += 1
            else:
                updated += 1
        elif was_active:
            archived += 1
    return {
        "rooms_added": added,
        "rooms_updated": updated,
        "rooms_disabled": disabled,
        "rooms_unchanged": unchanged,
        "rooms_archived": archived,
        "schedules_added": sum(1 for sid in schedules if sid not in old_schedules),
        "schedules_updated": sum(
            1
            for sid, s in schedules.items()
            if sid in old_schedules and old_schedules[sid]["revision"] != s["revision"]
        ),
        "settings_updated": settings_changed,
        "entities_remapped": remapped,
        "entities_skipped": skipped,
        "fields_ignored": ignored,
    }


# --- Commands -----------------------------------------------------------------------------


async def async_import(
    hass: HomeAssistant,
    runtime: HeatwiseRuntime,
    *,
    document: Any,
    mode: str,
    entity_map: Mapping[str, str | None] | None = None,
    dry_run: bool = True,
    context: Context | None = None,
) -> dict[str, Any]:
    """``heatwise/import``: validate everything first, then (unless ``dry_run``) apply.

    Dry run: ``{summary, remap_required, warnings}``. Real run: ``{summary}`` after the
    Store has been saved immediately and the runtime follows (reconciliation with trigger
    ``import`` per IM-8). Errors: ``import_invalid`` (``data.violations``),
    ``import_unsupported_version``. Admin enforcement is the WebSocket layer's job (IM-1).
    """
    coordinator: HeatwiseCoordinator | None = runtime.coordinator
    assert coordinator is not None
    envelope = check_envelope(document)
    upgraded = upgrade_document(envelope)
    data = runtime.data
    in_use = {
        z["entity_id"]
        for r in data["rooms"].values()
        if r["deleted_at"] is None
        for z in r["zones"]
    }
    plan = plan_import(
        upgraded,
        mode=mode,
        current=data,
        catalog=HassEntityCatalog(hass, in_use if mode != "replace" else set()),
        entity_map=entity_map,
        now=to_utc_iso(coordinator.clock.now()),
        user_id=context.user_id if context is not None else None,
    )
    if dry_run:
        return {
            "summary": plan.summary,
            "remap_required": plan.remap_required,
            "warnings": plan.warnings,
        }
    await coordinator.async_apply_import(
        settings=plan.settings,
        rooms=plan.rooms,
        schedules=plan.schedules,
        context=context,
    )
    return {"summary": plan.summary}
