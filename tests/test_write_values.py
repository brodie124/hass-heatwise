"""Value preparation, matching and readings (09 § Value preparation, Terms and notation).

Covers FR-237 (clamp + 0.5 °C step), FR-241 (frost setpoint as Off stand-in), FR-220
(plausibility filter) and FR-227 (jitter / lease due).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from homeassistant.core import State
import pytest

from custom_components.heatwise.const import (
    OFF,
    HvacCmdMode,
    LeaseMode,
    OffStrategy,
    ZoneProfile,
)
from custom_components.heatwise.engine.types import ZoneCommand
from custom_components.heatwise.engine.values import (
    command_matches,
    compute_lease_due,
    effective_off_is_frost,
    lease_jitter,
    lease_renews,
    prepare_command,
    read_zone,
    reading_as_target,
    step_and_clamp,
    target_matches,
)
from tests.harness import seed_data

TADO = ZoneProfile.TADO_HOMEKIT
GENERIC = ZoneProfile.GENERIC


def _settings(**groups: dict) -> dict:
    settings = seed_data()["settings"]
    for group, values in groups.items():
        settings[group].update(values)
    return settings


@pytest.mark.parametrize(
    ("value", "low", "high", "expected"),
    [
        (20.0, 5.0, 25.0, 20.0),
        (20.3, 5.0, 25.0, 20.5),  # nearest 0.5 step
        (20.2, 5.0, 25.0, 20.0),
        (30.0, 5.0, 25.0, 25.0),  # clamp to max
        (2.0, 5.0, 25.0, 5.0),  # clamp to min
        (22.4, 5.0, 22.4, 22.0),  # step rounded down after clamping above max
        (5.1, 5.2, 25.0, 5.5),  # rounded up when below an off-grid minimum
        (24.9, 5.0, 24.9, 24.5),
    ],
)
def test_step_and_clamp(value: float, low: float, high: float, expected: float) -> None:
    """FR-237: clamp to the entity's range and keep the 0.5 °C step."""
    assert step_and_clamp(value, low, high) == expected


def test_prepare_numeric_clamps_per_zone() -> None:
    """FR-237: the same E gives different values for zones with different ranges."""
    settings = _settings()
    wide = prepare_command(
        25.0, profile=TADO, settings=settings, min_temp=5.0, max_temp=25.0
    )
    narrow = prepare_command(
        25.0, profile=TADO, settings=settings, min_temp=5.0, max_temp=22.0
    )
    assert wide == ZoneCommand(HvacCmdMode.HEAT, 25.0)
    assert narrow == ZoneCommand(HvacCmdMode.HEAT, 22.0)


def test_off_default_is_hvac_off() -> None:
    """Off is written as ``hvac_mode: off`` by default (off_strategy = hvac_off)."""
    cmd = prepare_command(
        OFF, profile=TADO, settings=_settings(), min_temp=5.0, max_temp=25.0
    )
    assert cmd == ZoneCommand(HvacCmdMode.OFF, None)


def test_off_frost_setpoint_strategy() -> None:
    """off_strategy = frost_setpoint writes heat + the frost protection temperature."""
    settings = _settings(
        general={
            "off_strategy": OffStrategy.FROST_SETPOINT.value,
            "frost_protection_temp": 9.0,
        }
    )
    cmd = prepare_command(
        OFF, profile=GENERIC, settings=settings, min_temp=5.0, max_temp=25.0
    )
    assert cmd == ZoneCommand(HvacCmdMode.HEAT, 9.0)


def test_off_frost_setpoint_under_nudge_only_on_tado_zones() -> None:
    """An Off cannot be nudged: renew_nudge makes the Tado zone's Off a frost setpoint."""
    settings = _settings(lease={"mode": LeaseMode.RENEW_NUDGE.value})
    tado = prepare_command(
        OFF, profile=TADO, settings=settings, min_temp=5.0, max_temp=25.0
    )
    generic = prepare_command(
        OFF, profile=GENERIC, settings=settings, min_temp=5.0, max_temp=25.0
    )
    assert tado == ZoneCommand(HvacCmdMode.HEAT, 10.0)
    assert generic == ZoneCommand(HvacCmdMode.OFF, None)
    assert effective_off_is_frost("hvac_off", "renew_nudge", TADO)
    assert not effective_off_is_frost("hvac_off", "renew_same", TADO)


