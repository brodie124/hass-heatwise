"""Value preparation, zone readings and small shared helpers of the write path (p5).

Spec: ``docs/09-control-logic.md`` § Terms and notation (effective Off representation,
"matches"), § Zone readings and plausibility filter (P14), § Value preparation, § Lease
pattern (jitter, renewal schedule).

Everything here is pure (no Home Assistant state access except
:func:`read_zone`, which only reads a state object) so the writer, lease manager,
classifier and reconciler share one definition of "what is written" and "what matches".

Decisions
---------
* A numeric *E* is clamped to the zone's ``min_temp``/``max_temp`` (read from the entity)
  and put on the 0.5 °C step: nearest step, then rounded down when that exceeds the
  maximum (09 Value preparation) and up when it falls below the minimum.
* "Matches" compares against the **prepared** command (clamped, stepped, effective Off
  representation), not the raw *E*: a zone whose maximum is below *E* would otherwise
  never match and every startup would report a mismatch.
* **Units (04 § Conventions).** The Store and the engine are °C. Zone states and the
  ``climate.set_temperature`` service use HA's system unit (``hass.config.units``;
  HA converts a service temperature from the system unit to the entity's native unit and
  checks it against the native ``min_temp``/``max_temp``, and it reports state attributes
  converted to the system unit). :func:`read_zone` therefore converts ``temperature``,
  ``current_temperature``, ``min_temp`` and ``max_temp`` to °C, and the writer converts
  an outgoing °C value with :func:`to_service_temperature`. ``target_temp_step`` is not
  read: the 0.5 °C step is Heatwise's own (``TEMP_STEP_C``). HA rounds °F state
  attributes to whole degrees unless the entity sets a finer precision, so on a °F
  system "matches" widens the 0.1 °C tolerance to that display rounding
  (:func:`detection_tolerance`); the setting itself stays in °C.
* The plausibility filter (P14) discards a reading whose target lies outside
  [``min_temp`` - 0.5, ``max_temp`` + 0.5] or whose mode is not in ``hvac_modes``. The
  ``current_temperature`` range check only concerns readings (room temperature), never
  the classification of the commanded ``(mode, target)`` pair, so it is exposed as
  :attr:`ZoneReading.current_temperature_plausible` and not part of ``plausible``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
import hashlib
import math
from typing import Any, Protocol

from homeassistant.core import Context, HomeAssistant, State

from ..const import (
    OFF,
    PLAUSIBLE_TEMP_MAX_C,
    PLAUSIBLE_TEMP_MIN_C,
    TEMP_STEP_C,
    HvacCmdMode,
    LeaseMode,
    NoticeCode,
    OffStrategy,
    ZoneProfile,
)
from ..models import Settings, Target
from .types import ZoneCommand
from .units import UNIT_C, UNIT_F

__all__ = [
    "DEFAULT_MAX_TEMP",
    "DEFAULT_MIN_TEMP",
    "NoticeSink",
    "ZoneReading",
    "command_matches",
    "compute_lease_due",
    "detection_tolerance",
    "effective_off_is_frost",
    "lease_jitter",
    "lease_renews",
    "new_own_context",
    "prepare_command",
    "read_zone",
    "read_zone_of",
    "reading_as_target",
    "step_and_clamp",
    "target_matches",
    "to_celsius",
    "to_service_temperature",
]

# Only used when an entity does not report min_temp/max_temp at all (HA's climate base
# class always does, so this is a last-resort guard, never an assumption).
DEFAULT_MIN_TEMP = 5.0
DEFAULT_MAX_TEMP = 25.0

_UNAVAILABLE_STATES = frozenset({"unavailable", "unknown"})

# HA rounds a °F climate attribute to whole degrees (``ClimateEntity.precision``) unless
# the entity sets a finer one, so a reading can be off by up to 0.5 °F from what was
# written. In °C that is 5/18 °C; the epsilon keeps the exact boundary inside.
_FAHRENHEIT_DISPLAY_ROUNDING_C = 0.5 * 5 / 9 + 1e-6


def to_celsius(value: float | None, unit: str = UNIT_C) -> float | None:
    """Convert a zone value in HA's system ``unit`` to °C (``None`` passes through)."""
    if value is None or unit != UNIT_F:
        return value
    return (value - 32) * 5 / 9


def to_service_temperature(celsius: float, unit: str = UNIT_C) -> float:
    """Return a °C value in HA's system unit for a ``climate.set_temperature`` call.

    HA converts it back to the entity's native unit and range-checks it there. 0.5 °C
    steps are exact at one decimal in °F; two decimals cover nudge deltas.
    """
    if unit != UNIT_F:
        return celsius
    return round(celsius * 9 / 5 + 32, 2)


def detection_tolerance(settings: Settings, unit: str = UNIT_C) -> float:
    """Return ``detection.setpoint_tolerance_c`` widened to the °F display rounding."""
    tolerance = float(settings["detection"]["setpoint_tolerance_c"])
    if unit == UNIT_F:
        return max(tolerance, _FAHRENHEIT_DISPLAY_ROUNDING_C)
    return tolerance


