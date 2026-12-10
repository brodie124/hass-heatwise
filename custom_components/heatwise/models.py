"""Typed definitions of the Store schema and of the subscription payloads.

One definition shared by the coordinator, the WebSocket API, the entities and the
export/import code. Everything here is a :class:`typing.TypedDict` describing JSON
data; there is no behaviour.

Sources: ``docs/04-ha-integration.md`` § Store schema (``meta``, ``settings``,
``global``, ``rooms``, ``schedules``, ``overrides``, ``zone_state``,
``suggestions``) and § Subscription events (``RoomState``, ``GlobalState``,
``snapshot`` and the other event payloads).

Conventions (04 § Top-level structure): timestamps are UTC ISO-8601 strings with
``Z``; UUIDs are lowercase v4 strings; times of day are local ``"HH:MM"``;
temperatures in the *Store* are °C. Subscription payloads carry ``unit`` and are
converted for display by the WebSocket layer, so temperature fields in the
``*State`` types below are in the display unit.

TypedDicts are *not* runtime-validated; validation lives in ``validation.py``.
"""

from __future__ import annotations

from typing import Any, Literal, NotRequired, TypedDict

# A target is a number in °C or the literal string "off" (04 schedules map).
Target = float | Literal["off"]
IsoTimestamp = str  # "2026-11-21T09:00:00Z"
Uuid = str

# --- Schedules --------------------------------------------------------------------------


class Block(TypedDict):
    """One schedule block (09 Schedule model)."""

    start: str  # "HH:MM", 15-minute grid
    target: Target
    # Optional; missing means True. False: the block ignores Away (09 row 4).
    respect_presence: NotRequired[bool]


# ``days`` maps ``mon`` ... ``sun`` to a block list (04 schedules map).
Days = dict[str, list[Block]]


class Schedule(TypedDict):
    """``schedules[<uuid>]`` (04 schedules map)."""

    id: Uuid
    room_id: Uuid
    kind: Literal["room", "fallback"]
    days: Days  # stored fully expanded, never with "copy:" shorthand
    revision: int
    updated_at: IsoTimestamp
    updated_by_user_id: str | None
    deleted_at: IsoTimestamp | None


# --- Rooms ------------------------------------------------------------------------------


class Zone(TypedDict):
    """``rooms[].zones[]`` (04 rooms map)."""

    entity_id: str  # climate.* not owned by heatwise
    profile: Literal["tado_homekit", "generic"]


class RoomSensors(TypedDict):
    """``rooms[].sensors`` (04 rooms map)."""

    temperature: str | None
    humidity: str | None
    window_contacts: list[str]


class OverridePolicy(TypedDict):
    """Room / default override policy (04 rooms map, settings table)."""

    type: Literal["until_next_block", "fixed_duration", "until_resumed"]
    duration_min: int | None  # 5-720; required for fixed_duration


class Room(TypedDict):
    """``rooms[<uuid>]`` (04 rooms map)."""

    id: Uuid
    name: str
    enabled: bool
    sort_order: int
    area_id: str | None
    zones: list[Zone]
    zone_write_mode: Literal["all", "primary"]
    primary_zone: str | None
    sensors: RoomSensors
    schedule_id: Uuid
    fallback_schedule_id: Uuid | None
    override_policy: OverridePolicy | None  # null = use household default
    away_temp: float | None  # P2 feature; field is part of the MVP schema
    presence_enabled: bool
    window_enabled: bool
    preheat_enabled: bool  # P3 feature; field is part of the MVP schema
    preheat_level: Literal["eco", "balance", "comfort"]
    revision: int
    created_at: IsoTimestamp
    updated_at: IsoTimestamp
    deleted_at: IsoTimestamp | None


# --- Overrides and zone state -----------------------------------------------------------


class OverrideEnd(TypedDict):
    """``overrides[].end`` (04 overrides map)."""

    type: Literal["until_next_block", "fixed_duration", "until_resumed"]
    ends_at: IsoTimestamp | None  # null only for until_resumed