def test_command_matches_tolerance() -> None:
    """Matching is within detection.setpoint_tolerance_c (0.1 °C)."""
    cmd = ZoneCommand(HvacCmdMode.HEAT, 20.0)
    assert command_matches(cmd, "heat", 20.1, 0.1)
    assert not command_matches(cmd, "heat", 20.3, 0.1)
    assert not command_matches(cmd, "off", None, 0.1)
    off = ZoneCommand(HvacCmdMode.OFF, None)
    assert command_matches(off, "off", None, 0.1)
    assert not command_matches(off, "heat", 10.0, 0.1)
    assert not command_matches(None, "heat", 20.0, 0.1)


def test_target_matches_uses_clamped_value_and_off_representation() -> None:
    """E above the zone maximum still "matches" a zone sitting at its maximum."""
    settings = _settings()
    assert target_matches(
        25.0,
        "heat",
        22.0,
        profile=TADO,
        settings=settings,
        min_temp=5.0,
        max_temp=22.0,
    )
    assert target_matches(
        OFF, "off", None, profile=TADO, settings=settings, min_temp=5.0, max_temp=25.0
    )
    frost = _settings(general={"off_strategy": "frost_setpoint"})
    assert target_matches(
        OFF, "heat", 10.0, profile=TADO, settings=frost, min_temp=5.0, max_temp=25.0
    )
    assert not target_matches(
        OFF, "off", None, profile=TADO, settings=frost, min_temp=5.0, max_temp=25.0
    )


def test_reading_as_target() -> None:
    """Observed values become override targets: 0.1 rounding, Off representation."""
    settings = _settings()
    assert reading_as_target("off", None, profile=TADO, settings=settings) == OFF
    assert reading_as_target("heat", 21.04, profile=TADO, settings=settings) == 21.0
    assert reading_as_target("heat", None, profile=TADO, settings=settings) is None
    frost = _settings(general={"off_strategy": "frost_setpoint"})
    assert reading_as_target("heat", 10.0, profile=TADO, settings=frost) == OFF


def _state(mode: str, **attrs: object) -> State:
    base = {
        "min_temp": 5.0,
        "max_temp": 25.0,
        "hvac_modes": ["heat", "off"],
        "temperature": 20.0,
        "current_temperature": 19.0,
    }
    base.update(attrs)
    return State("climate.x", mode, base)


def test_read_zone_plausibility_filter() -> None:
    """FR-220: out-of-range target / unknown mode are implausible; unavailable too."""
    assert read_zone(_state("heat")).plausible
    assert not read_zone(_state("heat", temperature=100.0)).plausible
    assert not read_zone(_state("cool")).plausible  # not in hvac_modes
    assert not read_zone(None).available
    assert not read_zone(State("climate.x", "unavailable")).available
    hot = read_zone(_state("heat", current_temperature=100.0))
    assert hot.plausible
    assert not hot.current_temperature_plausible


def test_lease_jitter_is_deterministic_and_bounded() -> None:
    """FR-227: jitter in [0, jitter_min] derived from the entity id, stable."""
    a = lease_jitter("climate.a", 5)
    assert a == lease_jitter("climate.a", 5)
    values = {lease_jitter(f"climate.z{i}", 5) for i in range(20)}
    assert len(values) > 10  # spread out
    assert all(timedelta(0) <= v <= timedelta(minutes=5) for v in values)
    assert lease_jitter("climate.a", 0) == timedelta(0)


def test_compute_lease_due_and_renews() -> None:
    """lease_due_at = last_write_ok_at + interval - jitter; only tado zones renew."""
    settings = _settings()
    at = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)
    due = compute_lease_due(at, settings, "climate.a")
    assert due is not None
    assert (
        at + timedelta(minutes=85) <= due <= at + timedelta(minutes=90)
    )  # 90 min minus 0-5 min jitter
    assert compute_lease_due(None, settings, "climate.a") is None
    assert lease_renews(settings, TADO)
    assert not lease_renews(settings, GENERIC)
    assert not lease_renews(_settings(lease={"mode": "aligned"}), TADO)
    assert not lease_renews(_settings(lease={"mode": "disabled"}), TADO)