class NoticeSink(Protocol):
    """Receiver of ``notice`` events (04 Subscription events; wave 3 fans them out)."""

    def __call__(self, code: NoticeCode, data: Mapping[str, Any]) -> None:
        """Emit a notice ``code`` with its ``data``."""


# --- Value preparation -----------------------------------------------------------------


def step_and_clamp(
    value: float,
    min_temp: float,
    max_temp: float,
    step: float = TEMP_STEP_C,
) -> float:
    """Clamp ``value`` to the zone range and put it on the ``step`` grid (09 Value prep).

    Nearest step first; if that exceeds ``max_temp`` it is rounded down, if it falls
    below ``min_temp`` it is rounded up. When no step fits inside the range (degenerate
    range) the clamped value is returned as is.
    """
    clamped = min(max(value, min_temp), max_temp)
    stepped = round(round(clamped / step) * step, 4)
    if stepped > max_temp:
        stepped = round(math.floor(max_temp / step) * step, 4)
    if stepped < min_temp:
        stepped = round(math.ceil(min_temp / step) * step, 4)
    if stepped < min_temp or stepped > max_temp:
        return clamped
    return stepped


def effective_off_is_frost(
    off_strategy: str, lease_mode: str, profile: ZoneProfile | str
) -> bool:
    """Return True when Off is written as a frost setpoint for this zone (09 Terms).

    That is ``general.off_strategy = frost_setpoint``, or ``lease.mode = renew_nudge``
    on a ``tado_homekit`` zone (an Off cannot be nudged).
    """
    if off_strategy == OffStrategy.FROST_SETPOINT:
        return True
    return lease_mode == LeaseMode.RENEW_NUDGE and profile == ZoneProfile.TADO_HOMEKIT


def prepare_command(
    target: Target,
    *,
    profile: ZoneProfile | str,
    settings: Settings,
    min_temp: float,
    max_temp: float,
) -> ZoneCommand:
    """Turn the effective target *E* into the command for one zone (09 Value prep, Off).

    ``"off"`` -> ``(off, None)`` by default; the frost-setpoint variant -> ``(heat,
    frost_protection_temp)`` clamped to the zone. A number is clamped and stepped.
    """
    general = settings["general"]
    if target == OFF:
        if effective_off_is_frost(
            general["off_strategy"], settings["lease"]["mode"], profile
        ):
            return ZoneCommand(
                HvacCmdMode.HEAT,
                step_and_clamp(
                    float(general["frost_protection_temp"]), min_temp, max_temp
                ),
            )
        return ZoneCommand(HvacCmdMode.OFF, None)
    return ZoneCommand(
        HvacCmdMode.HEAT, step_and_clamp(float(target), min_temp, max_temp)
    )


def command_matches(
    command: ZoneCommand | None,
    hvac_mode: str | None,
    temperature: float | None,
    tolerance: float,
) -> bool:
    """Return True when an actual ``(mode, temperature)`` equals ``command`` (09 matches).

    ``off`` <=> mode ``off``; ``heat`` with target *T* <=> mode ``heat`` and
    ``|temperature - T| <= tolerance`` (a tiny epsilon absorbs float noise).
    """
    if command is None or hvac_mode is None:
        return False
    if command.hvac_mode == HvacCmdMode.OFF:
        return hvac_mode == HvacCmdMode.OFF
    if hvac_mode != HvacCmdMode.HEAT or temperature is None or command.target is None:
        return False
    return abs(temperature - command.target) <= tolerance + 1e-9


def target_matches(
    target: Target,
    hvac_mode: str | None,
    temperature: float | None,
    *,
    profile: ZoneProfile | str,
    settings: Settings,
    min_temp: float,
    max_temp: float,
    unit: str = UNIT_C,
) -> bool:
    """Return True when an actual state matches the target ``target`` for this zone.

    Uses the zone's effective Off representation (frost setpoint variants match
    ``heat`` within tolerance of the frost temperature) and the clamped numeric value.
    """
    command = prepare_command(
        target,
        profile=profile,
        settings=settings,
        min_temp=min_temp,
        max_temp=max_temp,
    )
    tolerance = detection_tolerance(settings, unit)
    return command_matches(command, hvac_mode, temperature, tolerance)


def reading_as_target(
    hvac_mode: str,
    temperature: float | None,
    *,
    profile: ZoneProfile | str,
    settings: Settings,
    unit: str = UNIT_C,
) -> Target | None:
    """Convert an actual zone state to a :data:`Target` (override/reconciled value).

    ``off`` -> ``"off"``; with the frost representation ``heat`` within tolerance of the
    frost temperature -> ``"off"`` (09: matching uses the effective Off representation);
    otherwise the temperature rounded to 0.1 °C (OV-3 for external/reconciled values).
    Returns ``None`` for an unusable reading (no temperature while heating).
    """
    if hvac_mode == HvacCmdMode.OFF:
        return OFF
    if hvac_mode != HvacCmdMode.HEAT or temperature is None:
        return None
    general = settings["general"]
    if effective_off_is_frost(
        general["off_strategy"], settings["lease"]["mode"], profile
    ) and abs(temperature - float(general["frost_protection_temp"])) <= (
        detection_tolerance(settings, unit)
    ):
        return OFF
    return round(float(temperature), 1)