class Override(TypedDict):
    """``overrides[<room uuid>]`` (04 overrides map)."""

    room_id: Uuid
    source: Literal["app", "entity", "boost", "external", "reconciled"]
    sub_source: (
        Literal[
            "device",
            "ha_user",
            "ha_automation",
            "startup",
            "reconnect",
            "room_created",
            "import",
            "burst",
        ]
        | None
    )
    target: Target
    end: OverrideEnd
    created_at: IsoTimestamp
    created_by_user_id: str | None
    context_id: str | None
    origin_zone: str | None
    suppresses_window_episode: bool


class LastCmd(TypedDict):
    """``zone_state[].last_cmd`` (04 zone_state map)."""

    hvac_mode: Literal["heat", "off"]
    target: float | None
    at: IsoTimestamp
    reason: str  # WriteReason value


class ZoneState(TypedDict):
    """``zone_state[<climate entity_id>]`` (04 zone_state map)."""

    room_id: Uuid
    last_cmd: LastCmd | None
    last_write_ok_at: IsoTimestamp | None
    last_verified_at: IsoTimestamp | None
    lease_due_at: IsoTimestamp | None
    dirty: bool
    consecutive_failures: int


# --- Suggestions ------------------------------------------------------------------------


class PendingSuggestion(TypedDict):
    """``suggestions.pending[]`` (04 suggestions object)."""

    id: str
    entity_id: str
    area_id: str | None
    target_room_id: Uuid | None
    kind: Literal["new_room", "add_to_room"]
    detected_at: IsoTimestamp
    issue_id: str | None


class IgnoredSuggestion(TypedDict):
    """``suggestions.ignored[]`` (04 suggestions object)."""

    entity_id: str
    reason: Literal["dismissed", "not_imported"]
    ignored_at: IsoTimestamp


class Suggestions(TypedDict):
    """``suggestions`` (04 suggestions object)."""

    pending: list[PendingSuggestion]
    ignored: list[IgnoredSuggestion]


# --- Meta, global -----------------------------------------------------------------------


class DataReset(TypedDict):
    """``meta.data_reset`` (04 meta object)."""

    at: IsoTimestamp
    reason: Literal["corrupt"]


class Meta(TypedDict):
    """``meta`` (04 meta object)."""

    instance_id: Uuid
    created_at: IsoTimestamp
    created_by_version: str
    last_written_by_version: str
    data_reset: DataReset | None
    acknowledged_notices: dict[str, IsoTimestamp]
    config_revision: int


class GlobalData(TypedDict):
    """``global`` (04 global object). House presence is runtime-only."""

    mode: Literal["home", "away", "off"]
    mode_source: Literal["manual", "presence"]
    changed_at: IsoTimestamp
    changed_by_user_id: str | None


# --- Settings (MVP groups only, see const.SETTINGS) -------------------------------------


class GeneralSettings(TypedDict):
    """``settings.general`` (MVP rows of the 04 settings table)."""

    temp_min: float
    temp_max: float
    frost_protection_temp: float
    off_strategy: Literal["hvac_off", "frost_setpoint"]
    default_override_policy: OverridePolicy
    boost_temp: float
    boost_duration_min: int
    away_temp_default: float  # FR-303 (Store 1.2)
    archive_retention_days: int
    new_device_repairs_issue: bool
    statistics_sensors: bool
    default_schedule: dict[str, Any]  # week object; "copy:<day>" shorthand allowed


class PresenceSettings(TypedDict):
    """``settings.presence`` (Store 1.2, ADR-021: Home Assistant ``person`` source)."""

    source: Literal["ha_person"]
    auto_mode: bool
    participants: list[str]  # ``person.*`` entity_ids, format-validated only
    approach_zone: str | None  # ``zone.*`` (not ``zone.home``) or null
    approach_timeout_min: int


class DetectionSettings(TypedDict):
    """``settings.detection`` (MVP rows)."""

    debounce_s: int
    echo_window_s: int
    setpoint_tolerance_c: float
    verify_delay_s: int
    settle_s: int
    reconcile_timeout_s: int
    reconcile_missed_transitions: bool
    tado_fallback_detection: bool
    zones_unavailable_issue_min: int


