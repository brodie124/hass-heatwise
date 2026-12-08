"""Constants, enums and the settings table for the Heatwise integration.

This module is the single place where every *name* of the Heatwise contract lives.
Later packages import from here and must not redefine these values.

Sources (all paths under ``docs/``):

* ``04-ha-integration.md`` - Store schema, settings table, error codes, signals,
  Repairs issues, entry/Store versions.
* ``09-control-logic.md`` - reason codes, override sources/policies, write reasons.
* ``11-updates-and-versioning.md`` - ``API_VERSION`` / ``MIN_CLIENT_API_VERSION``.

Scope: MVP only. Enum *values* that 04 defines for a later phase (for example the
``away`` global mode, P2) are present because 04's schema defines them, and are
flagged ``P2``/``P3`` in the comment; the MVP build must answer ``phase_disabled``
when a client tries to use them (04 ``heatwise/mode/set``).
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final

from homeassistant.const import Platform

DOMAIN: Final = "heatwise"
NAME: Final = "Heatwise"

# Platforms are added by later waves; keep empty in the foundation (p1).
PLATFORMS: list[Platform] = [
    Platform.CLIMATE,
    Platform.SENSOR,
    Platform.BINARY_SENSOR,
    Platform.SELECT,
    Platform.SWITCH,
]

# --- Versions ---------------------------------------------------------------------

# 04 Config flow / Migrations: ConfigFlow.VERSION / MINOR_VERSION.
ENTRY_VERSION: Final = 1
ENTRY_MINOR_VERSION: Final = 1

# 04 Store mechanics: key "heatwise", STORE_VERSION 1; minor 1 at first release, minor 2
# adds the presence settings (ADR-021, migration 1.1 -> 1.2).
STORE_KEY: Final = "heatwise"
STORE_VERSION: Final = 1
STORE_MINOR_VERSION: Final = 2
# 04 Store mechanics: delayed saves use 2 s.
STORE_SAVE_DELAY_S: Final = 2
# 04 Store versioning rule 11: transient copy before a major migration.
STORE_PRE_MIGRATION_SUFFIX: Final = ".pre_migration"
# 04 Store mechanics (corruption): HA renames a corrupt file to heatwise.corrupt.<iso>.
STORE_CORRUPT_INFIX: Final = ".corrupt."

# 11 API compatibility handshake / 04 API version endpoint. ``api_version`` versions
# only the Android <-> integration contract. First release: 1 ("starts at 1").
API_VERSION: Final = 1
MIN_CLIENT_API_VERSION: Final = 1

# --- Constants that are not tunable (04 Store schema, "Constants") --------------------

TEMP_STEP_C: Final = 0.5
SCHEDULE_GRID_MIN: Final = 15
MAX_BLOCKS_PER_DAY: Final = 24
PLAUSIBLE_TEMP_MIN_C: Final = -10.0
PLAUSIBLE_TEMP_MAX_C: Final = 45.0
OWN_CONTEXT_MAX_IDS: Final = 32
OWN_CONTEXT_MAX_AGE_S: Final = 600
RECENT_EVENT_IDS_MAX: Final = 200  # P2 (presence); listed in 04 constants
HEATING_MODEL_SAMPLES_MAX: Final = 10  # P3
WRITE_VERIFY_RETRIES: Final = 1
SUGGESTION_DETECTION_DEBOUNCE_S: Final = 5
# Burst detection (09 Tado-originated changes): >= half of tado_homekit zones, min 2,
# within 2 min, held for 3 min (OQ-028).
BURST_WINDOW_S: Final = 120
BURST_HOLD_S: Final = 180
BURST_MIN_ZONES: Final = 2

# 04 rooms map / suggestions bounds.
ROOM_NAME_MIN_LEN: Final = 1
ROOM_NAME_MAX_LEN: Final = 50
ROOM_MIN_ZONES: Final = 1
ROOM_MAX_ZONES: Final = 8
ROOM_MAX_WINDOW_CONTACTS: Final = 10
SUGGESTIONS_PENDING_MAX: Final = 100

# Hard bounds of the selectable temperature range (04 settings: temp_min 5.0-15.0,
# temp_max 16.0-30.0). Used for stored data, which must stay loadable after the
# admin narrows ``temp_min``/``temp_max``.
TEMP_HARD_MIN_C: Final = 5.0
TEMP_HARD_MAX_C: Final = 30.0

OVERRIDE_DURATION_MIN_MIN: Final = 5
OVERRIDE_DURATION_MAX_MIN: Final = 720
OVERRIDE_DURATION_DEFAULT_MIN: Final = 120

# --- Enums --------------------------------------------------------------------------

OFF: Final = "off"
"""The schedule/override/target representation of "heating off" (04 schedules map)."""


class Weekday(StrEnum):
    """Schedule day keys (04 schedules map: ``mon`` ... ``sun``)."""

    MON = "mon"
    TUE = "tue"
    WED = "wed"
    THU = "thu"
    FRI = "fri"
    SAT = "sat"
    SUN = "sun"


WEEKDAYS: Final[tuple[str, ...]] = tuple(d.value for d in Weekday)


class ScheduleKind(StrEnum):
    """``schedules[].kind`` (04). ``fallback`` = recorded Tado fallback schedule."""

    ROOM = "room"
    # Never executed by Heatwise; used to recognise Tado-originated changes (09 TF
    # rules). ``heatwise/schedules/set`` with kind=fallback answers phase_disabled in
    # the MVP (design decision, 01 note 7).
    FALLBACK = "fallback"


class OverrideSource(StrEnum):
    """``overrides[].source`` (04 overrides map; 09 Sources and labels)."""

    APP = "app"
    ENTITY = "entity"
    BOOST = "boost"
    EXTERNAL = "external"
    RECONCILED = "reconciled"


class OverrideSubSource(StrEnum):
    """``overrides[].sub_source`` (04): external -> first three, reconciled -> rest."""

    DEVICE = "device"
    HA_USER = "ha_user"
    HA_AUTOMATION = "ha_automation"
    STARTUP = "startup"
    RECONNECT = "reconnect"
    ROOM_CREATED = "room_created"
    IMPORT = "import"
    BURST = "burst"


EXTERNAL_SUB_SOURCES: Final = frozenset(
    {
        OverrideSubSource.DEVICE,
        OverrideSubSource.HA_USER,
        OverrideSubSource.HA_AUTOMATION,
    }
)
RECONCILED_SUB_SOURCES: Final = frozenset(
    {
        OverrideSubSource.STARTUP,
        OverrideSubSource.RECONNECT,
        OverrideSubSource.ROOM_CREATED,
        OverrideSubSource.IMPORT,
        OverrideSubSource.BURST,
    }
)


class OverridePolicyType(StrEnum):
    """Override end types / room policy types (04 rooms map, overrides map; 09).

    ``always_revert`` was removed by design decision (OQ-026); never add it.
    """

    UNTIL_NEXT_BLOCK = "until_next_block"
    FIXED_DURATION = "fixed_duration"
    UNTIL_RESUMED = "until_resumed"


class OverrideLabelKey(StrEnum):
    """``RoomState.override.label_key`` (04 Subscription events)."""

    MANUAL = "manual"
    MANUAL_ON_DEVICE = "manual_on_device"
    MANUAL_IN_HA = "manual_in_ha"
    MANUAL_FOUND_ON_DEVICE = "manual_found_on_device"
    BOOST = "boost"


class Reason(StrEnum):
    """Effective-target reason codes (09 Reason codes; 04 RoomState.reason)."""

    SCHEDULE = "schedule"
    OVERRIDE = "override"
    MANUAL_ON_DEVICE = "manual_on_device"
    BOOST = "boost"
    AWAY = "away"  # P2
    ARRIVING = "arriving"  # P2
    PREHEAT = "preheat"  # P3
    WINDOW = "window"  # P3
    GLOBAL_OFF = "global_off"
    FROST_FLOOR = "frost_floor"
    DISABLED = "disabled"
    UNAVAILABLE = "unavailable"  # reported by the state layer only


class WriteReason(StrEnum):
    """``zone_state[].last_cmd.reason`` (04 zone_state map)."""

    TRANSITION = "transition"
    OVERRIDE = "override"
    OVERRIDE_PROPAGATE = "override_propagate"
    RESUME = "resume"
    MODE_CHANGE = "mode_change"
    WINDOW = "window"  # P3
    LEASE = "lease"
    LEASE_NUDGE = "lease_nudge"
    RECONCILE_WRITE = "reconcile_write"
    VERIFY_RETRY = "verify_retry"
    TADO_FALLBACK_REASSERT = "tado_fallback_reassert"
    DEFERRED = "deferred"


class ZoneWriteState(StrEnum):
    """``RoomState.zones[].write_state`` (04 Subscription events)."""

    OK = "ok"
    PENDING = "pending"
    FAILED = "failed"
    DEFERRED = "deferred"


class HvacCmdMode(StrEnum):
    """``zone_state[].last_cmd.hvac_mode`` (04): only ``heat`` and ``off`` are sent."""

    HEAT = "heat"
    OFF = "off"


class GlobalMode(StrEnum):
    """``global.mode`` (04 global object)."""

    HOME = "home"
    OFF = "off"
    # P2 (04 heatwise/mode/set: "MVP (home, off); P2 (away)"). The value exists in
    # the schema; the MVP command handler answers ``phase_disabled`` for it.
    AWAY = "away"


class ModeSource(StrEnum):
    """``global.mode_source`` (04 global object)."""

    MANUAL = "manual"
    PRESENCE = "presence"  # P2


class HousePresence(StrEnum):
    """``GlobalState.house_presence`` (04). Derived at runtime, not persisted (P2)."""

    HOME = "home"
    ARRIVING = "arriving"
    AWAY = "away"
    UNKNOWN = "unknown"


class ZoneProfile(StrEnum):
    """``rooms[].zones[].profile`` (04 rooms map; 09 Hardware profiles)."""

    TADO_HOMEKIT = "tado_homekit"
    GENERIC = "generic"


class ZoneWriteMode(StrEnum):
    """``rooms[].zone_write_mode`` (04 rooms map)."""

    ALL = "all"
    PRIMARY = "primary"


class PreheatLevel(StrEnum):
    """``rooms[].preheat_level`` (04 rooms map). P3 feature, field is in the schema."""

    ECO = "eco"
    BALANCE = "balance"
    COMFORT = "comfort"


class OffStrategy(StrEnum):
    """``general.off_strategy`` (04 settings)."""

    HVAC_OFF = "hvac_off"
    FROST_SETPOINT = "frost_setpoint"


class LeaseMode(StrEnum):
    """``lease.mode`` (04 settings; 09 Lease modes)."""

    RENEW_SAME = "renew_same"
    RENEW_NUDGE = "renew_nudge"
    ALIGNED = "aligned"
    DISABLED = "disabled"


class SuggestionKind(StrEnum):
    """``suggestions.pending[].kind`` (04 suggestions object)."""

    NEW_ROOM = "new_room"
    ADD_TO_ROOM = "add_to_room"


class IgnoreReason(StrEnum):
    """``suggestions.ignored[].reason`` (04 suggestions object)."""

    DISMISSED = "dismissed"
    NOT_IMPORTED = "not_imported"


class NoticeId(StrEnum):
    """Known ``meta.acknowledged_notices`` ids / ``heatwise/notices/ack`` (04)."""

    TADO_SETTINGS = "tado_settings"
    DATA_RESET = "data_reset"


class NoticeCode(StrEnum):
    """``notice`` subscription event codes (04 Subscription events)."""

    WRITE_FAILED = "write_failed"
    LEASE_FAILING = "lease_failing"
    RECONCILED_OVERRIDE = "reconciled_override"
    TADO_FALLBACK_REASSERTED = "tado_fallback_reasserted"
    WINDOW_TIMEOUT = "window_timeout"  # P3
    PAIRING_ALREADY_CONFIRMED = "pairing_already_confirmed"  # P2


class DataResetReason(StrEnum):
    """``meta.data_reset.reason`` (04 meta object)."""

    CORRUPT = "corrupt"


class ConfigChangeKind(StrEnum):
    """``config`` subscription event ``what`` (04 Subscription events)."""

    ROOMS = "rooms"
    SCHEDULES = "schedules"
    SETTINGS = "settings"
    DEVICES = "devices"


class WindowEpisodeState(StrEnum):
    """``RoomState.window.state`` (04; P3)."""

    CLOSED = "closed"
    OPEN_PENDING = "open_pending"
    OPEN = "open"
    CLOSE_PENDING = "close_pending"
    SUPPRESSED = "suppressed"


# --- Dispatcher signals (04 Runtime room changes, Mechanics) ---------------------------

SIGNAL_ROOM_ADDED: Final = "heatwise_room_added"  # args: (room_id,)
SIGNAL_ROOM_UPDATED_PREFIX: Final = "heatwise_room_updated_"  # + room_id
SIGNAL_ROOM_REMOVED: Final = "heatwise_room_removed"  # args: (room_id,)
SIGNAL_DEVICE_ADDED: Final = "heatwise_device_added"  # args: (device_id,) (P2)
SIGNAL_DEVICE_REMOVED: Final = "heatwise_device_removed"  # args: (device_id,) (P2)
SIGNAL_GLOBAL_UPDATED: Final = "heatwise_global_updated"  # no args


def signal_room_updated(room_id: str) -> str:
    """Return the per-room dispatcher signal ``heatwise_room_updated_<room_id>``."""
    return f"{SIGNAL_ROOM_UPDATED_PREFIX}{room_id}"


# --- Domain error codes (04 Conventions) -------------------------------------------------
# Standard WebSocket codes (unauthorized, invalid_format, not_found,
# home_assistant_error, unknown_error, timeout) come from HA's websocket_api.

ERR_NOT_LOADED: Final = "not_loaded"
ERR_ROOM_NOT_FOUND: Final = "room_not_found"
ERR_SCHEDULE_NOT_FOUND: Final = "schedule_not_found"
ERR_DEVICE_NOT_FOUND: Final = "device_not_found"
ERR_SUGGESTION_NOT_FOUND: Final = "suggestion_not_found"
ERR_INVALID_SCHEDULE: Final = "invalid_schedule"  # data.violations[] {day,index,rule}
ERR_INVALID_TARGET: Final = "invalid_target"
ERR_INVALID_SETTING: Final = "invalid_setting"  # data.violations[]
ERR_ZONE_IN_USE: Final = "zone_in_use"
ERR_ENTITY_NOT_ELIGIBLE: Final = "entity_not_eligible"
ERR_NAME_CONFLICT: Final = "name_conflict"
ERR_REVISION_CONFLICT: Final = "revision_conflict"  # data.current
ERR_ROOM_DISABLED: Final = "room_disabled"
ERR_PHASE_DISABLED: Final = "phase_disabled"
ERR_PAIRING_EXPIRED: Final = "pairing_expired"  # P2
ERR_PAIRING_NOT_PENDING: Final = "pairing_not_pending"  # P2
ERR_INVALID_OWNER: Final = "invalid_owner"  # P2
ERR_IMPORT_INVALID: Final = "import_invalid"
ERR_IMPORT_UNSUPPORTED_VERSION: Final = "import_unsupported_version"
ERR_UI_VERSION_MISMATCH: Final = "ui_version_mismatch"  # data: integration/ui version
# Standard code reused by validators for structurally invalid input.
ERR_INVALID_FORMAT: Final = "invalid_format"

DOMAIN_ERROR_CODES: Final = frozenset(
    {
        ERR_NOT_LOADED,
        ERR_ROOM_NOT_FOUND,
        ERR_SCHEDULE_NOT_FOUND,
        ERR_DEVICE_NOT_FOUND,
        ERR_SUGGESTION_NOT_FOUND,
        ERR_INVALID_SCHEDULE,
        ERR_INVALID_TARGET,
        ERR_INVALID_SETTING,
        ERR_ZONE_IN_USE,
        ERR_ENTITY_NOT_ELIGIBLE,
        ERR_NAME_CONFLICT,
        ERR_REVISION_CONFLICT,
        ERR_ROOM_DISABLED,
        ERR_PHASE_DISABLED,
        ERR_PAIRING_EXPIRED,
        ERR_PAIRING_NOT_PENDING,
        ERR_INVALID_OWNER,
        ERR_IMPORT_INVALID,
        ERR_IMPORT_UNSUPPORTED_VERSION,
        ERR_UI_VERSION_MISMATCH,
    }
)

# --- Repairs issue ids (04 Repairs) ----------------------------------------------------
# Static ids; ids with a suffix are ``<prefix><suffix>`` (see the *_PREFIX constants).

ISSUE_STORE_MIGRATION_FAILED: Final = "store_migration_failed"
ISSUE_STORE_VERSION_UNSUPPORTED: Final = "store_version_unsupported"
ISSUE_ALL_ZONES_UNAVAILABLE: Final = "all_zones_unavailable"
ISSUE_TADO_SETTINGS_CHECK: Final = "tado_settings_check"
ISSUE_LEASE_CONFIG_INVALID: Final = "lease_config_invalid"
ISSUE_NEW_CLIMATE_PREFIX: Final = "new_climate_"  # + suggestion_id
ISSUE_ZONE_MISSING_PREFIX: Final = "zone_missing_"  # + room_id
ISSUE_ZONES_UNAVAILABLE_PREFIX: Final = "zones_unavailable_"  # + room_id
ISSUE_LEASE_RENEWAL_FAILING_PREFIX: Final = "lease_renewal_failing_"  # + entity_id
ISSUE_WRITE_FAILING_PREFIX: Final = "write_failing_"  # + entity_id

# --- Settings table (04 settings object) -------------------------------------------------


class SettingKind(StrEnum):
    """How a setting is validated."""

    FLOAT = "float"  # number, optional ``step`` grid
    INT = "int"
    BOOL = "bool"
    ENUM = "enum"
    OVERRIDE_POLICY = "override_policy"  # {type, duration_min}
    WEEK = "week"  # schedule week object, "copy:<day>" accepted
    ENTITY_LIST = "entity_list"  # unique ``<prefix>`` entity_ids, at most ``max_items``
    ENTITY_OR_NULL = "entity_or_null"  # one ``<prefix>`` entity_id or null


@dataclass(frozen=True, slots=True)
class SettingSpec:
    """One row of 04's settings table.

    ``key`` is the dotted path (``group.name``) and mirrors the Store ``settings``
    object and the JSON export key-for-key. ``minimum``/``maximum`` are the static
    bounds; cross-field rules (listed in ``cross``) are enforced by
    :func:`custom_components.heatwise.validation.validate_settings`.
    """

    key: str
    kind: SettingKind
    default: Any
    minimum: float | None = None
    maximum: float | None = None
    step: float | None = None
    choices: tuple[str, ...] | None = None
    cross: str | None = None  # human-readable cross-field rule (documentation only)
    prefix: str | None = None  # entity-id domain prefix for the ENTITY_* kinds
    max_items: int | None = None  # ENTITY_LIST length limit
    excluded: tuple[str, ...] = ()  # ENTITY_OR_NULL values that are refused
    phase: str = "mvp"

    @property
    def group(self) -> str:
        """Return the settings group (``general``, ``detection``, ...)."""
        return self.key.partition(".")[0]

    @property
    def name(self) -> str:
        """Return the setting name inside its group."""
        return self.key.partition(".")[2]


DEFAULT_SCHEDULE_WEEK: Final[dict[str, Any]] = {
    "mon": [
        {"start": "00:00", "target": 17.0},
        {"start": "06:30", "target": 20.0},
        {"start": "22:30", "target": 17.0},
    ],
    "tue": "copy:mon",
    "wed": "copy:mon",
    "thu": "copy:mon",
    "fri": "copy:mon",
    "sat": "copy:mon",
    "sun": "copy:mon",
}

DEFAULT_OVERRIDE_POLICY: Final[dict[str, Any]] = {
    "type": OverridePolicyType.UNTIL_NEXT_BLOCK.value,
    "duration_min": OVERRIDE_DURATION_DEFAULT_MIN,
}

_K = SettingKind

# ADR-021: the only presence source for now; phone webhooks (ADR-008) are deferred.
PRESENCE_SOURCE_HA_PERSON: Final = "ha_person"
PRESENCE_PARTICIPANTS_MAX: Final = 20

# MVP rows plus the P2 presence rows (ADR-021, Store 1.2). The ``window.*``, ``preheat.*``
# groups, ``devices.default_allowed_actions`` and the ring/webhook presence rows (ADR-008,
# deferred) are intentionally absent: they arrive through a Store migration when their
# phase ships (11 Migration policy rule 5/6). Unknown keys inside ``settings`` are
# preserved on load.
SETTINGS: Final[tuple[SettingSpec, ...]] = (
    SettingSpec("general.temp_min", _K.FLOAT, 5.0, 5.0, 15.0, 0.5, cross="< temp_max"),
    SettingSpec("general.temp_max", _K.FLOAT, 25.0, 16.0, 30.0, 0.5),
    SettingSpec("general.frost_protection_temp", _K.FLOAT, 10.0, 5.0, 12.0, 0.5),
    SettingSpec(
        "general.off_strategy",
        _K.ENUM,
        OffStrategy.HVAC_OFF.value,
        choices=tuple(s.value for s in OffStrategy),
    ),
    SettingSpec(
        "general.default_override_policy",
        _K.OVERRIDE_POLICY,
        DEFAULT_OVERRIDE_POLICY,
        cross="duration_min 5-720, required for fixed_duration",
    ),
    SettingSpec(
        "general.boost_temp",
        _K.FLOAT,
        25.0,
        5.0,
        30.0,
        0.5,
        cross="temp_min <= boost_temp <= temp_max",
    ),
    SettingSpec("general.boost_duration_min", _K.INT, 30, 5, 180),
    SettingSpec("general.away_temp_default", _K.FLOAT, 16.0, 5.0, 21.0, 0.5),  # FR-303
    SettingSpec("general.archive_retention_days", _K.INT, 30, 1, 365),
    SettingSpec("general.new_device_repairs_issue", _K.BOOL, False),
    SettingSpec("general.statistics_sensors", _K.BOOL, True),
    SettingSpec("general.default_schedule", _K.WEEK, DEFAULT_SCHEDULE_WEEK),
    SettingSpec(
        "presence.source",
        _K.ENUM,
        PRESENCE_SOURCE_HA_PERSON,
        choices=(PRESENCE_SOURCE_HA_PERSON,),
    ),  # ADR-021, FR-330
    SettingSpec("presence.auto_mode", _K.BOOL, True),  # FR-311
    SettingSpec(
        "presence.participants",
        _K.ENTITY_LIST,
        [],
        prefix="person.",
        max_items=PRESENCE_PARTICIPANTS_MAX,
    ),  # FR-331
    SettingSpec(
        "presence.approach_zone",
        _K.ENTITY_OR_NULL,
        None,
        prefix="zone.",
        excluded=("zone.home",),
    ),  # FR-332
    SettingSpec("presence.approach_timeout_min", _K.INT, 60, 10, 240),  # FR-333
    SettingSpec("detection.debounce_s", _K.INT, 10, 3, 60),
    SettingSpec("detection.echo_window_s", _K.INT, 15, 5, 120),
    SettingSpec("detection.setpoint_tolerance_c", _K.FLOAT, 0.1, 0.05, 0.5),
    SettingSpec("detection.verify_delay_s", _K.INT, 15, 5, 60),
    SettingSpec("detection.settle_s", _K.INT, 60, 10, 300),
    SettingSpec("detection.reconcile_timeout_s", _K.INT, 300, 60, 1800),
    SettingSpec("detection.reconcile_missed_transitions", _K.BOOL, True),
    SettingSpec("detection.tado_fallback_detection", _K.BOOL, True),
    SettingSpec("detection.zones_unavailable_issue_min", _K.INT, 15, 5, 1440),
    SettingSpec(
        "lease.mode",
        _K.ENUM,
        LeaseMode.RENEW_SAME.value,
        choices=tuple(m.value for m in LeaseMode),
    ),
    SettingSpec("lease.timer_min", _K.INT, 120, 60, 720),
    SettingSpec(
        "lease.interval_min",
        _K.INT,
        90,
        30,
        700,
        cross="<= timer_min - 20 (renewal modes)",
    ),
    SettingSpec(
        "lease.jitter_min",
        _K.INT,
        5,
        0,
        15,
        cross="interval_min - jitter_min >= 25",
    ),
    SettingSpec("lease.nudge_delta_c", _K.FLOAT, 0.5, 0.1, 1.0),
    SettingSpec("lease.nudge_hold_s", _K.INT, 5, 2, 30),
    SettingSpec("lease.aligned_write_delay_s", _K.INT, 120, 0, 600),
    SettingSpec("lease.failure_issue_after", _K.INT, 3, 1, 10),
    SettingSpec("writes.coalesce_s", _K.INT, 2, 0, 10),
    SettingSpec("writes.spacing_ms", _K.INT, 500, 100, 5000),
    SettingSpec("writes.max_per_zone_per_hour", _K.INT, 20, 6, 60),
    SettingSpec("writes.service_timeout_s", _K.INT, 10, 3, 30),
    SettingSpec("writes.retries", _K.INT, 2, 0, 5),
)

SETTINGS_BY_KEY: Final[dict[str, SettingSpec]] = {s.key: s for s in SETTINGS}
SETTING_GROUPS: Final[tuple[str, ...]] = (
    "general",
    "presence",
    "detection",
    "lease",
    "writes",
)

# --- Config-flow / entry data keys ------------------------------------------------------

CONF_IMPORT_AREA_IDS: Final = "import_area_ids"  # transient, consumed at first setup

# 04 Config flow, ``user`` step: link to the Tado settings checklist (08 Tado app settings).
# Same repository as ``documentation`` and ``issue_tracker`` in ``manifest.json``.
TADO_CHECKLIST_URL: Final = (
    "https://github.com/brodie124/hass-heatwise"
    "/blob/main/docs/08-hardware-tado-homekit.md#tado-app-settings"
)

# hass.data guard flag used by async_setup for once-per-process registration (04
# WebSocket commands, Registration). Later waves reuse it.
DATA_SETUP_DONE: Final = f"{DOMAIN}_setup_done"

# --- Coordinator, service layer and subscriptions (package p8, additive) ---------------

# 04 Subscription events: events per room are throttled to at most one per second.
SUBSCRIPTION_ROOM_THROTTLE_S: Final = 1.0
# 04 Runtime room changes, Operations: "Retention job: Daily".
ARCHIVE_PURGE_INTERVAL_H: Final = 24
# 04 heatwise/info: ``phases`` lists the phases this build implements.
INFO_PHASES: Final[tuple[str, ...]] = ("mvp",)
# 04 Repairs: ``tado_settings_check`` is cleared by acknowledging notice ``tado_settings``.
ISSUE_TO_NOTICE_ID: Final[dict[str, str]] = {
    ISSUE_TADO_SETTINGS_CHECK: NoticeId.TADO_SETTINGS.value,
}
# Subscription event types (04 Subscription events).
EVENT_SNAPSHOT: Final = "snapshot"
EVENT_ROOM_STATE: Final = "room_state"
EVENT_GLOBAL_STATE: Final = "global_state"
EVENT_CONFIG: Final = "config"
EVENT_SUGGESTIONS: Final = "suggestions"
EVENT_NOTICE: Final = "notice"
