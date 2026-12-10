"""Pure validators for settings, schedules, rooms and the whole Store data object.

Reused by WebSocket handlers (``invalid_setting`` / ``invalid_schedule`` /
room errors), by the JSON import, and by the Store migration framework (which
validates migrated data before HA saves it, 04 Store versioning rule 7).

Everything here is a pure function of its arguments: no Home Assistant objects, no
I/O, no clock. Each validator returns a *list of violations* (empty = valid) and
never raises on bad input data.

Public API
----------
* :func:`validate_settings` - ranges, steps, enums and cross-field rules of 04's
  settings table (``lease`` interval/timer/jitter, ``temp_min < temp_max``, ...).
* :func:`apply_settings_update` - merge a partial ``settings/set`` object onto the
  current settings and validate the result as a whole.
* :func:`expand_week` / :func:`validate_schedule` - 09 Schedule model rules
  SCH-1..SCH-8, violations as ``{day, index, rule}`` (04 Conventions).
* :func:`validate_room` - 04 rooms map (name, 1-8 zones, policies, sensors, ...).
* :func:`validate_store_data` - structural validation of the whole Store ``data``.
* Small helpers: :func:`is_uuid4`, :func:`is_utc_timestamp`, :func:`parse_hhmm`,
  :func:`is_on_step`.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
import copy
from enum import StrEnum
import math
import re
from typing import Any, Final, TypedDict
import uuid

from .const import (
    ERR_ENTITY_NOT_ELIGIBLE,
    ERR_INVALID_FORMAT,
    ERR_NAME_CONFLICT,
    ERR_ZONE_IN_USE,
    EXTERNAL_SUB_SOURCES,
    MAX_BLOCKS_PER_DAY,
    OFF,
    OVERRIDE_DURATION_MAX_MIN,
    OVERRIDE_DURATION_MIN_MIN,
    RECONCILED_SUB_SOURCES,
    ROOM_MAX_WINDOW_CONTACTS,
    ROOM_MAX_ZONES,
    ROOM_MIN_ZONES,
    ROOM_NAME_MAX_LEN,
    ROOM_NAME_MIN_LEN,
    SCHEDULE_GRID_MIN,
    SETTINGS,
    SETTINGS_BY_KEY,
    SUGGESTIONS_PENDING_MAX,
    TEMP_HARD_MAX_C,
    TEMP_HARD_MIN_C,
    TEMP_STEP_C,
    WEEKDAYS,
    DataResetReason,
    GlobalMode,
    HvacCmdMode,
    IgnoreReason,
    ModeSource,
    OverridePolicyType,
    OverrideSource,
    OverrideSubSource,
    PreheatLevel,
    ScheduleKind,
    SettingKind,
    SettingSpec,
    SuggestionKind,
    WriteReason,
    ZoneProfile,
    ZoneWriteMode,
)
from .models import (
    STORE_DATA_KEYS,
    RoomViolation,
    ScheduleViolation,
    SettingViolation,
)


class StoreViolation(TypedDict):
    """One structural problem found by :func:`validate_store_data`.

    ``path`` is the dotted location (``rooms.<uuid>.zones``), ``rule`` a short rule id.
    """

    path: str
    rule: str


class SettingRule(StrEnum):
    """``rule`` values of :class:`SettingViolation`."""

    UNKNOWN_KEY = "unknown_key"
    MISSING = "missing"
    TYPE = "type"
    RANGE = "range"
    STEP = "step"
    CHOICE = "choice"
    ENTITY_ID = "entity_id"
    DUPLICATE = "duplicate"
    EXCLUDED = "excluded"
    TEMP_MIN_LT_MAX = "temp_min_lt_temp_max"
    BOOST_TEMP_RANGE = "boost_temp_range"
    LEASE_INTERVAL_VS_TIMER = "lease_interval_vs_timer"
    LEASE_JITTER_VS_INTERVAL = "lease_jitter_vs_interval"
    OVERRIDE_POLICY = "override_policy"
    SCHEDULE = "schedule"


# --- Small helpers ------------------------------------------------------------------------

_TS_RE: Final = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
_ENTITY_ID_RE: Final = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
_HHMM_RE: Final = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _is_num(value: Any) -> bool:
    """Return True for a finite int/float (bool excluded)."""
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_uuid4(value: Any) -> bool:
    """Return True for a lowercase canonical v4 UUID string (04 identity rule)."""
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return False
    return parsed.version == 4 and str(parsed) == value


def is_utc_timestamp(value: Any) -> bool:
    """Return True for a UTC ISO-8601 timestamp with ``Z`` (04 Top-level structure)."""
    return isinstance(value, str) and _TS_RE.match(value) is not None


def is_on_step(value: float, step: float = TEMP_STEP_C) -> bool:
    """Return True when ``value`` is a multiple of ``step`` (float-safe)."""
    ratio = value / step
    return abs(ratio - round(ratio)) < 1e-9


def parse_hhmm(value: Any) -> int | None:
    """Parse ``"HH:MM"`` into minutes since midnight, or None when malformed."""
    if not isinstance(value, str):
        return None
    match = _HHMM_RE.match(value)
    if match is None:
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


# --- Schedules (09 Schedule model, SCH-1 .. SCH-7) ---------------------------------------


def expand_week(days: Any) -> tuple[dict[str, Any], list[ScheduleViolation]]:
    """Expand the ``"copy:<day>"`` shorthand of a week object (04 schedules/set).

    Returns ``(expanded, violations)``. ``expanded`` is a deep copy in which every
    ``"copy:<day>"`` string is replaced by a copy of that day's explicit block list.
    A copy reference to an unknown day, to a day that is itself a ``copy:`` string,
    or to a non-list is reported as ``SCH-1`` (the day would have no valid block
    list) and left as the original string. SCH-7 (adjacent equal targets) needs no
    handling: blocks are stored as given.
    """
    if not isinstance(days, Mapping):
        return {}, [{"day": "*", "index": None, "rule": "SCH-1"}]
    expanded: dict[str, Any] = {}
    violations: list[ScheduleViolation] = []
    for day, blocks in days.items():
        expanded[day] = copy.deepcopy(blocks)
    for day, blocks in days.items():
        if isinstance(blocks, str) and blocks.startswith("copy:"):
            source = blocks.partition(":")[2]
            source_blocks = days.get(source)
            if source in WEEKDAYS and isinstance(source_blocks, list):
                expanded[day] = copy.deepcopy(source_blocks)
            else:
                violations.append({"day": str(day), "index": None, "rule": "SCH-1"})
    return expanded, violations


def validate_schedule(
    days: Any,
    *,
    temp_min: float = TEMP_HARD_MIN_C,
    temp_max: float = TEMP_HARD_MAX_C,
    kind: ScheduleKind | str = ScheduleKind.ROOM,
    allow_copy: bool = False,
) -> list[ScheduleViolation]:
    """Validate a week object against SCH-1..SCH-8 (09 Schedule model).

    ``temp_min``/``temp_max`` are ``general.temp_min``/``general.temp_max`` for
    SCH-5. With ``allow_copy`` the ``"copy:<day>"`` shorthand is expanded first
    (``schedules/set`` and ``general.default_schedule``); stored schedules are always
    fully expanded, so the Store validation passes ``False``.

    For ``kind = fallback`` an ``"off"`` target is rejected (04 schedules map: a
    Tado fallback block must use the frost protection temperature). 04 names no rule
    id for it; it is reported as ``SCH-6`` (target is numeric or ``"off"``).

    Returns ``{day, index, rule}`` violations, ``index`` being ``None`` for
    day-level problems. An empty list means valid. SCH-7 never produces a violation.
    """
    violations: list[ScheduleViolation] = []
    if allow_copy:
        # Unresolvable copy references are reported (SCH-1) and the rest validated.
        days, violations = expand_week(days)
    if not isinstance(days, Mapping):
        return [{"day": "*", "index": None, "rule": "SCH-1"}]

    is_fallback = str(kind) == ScheduleKind.FALLBACK.value

    for key in days:
        if key not in WEEKDAYS:
            violations.append({"day": str(key), "index": None, "rule": "SCH-1"})

    already_flagged = {v["day"] for v in violations}
    for day in WEEKDAYS:
        if day in already_flagged:
            continue
        blocks = days.get(day)
        # SCH-1: all seven days present, 1-24 blocks each.
        if not isinstance(blocks, list) or not (1 <= len(blocks) <= MAX_BLOCKS_PER_DAY):
            violations.append({"day": day, "index": None, "rule": "SCH-1"})
            continue
        previous_start: int | None = None
        for index, block in enumerate(blocks):
            start = block.get("start") if isinstance(block, Mapping) else None
            minutes = parse_hhmm(start)
            if minutes is None or minutes % SCHEDULE_GRID_MIN != 0:
                # SCH-4: start must be a valid HH:MM on the 15-minute grid.
                violations.append({"day": day, "index": index, "rule": "SCH-4"})
            else:
                if index == 0 and minutes != 0:
                    violations.append({"day": day, "index": index, "rule": "SCH-2"})
                if previous_start is not None and minutes <= previous_start:
                    violations.append({"day": day, "index": index, "rule": "SCH-3"})
                previous_start = minutes
            target = block.get("target") if isinstance(block, Mapping) else None
            rule = _target_violation(target, temp_min, temp_max, is_fallback)
            if rule is not None:
                violations.append({"day": day, "index": index, "rule": rule})
            # SCH-8: respect_presence, when present, is a boolean.
            if (
                isinstance(block, Mapping)
                and "respect_presence" in block
                and not isinstance(block["respect_presence"], bool)
            ):
                violations.append({"day": day, "index": index, "rule": "SCH-8"})
    return violations


def _target_violation(
    target: Any, temp_min: float, temp_max: float, is_fallback: bool
) -> str | None:
    """Return the SCH rule a block target violates, or None when valid."""
    if isinstance(target, str):
        if target == OFF and not is_fallback:
            return None
        return "SCH-6"  # not numeric and not "off" (or "off" in a fallback schedule)
    if not _is_num(target):
        return "SCH-6"
    if not is_on_step(target) or not (temp_min <= target <= temp_max):
        return "SCH-5"
    return None


# --- Settings (04 settings object) ---------------------------------------------------------


def _get(settings: Mapping[str, Any], spec: SettingSpec) -> tuple[bool, Any]:
    group = settings.get(spec.group)
    if isinstance(group, Mapping) and spec.name in group:
        return True, group[spec.name]
    return False, None


def validate_override_policy(
    policy: Any, *, allow_null_duration: bool = True
) -> list[str]:
    """Validate an override policy/``end`` object; return rule ids (empty = valid).

    ``type`` must be one of ``until_next_block``/``fixed_duration``/``until_resumed``
    (``always_revert`` was removed, OQ-026). ``duration_min`` is 5-720 and required
    for ``fixed_duration``; for the other types it may be null/absent.
    """
    if not isinstance(policy, Mapping):
        return [SettingRule.TYPE.value]
    rules: list[str] = []
    ptype = policy.get("type")
    if ptype not in {p.value for p in OverridePolicyType}:
        rules.append(SettingRule.CHOICE.value)
    duration = policy.get("duration_min")
    if duration is None:
        if ptype == OverridePolicyType.FIXED_DURATION.value or (
            not allow_null_duration and ptype is not None
        ):
            rules.append(SettingRule.MISSING.value)
    elif not _is_int(duration):
        rules.append(SettingRule.TYPE.value)
    elif not (OVERRIDE_DURATION_MIN_MIN <= duration <= OVERRIDE_DURATION_MAX_MIN):
        rules.append(SettingRule.RANGE.value)
    return rules


def _is_entity_id(value: Any, prefix: str | None) -> bool:
    """Return True for ``<domain>.<object_id>`` with the given domain prefix.

    Format only: existence is never checked (entities may be offline at startup).
    """
    return (
        isinstance(value, str)
        and (prefix is None or value.startswith(prefix))
        and _ENTITY_ID_RE.fullmatch(value) is not None
    )


def _validate_one_setting(
    spec: SettingSpec, value: Any, out: list[SettingViolation]
) -> bool:
    """Validate a single value against its spec; return True when it is valid."""

    def bad(rule: SettingRule, detail: str | None = None) -> bool:
        violation: SettingViolation = {"key": spec.key, "rule": rule.value}
        if detail is not None:
            violation["detail"] = detail
        out.append(violation)
        return False

    kind = spec.kind
    if kind is SettingKind.BOOL:
        return isinstance(value, bool) or bad(SettingRule.TYPE)
    if kind is SettingKind.ENUM:
        if not isinstance(value, str):
            return bad(SettingRule.TYPE)
        return (spec.choices is not None and value in spec.choices) or bad(
            SettingRule.CHOICE
        )
    if kind in (SettingKind.INT, SettingKind.FLOAT):
        if kind is SettingKind.INT:
            if not _is_int(value):
                return bad(SettingRule.TYPE)
        elif not _is_num(value):
            return bad(SettingRule.TYPE)
        if (spec.minimum is not None and value < spec.minimum) or (
            spec.maximum is not None and value > spec.maximum
        ):
            return bad(SettingRule.RANGE)
        if spec.step is not None and not is_on_step(value, spec.step):
            return bad(SettingRule.STEP)
        return True
    if kind is SettingKind.ENTITY_LIST:
        if not isinstance(value, list):
            return bad(SettingRule.TYPE)
        if spec.max_items is not None and len(value) > spec.max_items:
            return bad(SettingRule.RANGE)
        if not all(_is_entity_id(v, spec.prefix) for v in value):
            return bad(SettingRule.ENTITY_ID)
        return len(set(value)) == len(value) or bad(SettingRule.DUPLICATE)
    if kind is SettingKind.ENTITY_OR_NULL:
        if value is None:
            return True
        if not isinstance(value, str):
            return bad(SettingRule.TYPE)
        if not _is_entity_id(value, spec.prefix):
            return bad(SettingRule.ENTITY_ID)
        return value not in spec.excluded or bad(SettingRule.EXCLUDED)
    if kind is SettingKind.OVERRIDE_POLICY:
        rules = validate_override_policy(value)
        for rule in rules:
            out.append(
                {
                    "key": spec.key,
                    "rule": SettingRule.OVERRIDE_POLICY.value,
                    "detail": rule,
                }
            )
        return not rules
    if kind is SettingKind.WEEK:
        # Range of the week's targets is checked by the caller with the effective
        # temp_min/temp_max (see validate_settings); here only the shape.
        return isinstance(value, Mapping) or bad(SettingRule.TYPE)
    raise AssertionError(kind)  # pragma: no cover


def validate_settings(
    settings: Any,
    *,
    allow_unknown: bool = False,
    require_complete: bool = True,
    tolerate_lease_config: bool = False,
) -> list[SettingViolation]:
    """Validate a *complete* settings object (``{group: {name: value}}``).

    Checks every MVP row of 04's settings table (type, range, step, enum) and the
    cross-field rules:

    * ``general.temp_min < general.temp_max``;
    * ``general.boost_temp`` within ``temp_min``..``temp_max``;
    * ``lease.interval_min <= lease.timer_min - 20`` (04 ``lease.interval_min``);
    * ``lease.interval_min - lease.jitter_min >= 25`` (04 ``lease.jitter_min``);
    * ``general.default_schedule`` valid per SCH-1..SCH-8 with the effective
      ``temp_min``/``temp_max`` (``"copy:<day>"`` accepted).

    ``allow_unknown`` accepts keys/groups that are not in the MVP table (later
    phases; the Store keeps them, 11 Migration policy rule 6). ``tolerate_lease_config``
    skips the interval/timer rule: a Store or import that violates it is loadable and
    raises the ``lease_config_invalid`` Repairs issue instead (04 Repairs); only
    ``settings/set`` enforces it.

    Returns ``data.violations[]`` entries ``{key, rule[, detail]}`` for
    ``invalid_setting``; an empty list means valid.
    """
    out: list[SettingViolation] = []
    if not isinstance(settings, Mapping):
        return [{"key": "", "rule": SettingRule.TYPE.value}]

    values: dict[str, Any] = {}
    valid_keys: set[str] = set()
    for spec in SETTINGS:
        present, value = _get(settings, spec)
        if not present:
            if require_complete:
                out.append({"key": spec.key, "rule": SettingRule.MISSING.value})
            continue
        values[spec.key] = value
        if _validate_one_setting(spec, value, out):
            valid_keys.add(spec.key)

    if not allow_unknown:
        for group, group_value in settings.items():
            if not isinstance(group_value, Mapping):
                out.append({"key": str(group), "rule": SettingRule.TYPE.value})
                continue
            for name in group_value:
                if f"{group}.{name}" not in SETTINGS_BY_KEY:
                    out.append(
                        {
                            "key": f"{group}.{name}",
                            "rule": SettingRule.UNKNOWN_KEY.value,
                        }
                    )

    def ok(*keys: str) -> bool:
        return all(k in valid_keys for k in keys)

    if ok("general.temp_min", "general.temp_max") and (
        values["general.temp_min"] >= values["general.temp_max"]
    ):
        out.append(
            {"key": "general.temp_min", "rule": SettingRule.TEMP_MIN_LT_MAX.value}
        )
    if ok("general.temp_min", "general.temp_max", "general.boost_temp") and not (
        values["general.temp_min"]
        <= values["general.boost_temp"]
        <= values["general.temp_max"]
    ):
        out.append(
            {"key": "general.boost_temp", "rule": SettingRule.BOOST_TEMP_RANGE.value}
        )
    if (
        not tolerate_lease_config
        and ok("lease.timer_min", "lease.interval_min")
        and values["lease.interval_min"] > values["lease.timer_min"] - 20
    ):
        out.append(
            {
                "key": "lease.interval_min",
                "rule": SettingRule.LEASE_INTERVAL_VS_TIMER.value,
            }
        )
    if (
        ok("lease.interval_min", "lease.jitter_min")
        and values["lease.interval_min"] - values["lease.jitter_min"] < 25
    ):
        out.append(
            {
                "key": "lease.jitter_min",
                "rule": SettingRule.LEASE_JITTER_VS_INTERVAL.value,
            }
        )
    if ok("general.default_schedule"):
        t_min = (
            values["general.temp_min"]
            if "general.temp_min" in valid_keys
            else TEMP_HARD_MIN_C
        )
        t_max = (
            values["general.temp_max"]
            if "general.temp_max" in valid_keys
            else TEMP_HARD_MAX_C
        )
        for violation in validate_schedule(
            values["general.default_schedule"],
            temp_min=t_min,
            temp_max=t_max,
            allow_copy=True,
        ):
            index = "" if violation["index"] is None else f"/{violation['index']}"
            out.append(
                {
                    "key": "general.default_schedule",
                    "rule": SettingRule.SCHEDULE.value,
                    "detail": f"{violation['rule']}:{violation['day']}{index}",
                }
            )
    return out


def apply_settings_update(
    current: Mapping[str, Any], update: Any
) -> tuple[dict[str, Any], list[SettingViolation]]:
    """Merge a partial ``settings/set`` object onto ``current`` and validate it.

    04: "partial update, validated as a whole; an invalid value rejects the whole
    request with ``invalid_setting``". Returns ``(merged, violations)``; ``merged``
    is a deep copy and must only be applied when ``violations`` is empty. Unknown
    groups/keys in ``update`` are violations (``unknown_key``). A group that is not an
    object is a ``type`` violation.
    """
    merged = copy.deepcopy(dict(current))
    violations: list[SettingViolation] = []
    if not isinstance(update, Mapping):
        return merged, [{"key": "", "rule": SettingRule.TYPE.value}]
    for group, group_value in update.items():
        if not isinstance(group_value, Mapping):
            violations.append({"key": str(group), "rule": SettingRule.TYPE.value})
            continue
        target = merged.setdefault(group, {})
        if not isinstance(target, dict):
            violations.append({"key": str(group), "rule": SettingRule.TYPE.value})
            continue
        for name, value in group_value.items():
            if f"{group}.{name}" not in SETTINGS_BY_KEY:
                violations.append(
                    {"key": f"{group}.{name}", "rule": SettingRule.UNKNOWN_KEY.value}
                )
                continue
            target[name] = copy.deepcopy(value)
    violations.extend(validate_settings(merged, allow_unknown=True))
    return merged, violations


# --- Rooms (04 rooms map) --------------------------------------------------------------------

_ROOM_FIELDS: Final = (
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
    "revision",
    "created_at",
    "updated_at",
    "deleted_at",
)


def _normalise_name(name: str) -> str:
    return name.strip().casefold()


def validate_room(
    room: Any,
    *,
    other_rooms: Iterable[Mapping[str, Any]] = (),
    owned_entity_ids: Iterable[str] = (),
    temp_min: float = TEMP_HARD_MIN_C,
    temp_max: float = TEMP_HARD_MAX_C,
) -> list[RoomViolation]:
    """Validate a complete room object (04 rooms map).

    * ``name``: 1-50 characters after trimming; unique (case-insensitive) among the
      *active* rooms in ``other_rooms`` (rule ``name_conflict`` -> ``name_conflict``).
    * ``zones``: 1-8 entries for an enabled room (0-8 for a disabled or archived one);
      ``entity_id`` is a ``climate.*`` id, not in ``owned_entity_ids`` (the
      integration's own entities, ``entity_not_eligible``), not repeated, and not a
      zone of another *active* room in ``other_rooms`` (``zone_in_use``). ``profile``
      is ``tado_homekit`` or ``generic``.
    * ``zone_write_mode`` ``all``/``primary``; ``primary_zone`` required and in
      ``zones`` when ``primary``.
    * ``sensors``: temperature/humidity ``sensor.*`` or null; 0-10 unique
      ``binary_sensor.*`` window contacts.
    * ``override_policy`` per :func:`validate_override_policy`; ``away_temp`` null or
      on the 0.5 grid within ``temp_min``..``temp_max``; ``preheat_level`` enum;
      booleans; ``revision`` and ``sort_order`` integers >= 0; timestamps.

    A room is *active* when ``deleted_at`` is null. ``other_rooms`` may contain the
    room itself (matched by ``id``). Existence of entities and areas in HA's
    registries cannot be checked here and is the caller's job. ``schedule_id``
    cross-references are checked by :func:`validate_store_data`.
    """
    out: list[RoomViolation] = []

    def bad(field: str, rule: str, code: str = ERR_INVALID_FORMAT) -> None:
        out.append({"field": field, "rule": rule, "code": code})

    if not isinstance(room, Mapping):
        return [{"field": "", "rule": "type", "code": ERR_INVALID_FORMAT}]

    for field in _ROOM_FIELDS:
        if field not in room:
            bad(field, "missing")
    if out:
        return out

    if not is_uuid4(room["id"]):
        bad("id", "id")
    deleted_at = room["deleted_at"]
    if deleted_at is not None and not is_utc_timestamp(deleted_at):
        bad("deleted_at", "timestamp")
    active = deleted_at is None
    enabled = room["enabled"]
    if not isinstance(enabled, bool):
        bad("enabled", "type")

    name = room["name"]
    if not isinstance(name, str) or not (
        ROOM_NAME_MIN_LEN <= len(name.strip()) <= ROOM_NAME_MAX_LEN
    ):
        bad("name", "name_length")
    elif active:
        folded = _normalise_name(name)
        for other in other_rooms:
            if (
                other.get("id") != room["id"]
                and other.get("deleted_at") is None
                and isinstance(other.get("name"), str)
                and _normalise_name(other["name"]) == folded
            ):
                bad("name", "name_conflict", ERR_NAME_CONFLICT)
                break

    for field in ("sort_order", "revision"):
        if not _is_int(room[field]) or room[field] < 0:
            bad(field, "type")
    for field in ("created_at", "updated_at"):
        if not is_utc_timestamp(room[field]):
            bad(field, "timestamp")
    if room["area_id"] is not None and not isinstance(room["area_id"], str):
        bad("area_id", "type")
    for field in ("presence_enabled", "window_enabled", "preheat_enabled"):
        if not isinstance(room[field], bool):
            bad(field, "type")
    if room["preheat_level"] not in {p.value for p in PreheatLevel}:
        bad("preheat_level", "choice")
    if not is_uuid4(room["schedule_id"]):
        bad("schedule_id", "schedule_id")
    if room["fallback_schedule_id"] is not None and not is_uuid4(
        room["fallback_schedule_id"]
    ):
        bad("fallback_schedule_id", "schedule_id")

    away = room["away_temp"]
    if away is not None and (
        not _is_num(away) or not is_on_step(away) or not (temp_min <= away <= temp_max)
    ):
        bad("away_temp", "away_temp")

    # null = inherit the household default
    if room["override_policy"] is not None:
        for rule in validate_override_policy(room["override_policy"]):
            bad("override_policy", rule)

    # --- zones ---
    zones = room["zones"]
    zone_ids: list[str] = []
    if not isinstance(zones, list):
        bad("zones", "type")
    else:
        minimum = ROOM_MIN_ZONES if enabled is True and active else 0
        if not (minimum <= len(zones) <= ROOM_MAX_ZONES):
            bad("zones", "zones_count")
        owned = set(owned_entity_ids)
        taken: set[str] = set()
        if active:
            for other in other_rooms:
                if other.get("id") == room["id"] or other.get("deleted_at") is not None:
                    continue
                other_zones = other.get("zones")
                if isinstance(other_zones, list):
                    taken.update(
                        z["entity_id"]
                        for z in other_zones
                        if isinstance(z, Mapping) and "entity_id" in z
                    )
        for zone in zones:
            if not isinstance(zone, Mapping):
                bad("zones", "type")
                continue
            entity_id = zone.get("entity_id")
            if not isinstance(entity_id, str) or not entity_id.startswith("climate."):
                bad("zones", "zone_entity", ERR_ENTITY_NOT_ELIGIBLE)
                continue
            if entity_id in owned:
                bad("zones", "zone_entity", ERR_ENTITY_NOT_ELIGIBLE)
            if entity_id in zone_ids:
                bad("zones", "zone_duplicate", ERR_ZONE_IN_USE)
            if entity_id in taken:
                bad("zones", "zone_in_use", ERR_ZONE_IN_USE)
            zone_ids.append(entity_id)
            if zone.get("profile") not in {p.value for p in ZoneProfile}:
                bad("zones", "zone_profile")

    write_mode = room["zone_write_mode"]
    if write_mode not in {m.value for m in ZoneWriteMode}:
        bad("zone_write_mode", "choice")
    primary = room["primary_zone"]
    if write_mode == ZoneWriteMode.PRIMARY.value and (
        not isinstance(primary, str) or primary not in zone_ids
    ):
        bad("primary_zone", "primary_zone")
    elif primary is not None and not isinstance(primary, str):
        bad("primary_zone", "type")

    # --- sensors ---
    sensors = room["sensors"]
    if not isinstance(sensors, Mapping) or not {
        "temperature",
        "humidity",
        "window_contacts",
    } <= set(sensors):
        bad("sensors", "type")
    else:
        for field in ("temperature", "humidity"):
            value = sensors[field]
            if value is not None and not (
                isinstance(value, str) and value.startswith("sensor.")
            ):
                bad(f"sensors.{field}", "sensor")
        contacts = sensors["window_contacts"]
        if (
            not isinstance(contacts, list)
            or len(contacts) > ROOM_MAX_WINDOW_CONTACTS
            or len(set(map(str, contacts))) != len(contacts)
            or not all(
                isinstance(c, str) and c.startswith("binary_sensor.") for c in contacts
            )
        ):
            bad("sensors.window_contacts", "window_contacts")
    return out


# --- Whole Store data ---------------------------------------------------------------------------


class _Collector:
    """Accumulates :class:`StoreViolation` entries."""

    def __init__(self) -> None:
        self.violations: list[StoreViolation] = []

    def add(self, path: str, rule: str) -> None:
        self.violations.append({"path": path, "rule": rule})

    def mapping(self, value: Any, path: str) -> Mapping[str, Any] | None:
        if isinstance(value, Mapping):
            return value
        self.add(path, "type")
        return None

    def fields(self, obj: Mapping[str, Any], path: str, names: Iterable[str]) -> bool:
        ok = True
        for name in names:
            if name not in obj:
                self.add(f"{path}.{name}", "missing")
                ok = False
        return ok

    def ts(self, obj: Mapping[str, Any], path: str, name: str, *, null: bool) -> None:
        value = obj.get(name)
        if value is None and null:
            return
        if not is_utc_timestamp(value):
            self.add(f"{path}.{name}", "timestamp")

    def str_or_none(self, obj: Mapping[str, Any], path: str, name: str) -> None:
        value = obj.get(name)
        if value is not None and not isinstance(value, str):
            self.add(f"{path}.{name}", "type")

    def boolean(self, obj: Mapping[str, Any], path: str, name: str) -> None:
        if not isinstance(obj.get(name), bool):
            self.add(f"{path}.{name}", "type")

    def enum(
        self, obj: Mapping[str, Any], path: str, name: str, values: Iterable[str]
    ) -> None:
        if obj.get(name) not in set(values):
            self.add(f"{path}.{name}", "choice")


def _values(enum_cls: type[StrEnum]) -> list[str]:
    return [e.value for e in enum_cls]


def _target_ok(value: Any) -> bool:
    return value == OFF or _is_num(value)


def validate_store_data(
    data: Any, *, tolerate_lease_config: bool = True
) -> list[StoreViolation]:
    """Structurally validate the whole Store ``data`` object (MVP schema).

    Used after loading data that needed no migration and as the last step inside the
    Store's migration function (04 Store versioning rule 7). Known objects must have
    their MVP fields with valid types/enums; unknown fields and unknown top-level
    keys are tolerated (preserved, 11 rule 6). Cross-references are checked: every
    schedule's room exists, every room's ``schedule_id`` points to a ``room``
    schedule of that room, ``fallback_schedule_id`` to a ``fallback`` schedule,
    overrides belong to rooms, and an entity is a zone of at most one active room.

    Schedules and ``away_temp`` are validated against the *hard* temperature bounds
    (5-30 °C) rather than the current ``temp_min``/``temp_max`` so that narrowing the
    selectable range never makes stored data unloadable.

    ``tolerate_lease_config`` (default) accepts a lease interval/timer combination
    that ``settings/set`` would refuse; the ``lease_config_invalid`` Repairs issue
    covers it (04 Repairs).
    """
    c = _Collector()
    root = c.mapping(data, "data")
    if root is None:
        return c.violations
    if not c.fields(root, "data", STORE_DATA_KEYS):
        return c.violations

    # meta
    meta = c.mapping(root["meta"], "meta")
    if meta is not None and c.fields(
        meta,
        "meta",
        (
            "instance_id",
            "created_at",
            "created_by_version",
            "last_written_by_version",
            "data_reset",
            "acknowledged_notices",
            "config_revision",
        ),
    ):
        if not is_uuid4(meta["instance_id"]):
            c.add("meta.instance_id", "id")
        c.ts(meta, "meta", "created_at", null=False)
        for name in ("created_by_version", "last_written_by_version"):
            if not isinstance(meta[name], str):
                c.add(f"meta.{name}", "type")
        reset = meta["data_reset"]
        if reset is not None:
            reset_map = c.mapping(reset, "meta.data_reset")
            if reset_map is not None:
                c.ts(reset_map, "meta.data_reset", "at", null=False)
                c.enum(reset_map, "meta.data_reset", "reason", _values(DataResetReason))
        notices = c.mapping(meta["acknowledged_notices"], "meta.acknowledged_notices")
        if notices is not None:
            for key, value in notices.items():
                if not isinstance(key, str) or not is_utc_timestamp(value):
                    c.add(f"meta.acknowledged_notices.{key}", "timestamp")
        if not _is_int(meta["config_revision"]) or meta["config_revision"] < 0:
            c.add("meta.config_revision", "type")

    # settings
    for violation in validate_settings(
        root["settings"],
        allow_unknown=True,
        tolerate_lease_config=tolerate_lease_config,
    ):
        c.add(f"settings.{violation['key']}", violation["rule"])

    # global
    glob = c.mapping(root["global"], "global")
    if glob is not None and c.fields(
        glob, "global", ("mode", "mode_source", "changed_at", "changed_by_user_id")
    ):
        c.enum(glob, "global", "mode", _values(GlobalMode))
        c.enum(glob, "global", "mode_source", _values(ModeSource))
        c.ts(glob, "global", "changed_at", null=False)
        c.str_or_none(glob, "global", "changed_by_user_id")

    rooms = c.mapping(root["rooms"], "rooms")
    schedules = c.mapping(root["schedules"], "schedules")
    room_map: Mapping[str, Any] = rooms or {}
    schedule_map: Mapping[str, Any] = schedules or {}

    # rooms
    all_rooms = [r for r in room_map.values() if isinstance(r, Mapping)]
    for key, room in room_map.items():
        path = f"rooms.{key}"
        if not isinstance(room, Mapping):
            c.add(path, "type")
            continue
        if room.get("id") != key:
            c.add(f"{path}.id", "id")
        for violation in validate_room(room, other_rooms=all_rooms):
            c.add(f"{path}.{violation['field']}", violation["rule"])
        schedule = schedule_map.get(room.get("schedule_id"))
        if not (
            isinstance(schedule, Mapping)
            and schedule.get("kind") == ScheduleKind.ROOM.value
            and schedule.get("room_id") == key
        ):
            c.add(f"{path}.schedule_id", "schedule_ref")
        fallback_id = room.get("fallback_schedule_id")
        if fallback_id is not None:
            fallback = schedule_map.get(fallback_id)
            if not (
                isinstance(fallback, Mapping)
                and fallback.get("kind") == ScheduleKind.FALLBACK.value
                and fallback.get("room_id") == key
            ):
                c.add(f"{path}.fallback_schedule_id", "schedule_ref")

    # schedules
    for key, schedule in schedule_map.items():
        path = f"schedules.{key}"
        sched = c.mapping(schedule, path)
        if sched is None:
            continue
        if not c.fields(
            sched,
            path,
            (
                "id",
                "room_id",
                "kind",
                "days",
                "revision",
                "updated_at",
                "updated_by_user_id",
                "deleted_at",
            ),
        ):
            continue
        if sched["id"] != key:
            c.add(f"{path}.id", "id")
        if sched["room_id"] not in room_map:
            c.add(f"{path}.room_id", "room_ref")
        c.enum(sched, path, "kind", _values(ScheduleKind))
        for violation in validate_schedule(
            sched["days"],
            kind=sched["kind"] if isinstance(sched["kind"], str) else "room",
        ):
            idx = "" if violation["index"] is None else f".{violation['index']}"
            c.add(f"{path}.days.{violation['day']}{idx}", violation["rule"])
        if not _is_int(sched["revision"]) or sched["revision"] < 0:
            c.add(f"{path}.revision", "type")
        c.ts(sched, path, "updated_at", null=False)
        c.str_or_none(sched, path, "updated_by_user_id")
        c.ts(sched, path, "deleted_at", null=True)

    # overrides
    overrides = c.mapping(root["overrides"], "overrides")
    for key, override in (overrides or {}).items():
        path = f"overrides.{key}"
        ov = c.mapping(override, path)
        if ov is None:
            continue
        if not c.fields(
            ov,
            path,
            (
                "room_id",
                "source",
                "sub_source",
                "target",
                "end",
                "created_at",
                "created_by_user_id",
                "context_id",
                "origin_zone",
                "suppresses_window_episode",
            ),
        ):
            continue
        if ov["room_id"] != key or key not in room_map:
            c.add(f"{path}.room_id", "room_ref")
        c.enum(ov, path, "source", _values(OverrideSource))
        sub = ov["sub_source"]
        source = ov["source"]
        allowed_subs: set[str]
        if source == OverrideSource.EXTERNAL.value:
            allowed_subs = {s.value for s in EXTERNAL_SUB_SOURCES}
        elif source == OverrideSource.RECONCILED.value:
            allowed_subs = {s.value for s in RECONCILED_SUB_SOURCES}
        else:
            allowed_subs = set()
        if sub is None:
            if allowed_subs:
                c.add(f"{path}.sub_source", "missing")
        elif sub not in allowed_subs or sub not in _values(OverrideSubSource):
            c.add(f"{path}.sub_source", "choice")
        if not _target_ok(ov["target"]):
            c.add(f"{path}.target", "target")
        end = c.mapping(ov["end"], f"{path}.end")
        if end is not None and c.fields(end, f"{path}.end", ("type", "ends_at")):
            c.enum(end, f"{path}.end", "type", _values(OverridePolicyType))
            if end["type"] == OverridePolicyType.UNTIL_RESUMED.value:
                if end["ends_at"] is not None:
                    c.add(f"{path}.end.ends_at", "timestamp")
            else:
                c.ts(end, f"{path}.end", "ends_at", null=False)
        c.ts(ov, path, "created_at", null=False)
        c.str_or_none(ov, path, "created_by_user_id")
        c.str_or_none(ov, path, "context_id")
        c.str_or_none(ov, path, "origin_zone")
        c.boolean(ov, path, "suppresses_window_episode")

    # zone_state
    zone_state = c.mapping(root["zone_state"], "zone_state")
    for key, zs in (zone_state or {}).items():
        path = f"zone_state.{key}"
        z = c.mapping(zs, path)
        if z is None:
            continue
        if not c.fields(
            z,
            path,
            (
                "room_id",
                "last_cmd",
                "last_write_ok_at",
                "last_verified_at",
                "lease_due_at",
                "dirty",
                "consecutive_failures",
            ),
        ):
            continue
        if not isinstance(z["room_id"], str):
            c.add(f"{path}.room_id", "type")
        last_cmd = z["last_cmd"]
        if last_cmd is not None:
            lc = c.mapping(last_cmd, f"{path}.last_cmd")
            if lc is not None and c.fields(
                lc, f"{path}.last_cmd", ("hvac_mode", "target", "at", "reason")
            ):
                c.enum(lc, f"{path}.last_cmd", "hvac_mode", _values(HvacCmdMode))
                if lc["target"] is not None and not _is_num(lc["target"]):
                    c.add(f"{path}.last_cmd.target", "type")
                c.ts(lc, f"{path}.last_cmd", "at", null=False)
                c.enum(lc, f"{path}.last_cmd", "reason", _values(WriteReason))
        for name in ("last_write_ok_at", "last_verified_at", "lease_due_at"):
            c.ts(z, path, name, null=True)
        c.boolean(z, path, "dirty")
        if not _is_int(z["consecutive_failures"]) or z["consecutive_failures"] < 0:
            c.add(f"{path}.consecutive_failures", "type")

    # suggestions
    suggestions = c.mapping(root["suggestions"], "suggestions")
    if suggestions is not None and c.fields(
        suggestions, "suggestions", ("pending", "ignored")
    ):
        pending = suggestions["pending"]
        if not isinstance(pending, list) or len(pending) > SUGGESTIONS_PENDING_MAX:
            c.add("suggestions.pending", "type")
        else:
            seen_entities: set[str] = set()
            for i, item in enumerate(pending):
                path = f"suggestions.pending.{i}"
                s = c.mapping(item, path)
                if s is None or not c.fields(
                    s,
                    path,
                    (
                        "id",
                        "entity_id",
                        "area_id",
                        "target_room_id",
                        "kind",
                        "detected_at",
                        "issue_id",
                    ),
                ):
                    continue
                if not isinstance(s["id"], str):
                    c.add(f"{path}.id", "type")
                if (
                    not isinstance(s["entity_id"], str)
                    or s["entity_id"] in seen_entities
                ):
                    c.add(f"{path}.entity_id", "type")
                seen_entities.add(str(s["entity_id"]))
                c.str_or_none(s, path, "area_id")
                c.str_or_none(s, path, "target_room_id")
                c.enum(s, path, "kind", _values(SuggestionKind))
                if s["area_id"] is None and s["kind"] != SuggestionKind.NEW_ROOM.value:
                    c.add(f"{path}.kind", "choice")
                c.ts(s, path, "detected_at", null=False)
                c.str_or_none(s, path, "issue_id")
        ignored = suggestions["ignored"]
        if not isinstance(ignored, list):
            c.add("suggestions.ignored", "type")
        else:
            for i, item in enumerate(ignored):
                path = f"suggestions.ignored.{i}"
                s = c.mapping(item, path)
                if s is None or not c.fields(
                    s, path, ("entity_id", "reason", "ignored_at")
                ):
                    continue
                if not isinstance(s["entity_id"], str):
                    c.add(f"{path}.entity_id", "type")
                c.enum(s, path, "reason", _values(IgnoreReason))
                c.ts(s, path, "ignored_at", null=False)

    # ``mirror`` is null in the MVP; a later minor may fill it, so it is not checked.
    return c.violations