class LeaseSettings(TypedDict):
    """``settings.lease`` (MVP rows)."""

    mode: Literal["renew_same", "renew_nudge", "aligned", "disabled"]
    timer_min: int
    interval_min: int
    jitter_min: int
    nudge_delta_c: float
    nudge_hold_s: int
    aligned_write_delay_s: int
    failure_issue_after: int


class WritesSettings(TypedDict):
    """``settings.writes`` (MVP rows)."""

    coalesce_s: int
    spacing_ms: int
    max_per_zone_per_hour: int
    service_timeout_s: int
    retries: int


class Settings(TypedDict):
    """``settings`` (MVP groups). Unknown keys are preserved by the Store code."""

    general: GeneralSettings
    presence: PresenceSettings
    detection: DetectionSettings
    lease: LeaseSettings
    writes: WritesSettings


# --- The whole Store data object --------------------------------------------------------


# ``data`` of the ``.storage/heatwise`` envelope (04 Top-level structure, MVP).
# ``heating_model``, ``devices`` and ``presence`` (P11/P2/P9) are not part of the MVP
# Store; they arrive through a Store migration. Unknown top-level keys are preserved
# when present. ``global`` is a Python keyword, so the functional TypedDict form is
# required; access it as ``data["global"]``.
StoreData = TypedDict(
    "StoreData",
    {
        "meta": Meta,
        "settings": Settings,
        "global": GlobalData,
        "rooms": dict[Uuid, Room],
        "schedules": dict[Uuid, Schedule],
        "overrides": dict[Uuid, Override],
        "zone_state": dict[str, ZoneState],
        "suggestions": Suggestions,
        "mirror": None,
    },
)

STORE_DATA_KEYS: tuple[str, ...] = (
    "meta",
    "settings",
    "global",
    "rooms",
    "schedules",
    "overrides",
    "zone_state",
    "suggestions",
    "mirror",
)


# --- Subscription events (04 § Subscription events) -------------------------------------


class EntityMap(TypedDict):
    """``RoomState.entities``: the room's own entity ids, resolved via the registry."""

    climate: str | None
    temperature: str | None
    target: str | None
    heating_demand: str | None
    humidity: str | None
    window: str | None
    override: str | None
    heating: str | None


class OverrideInfo(TypedDict):
    """``RoomState.override``."""

    source: str
    sub_source: str | None
    label_key: Literal[
        "manual", "manual_on_device", "manual_in_ha", "manual_found_on_device", "boost"
    ]
    target: Target
    end_type: Literal["until_next_block", "fixed_duration", "until_resumed"]
    ends_at: IsoTimestamp | None


class NextChange(TypedDict):
    """``RoomState.next_change``."""

    at: IsoTimestamp
    target: Target


class PreheatInfo(TypedDict):
    """``RoomState.preheat`` (P3)."""

    for_block_at: IsoTimestamp
    target: float
    started_at: IsoTimestamp


class WindowInfo(TypedDict):
    """``RoomState.window`` (P3)."""

    state: Literal["closed", "open_pending", "open", "close_pending", "suppressed"]
    since: IsoTimestamp


class ZoneLive(TypedDict):
    """``RoomState.zones[]``."""

    entity_id: str
    name: str
    available: bool
    hvac_mode: str | None
    target: float | None
    current_temperature: float | None
    hvac_action: str | None
    write_state: Literal["ok", "pending", "failed", "deferred"]
    lease_due_at: IsoTimestamp | None


class RoomState(TypedDict):
    """``room_state`` event payload / ``RoomState`` (04 Subscription events).

    ``name``, ``sort_order`` and ``enabled`` are taken from the room. Temperatures
    are in the display unit announced by ``unit`` in the snapshot.
    """

    room_id: Uuid
    name: str
    sort_order: int
    enabled: bool
    current_temperature: float | None
    current_temperature_at: IsoTimestamp | None
    humidity: float | None
    effective_target: Target | None  # null when unknown (no zone available)
    scheduled_target: Target
    reason: str  # Reason value
    override: OverrideInfo | None
    next_change: NextChange | None
    preheat: PreheatInfo | None
    window: WindowInfo | None
    heating: bool
    heating_demand: float  # 0-100
    min_target: float
    max_target: float
    zones: list[ZoneLive]
    entities: EntityMap