# --- Zone readings and plausibility (P14) -------------------------------------------------


@dataclass(frozen=True, slots=True)
class ZoneReading:
    """A zone's actual state, already read from a climate state object.

    ``available`` is False for ``unavailable``/``unknown``/missing states. ``plausible``
    applies the P14 target and mode checks; it is only meaningful when ``available``.
    ``target`` is the ``temperature`` attribute (``None`` when absent, e.g. Off).
    """

    available: bool
    hvac_mode: str | None
    target: float | None
    current_temperature: float | None
    min_temp: float
    max_temp: float
    plausible: bool
    current_temperature_plausible: bool
    last_changed: datetime | None
    context: Context | None


def read_zone_of(hass: HomeAssistant, entity_id: str) -> ZoneReading:
    """Read ``entity_id`` in HA's current temperature unit (see :func:`read_zone`)."""
    return read_zone(hass.states.get(entity_id), hass.config.units.temperature_unit)


def read_zone(state: State | None, unit: str = UNIT_C) -> ZoneReading:
    """Read ``state`` (a ``climate.*`` state, or ``None``) into a :class:`ZoneReading`.

    ``unit`` is HA's system temperature unit, in which the state's temperatures are
    expressed; the reading is always in °C.
    """
    if state is None or state.state in _UNAVAILABLE_STATES:
        return ZoneReading(
            False,
            None,
            None,
            None,
            DEFAULT_MIN_TEMP,
            DEFAULT_MAX_TEMP,
            False,
            False,
            state.last_changed if state is not None else None,
            state.context if state is not None else None,
        )
    attrs = state.attributes
    min_temp = to_celsius(_as_float(attrs.get("min_temp")), unit)
    max_temp = to_celsius(_as_float(attrs.get("max_temp")), unit)
    if min_temp is None:
        min_temp = DEFAULT_MIN_TEMP
    if max_temp is None:
        max_temp = DEFAULT_MAX_TEMP
    target = to_celsius(_as_float(attrs.get("temperature")), unit)
    current = to_celsius(_as_float(attrs.get("current_temperature")), unit)
    modes = attrs.get("hvac_modes")
    mode_ok = not isinstance(modes, list | tuple) or state.state in modes
    target_ok = target is None or (min_temp - 0.5 <= target <= max_temp + 0.5)
    current_ok = current is None or (
        PLAUSIBLE_TEMP_MIN_C <= current <= PLAUSIBLE_TEMP_MAX_C
    )
    return ZoneReading(
        True,
        state.state,
        target,
        current,
        min_temp,
        max_temp,
        mode_ok and target_ok,
        current_ok,
        state.last_changed,
        state.context,
    )


def _as_float(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        return float(value)
    except TypeError, ValueError:
        return None


# --- Contexts ----------------------------------------------------------------------------


def new_own_context(trigger: Context | None) -> Context:
    """Return the writer's own context for one write (09 Write sequence).

    ``user_id`` is the initiating HA user and ``parent_id`` the triggering context's id,
    so the logbook attributes the change correctly (04 Permissions). Both are ``None``
    for automatic writes.
    """
    if trigger is None:
        return Context()
    return Context(user_id=trigger.user_id, parent_id=trigger.id)


# --- Lease helpers (09 Renewal schedule) ---------------------------------------------------


def lease_jitter(entity_id: str, jitter_min: float) -> timedelta:
    """Return the deterministic per-zone jitter in [0, ``jitter_min``] minutes.

    Derived from a SHA-256 of the ``entity_id`` (not ``hash()``, which is randomised per
    process), so zones of a house are spread out and the value is stable across
    restarts.
    """
    digest = hashlib.sha256(entity_id.encode()).digest()
    fraction = int.from_bytes(digest[:8], "big") / float(2**64)
    return timedelta(minutes=jitter_min * fraction)


def lease_renews(settings: Settings, profile: ZoneProfile | str) -> bool:
    """Return True when zones of ``profile`` are renewed under the current lease mode."""
    return profile == ZoneProfile.TADO_HOMEKIT and settings["lease"]["mode"] in (
        LeaseMode.RENEW_SAME,
        LeaseMode.RENEW_NUDGE,
    )


def compute_lease_due(
    last_write_ok_at: datetime | None,
    settings: Settings,
    entity_id: str,
) -> datetime | None:
    """Return ``last_write_ok_at + interval_min - jitter(zone)`` (09 Renewal schedule)."""
    if last_write_ok_at is None:
        return None
    lease = settings["lease"]
    return (
        last_write_ok_at
        + timedelta(minutes=lease["interval_min"])
        - lease_jitter(entity_id, lease["jitter_min"])
    )
