"""Display-unit conversion at the service boundary (04 § Conventions, "Units").

The Store and the engine use °C. Every response and event that contains temperatures
converts to HA's unit system (``°C`` or ``°F``) and every command value is converted
back, rounding to the 0.5 °C step (°F input is rounded to the nearest 0.5 °C after
conversion). Differences (tolerances, nudge sizes) convert without the 32 offset.

Requirements: FR-123 (everything usable from the web UI), 05 IR-15/IR-16 via 04.
"""

from __future__ import annotations

from collections.abc import Mapping
import copy
from typing import Any

from ..const import OFF, TEMP_STEP_C, WEEKDAYS

__all__ = [
    "SETTING_TEMP_ABSOLUTE",
    "SETTING_TEMP_DELTA",
    "UNIT_C",
    "UNIT_F",
    "Units",
]

UNIT_C = "°C"
UNIT_F = "°F"

# Settings (04 settings table) whose value is an absolute temperature / a difference.
SETTING_TEMP_ABSOLUTE = frozenset(
    {
        "general.temp_min",
        "general.temp_max",
        "general.frost_protection_temp",
        "general.boost_temp",
        "general.away_temp_default",
    }
)
SETTING_TEMP_DELTA = frozenset(
    {"detection.setpoint_tolerance_c", "lease.nudge_delta_c"}
)


class Units:
    """Converter between the Store's °C and the display unit."""

    def __init__(self, unit: str = UNIT_C) -> None:
        """Create a converter for ``unit`` (``°C`` or ``°F``)."""
        self.unit = UNIT_F if unit == UNIT_F else UNIT_C

    @property
    def fahrenheit(self) -> bool:
        """Return True for a °F system."""
        return self.unit == UNIT_F

    # --- numbers ---------------------------------------------------------------------

    def to_display(self, celsius: float) -> float:
        """Return an absolute temperature in the display unit (1 decimal)."""
        if not self.fahrenheit:
            return round(float(celsius), 1)
        return round(float(celsius) * 9 / 5 + 32, 1)

    def from_display(self, value: float) -> float:
        """Return an absolute display-unit value in °C.

        °C input is passed through unchanged (an off-step value is rejected later as
        ``invalid_target`` / ``invalid_schedule``); °F input is rounded to the nearest
        0.5 °C after conversion (04 Conventions).
        """
        if not self.fahrenheit:
            return float(value)
        celsius = (float(value) - 32) * 5 / 9
        return round(round(celsius / TEMP_STEP_C) * TEMP_STEP_C, 4)

    def delta_to_display(self, celsius: float) -> float:
        """Return a temperature *difference* in the display unit."""
        return round(float(celsius) * (9 / 5 if self.fahrenheit else 1), 2)

    def delta_from_display(self, value: float) -> float:
        """Return a display-unit *difference* in °C (2 decimals)."""
        return round(float(value) * (5 / 9 if self.fahrenheit else 1), 2)

    # --- targets ("off" passes through) ----------------------------------------------

    def target_to_display(self, target: Any) -> Any:
        """Convert a block/override target (number or ``"off"``/None) for display."""
        if target is None or target == OFF or isinstance(target, str):
            return target
        return self.to_display(target)

    def target_from_display(self, target: Any) -> Any:
        """Convert a client target to °C; non-numbers pass through unchanged."""
        if (
            target is None
            or isinstance(target, str | bool)
            or not isinstance(target, int | float)
        ):
            return target
        return self.from_display(target)

    # --- composite objects -----------------------------------------------------------

    def days_to_display(self, days: Mapping[str, Any]) -> dict[str, Any]:
        """Return a copy of a week object with block targets in the display unit."""
        return self._map_days(days, self.target_to_display)

    def days_from_display(self, days: Any) -> Any:
        """Return a copy of a client week with targets in °C (shorthand untouched)."""
        if not isinstance(days, Mapping):
            return days
        return self._map_days(days, self.target_from_display)

    @staticmethod
    def _map_days(days: Mapping[str, Any], convert: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, blocks in days.items():
            if key in WEEKDAYS and isinstance(blocks, list):
                out[key] = [
                    {**block, "target": convert(block["target"])}
                    if isinstance(block, Mapping) and "target" in block
                    else copy.deepcopy(block)
                    for block in blocks
                ]
            else:
                out[key] = copy.deepcopy(blocks)
        return out

    def settings_to_display(self, settings: Mapping[str, Any]) -> dict[str, Any]:
        """Return a copy of the Store ``settings`` with temperatures in display units."""
        out = copy.deepcopy(dict(settings))
        for key in SETTING_TEMP_ABSOLUTE:
            group, _, name = key.partition(".")
            if isinstance(out.get(group), dict) and name in out[group]:
                out[group][name] = self.to_display(out[group][name])
        for key in SETTING_TEMP_DELTA:
            group, _, name = key.partition(".")
            if isinstance(out.get(group), dict) and name in out[group]:
                out[group][name] = self.delta_to_display(out[group][name])
        general = out.get("general")
        if isinstance(general, dict) and isinstance(
            general.get("default_schedule"), Mapping
        ):
            general["default_schedule"] = self.days_to_display(
                general["default_schedule"]
            )
        return out

    def settings_from_display(self, update: Any) -> Any:
        """Return a partial client ``settings`` object with temperatures in °C.

        Non-numeric values and unknown keys pass through so validation reports them.
        """
        if not isinstance(update, Mapping):
            return update
        out = copy.deepcopy(dict(update))
        for group, group_value in list(out.items()):
            if not isinstance(group_value, dict):
                continue
            for name, value in list(group_value.items()):
                key = f"{group}.{name}"
                numeric = isinstance(value, int | float) and not isinstance(value, bool)
                if key in SETTING_TEMP_ABSOLUTE and numeric:
                    group_value[name] = self.from_display(value)
                elif key in SETTING_TEMP_DELTA and numeric:
                    group_value[name] = self.delta_from_display(value)
                elif key == "general.default_schedule":
                    group_value[name] = self.days_from_display(value)
        return out