# 04 writes "rooms: [RoomSummary + RoomState]" in the snapshot but defines no
# ``RoomSummary`` fields; ``RoomState`` already carries name/sort_order/enabled.
# Until 04 defines more, a snapshot room entry is a ``RoomState``.
RoomSummary = RoomState


class PhoneState(TypedDict):
    """``GlobalState.phones[]`` (P2)."""

    device_id: Uuid
    name: str
    state: Literal["home", "approaching", "away", "unknown"]
    state_since: IsoTimestamp
    stale: bool


class GlobalState(TypedDict):
    """``global_state`` event payload / ``GlobalState`` (04 Subscription events)."""

    mode: Literal["home", "away", "off"]
    mode_source: Literal["manual", "presence"]
    changed_at: IsoTimestamp
    house_presence: Literal["home", "arriving", "away", "unknown"]
    reason_text_key: str  # for example everyone_away, someone_arriving, set_manually
    phones: list[PhoneState]


class SnapshotUser(TypedDict):
    """``snapshot.user``."""

    id: str
    is_admin: bool
    can_control: bool


class SnapshotNotice(TypedDict):
    """``snapshot.notices[]`` (admins)."""

    id: str
    severity: str


# ``snapshot`` event payload and ``heatwise/state/get`` result (04 Subscription
# events). Functional form because of the ``global`` key.
Snapshot = TypedDict(
    "Snapshot",
    {
        "config_revision": int,
        "server_time": IsoTimestamp,
        "unit": Literal["°C", "°F"],
        "time_zone": str,
        "integration_version": str,
        "api_version": int,
        "user": SnapshotUser,
        "global": GlobalState,
        "rooms": list[RoomSummary],
        "pending_suggestions": int,
        "data_reset": DataReset | None,
        "notices": list[SnapshotNotice],
    },
)


class ConfigEvent(TypedDict):
    """``config`` event payload: the client refetches what it shows."""

    what: Literal["rooms", "schedules", "settings", "devices"]
    ids: list[str]
    config_revision: int


class DeviceEvent(TypedDict):
    """``device`` event payload (admins, P2)."""

    device_id: Uuid
    state: str
    name: str
    device_label: str | None
    owner_user_id: str


class SuggestionsEvent(TypedDict):
    """``suggestions`` event payload (admins)."""

    pending_count: int


class NoticeEvent(TypedDict):
    """``notice`` event payload (transient engine notice)."""

    code: str  # NoticeCode value
    room_id: NotRequired[Uuid]
    zone: NotRequired[str]
    device_id: NotRequired[Uuid]
    at: IsoTimestamp
    data: dict[str, Any]


# --- Validation violations (04 Conventions) --------------------------------------------


class ScheduleViolation(TypedDict):
    """One ``data.violations[]`` entry of ``invalid_schedule``: ``{day, index, rule}``.

    ``index`` is ``None`` for a violation of a whole day (for example a missing day).
    ``rule`` is one of ``SCH-1`` ... ``SCH-6`` (09 Schedule model).
    """

    day: str
    index: int | None
    rule: str


class SettingViolation(TypedDict):
    """One ``data.violations[]`` entry of ``invalid_setting``.

    04 does not fix the entry shape for settings; Heatwise uses ``{key, rule}`` with
    ``key`` the dotted setting key (for example ``lease.interval_min``) and ``rule`` a
    short rule id from ``validation.SettingRule``. Schedule problems inside
    ``general.default_schedule`` are reported as ``key`` plus the nested
    ``SCH-n`` rule in ``rule`` and the day/index in ``detail``.
    """

    key: str
    rule: str
    detail: NotRequired[str]


class RoomViolation(TypedDict):
    """One violation found by ``validation.validate_room``.

    ``code`` is the 04 domain error code a WebSocket handler should answer with
    (``name_conflict``, ``zone_in_use``, ``entity_not_eligible``,
    ``invalid_schedule`` is reported separately) or ``invalid_format`` for structural
    problems.
    """

    field: str
    rule: str
    code: str
