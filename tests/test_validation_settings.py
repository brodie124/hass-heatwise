"""Settings validation (04 settings object, ``invalid_setting``).

Requirements: FR-011 (settings live in the Store), FR-012 (documented default and range
per tunable; a partial update is validated as a whole), FR-229 (``lease.interval_min <=
lease.timer_min - 20``, tolerated for stored data), FR-218 (override policy ranges),
FR-241 (frost protection 5-12 °C), FR-203 (``off_strategy``).
"""

from __future__ import annotations

import copy
import dataclasses
from typing import Any

import pytest

from custom_components.heatwise.const import (
    SETTINGS,
    SETTINGS_BY_KEY,
    SettingKind,
    SettingSpec,
)
from custom_components.heatwise.store import default_settings
from custom_components.heatwise.validation import (
    apply_settings_update,
    validate_settings,
)


def _set(settings: dict[str, Any], key: str, value: Any) -> dict[str, Any]:
    group, _, name = key.partition(".")
    out = copy.deepcopy(settings)
    out[group][name] = value
    return out


def _rules(violations) -> set[tuple[str, str]]:
    return {(v["key"], v["rule"]) for v in violations}


def test_defaults_are_valid():
    assert validate_settings(default_settings()) == []


def test_table_covers_every_mvp_group_and_key_is_unique():
    assert len({s.key for s in SETTINGS}) == len(SETTINGS) == 33
    assert SETTINGS_BY_KEY["lease.timer_min"].default == 120


@pytest.mark.parametrize("spec", SETTINGS, ids=lambda s: s.key)
def test_every_setting_default_is_inside_its_own_range(spec: SettingSpec):
    if spec.minimum is not None:
        assert spec.default >= spec.minimum
    if spec.maximum is not None:
        assert spec.default <= spec.maximum
    if spec.kind is SettingKind.ENUM:
        assert spec.default in spec.choices


_NUMERIC = [s for s in SETTINGS if s.kind in (SettingKind.INT, SettingKind.FLOAT)]


@pytest.mark.parametrize("spec", _NUMERIC, ids=lambda s: s.key)
def test_numeric_range_edges(spec: SettingSpec):
    base = default_settings()
    # The cross-field rules couple a few settings; set partners so only the range applies.
    base["general"]["temp_min"] = 5.0
    base["general"]["temp_max"] = (
        30.0 if spec.key != "general.temp_max" else base["general"]["temp_max"]
    )
    step = spec.step or (1 if spec.kind is SettingKind.INT else 0.05)

    below = spec.minimum - step
    above = spec.maximum + step
    assert (spec.key, "range") in _rules(validate_settings(_set(base, spec.key, below)))
    assert (spec.key, "range") in _rules(validate_settings(_set(base, spec.key, above)))
    for edge in (spec.minimum, spec.maximum):
        violations = validate_settings(
            _set(base, spec.key, edge), tolerate_lease_config=True
        )
        assert (spec.key, "range") not in _rules(violations), (spec.key, edge)
        assert (spec.key, "type") not in _rules(violations)


@pytest.mark.parametrize(
    ("key", "off_grid", "on_grid"),
    [
        ("general.temp_min", 5.3, 5.5),
        ("general.temp_max", 20.3, 20.5),
        ("general.frost_protection_temp", 8.3, 8.5),
        ("general.boost_temp", 20.3, 20.5),
    ],
)
def test_temperature_settings_must_be_on_half_degree_step(
    key: str, off_grid: float, on_grid: float
):
    settings = default_settings()
    assert (key, "step") in _rules(validate_settings(_set(settings, key, off_grid)))
    assert (key, "step") not in _rules(validate_settings(_set(settings, key, on_grid)))


@pytest.mark.parametrize(
    ("key", "bad"),
    [
        ("general.temp_min", "5"),
        ("general.temp_min", True),
        ("general.temp_min", None),
        ("general.temp_min", float("nan")),
        ("general.boost_duration_min", 30.0),  # int settings are strict
        ("general.boost_duration_min", True),
        ("detection.debounce_s", "10"),
        ("lease.mode", 1),
        ("general.statistics_sensors", 1),
        ("detection.reconcile_missed_transitions", "yes"),
    ],
)
def test_wrong_types_are_type_violations(key: str, bad: Any):
    assert (key, "type") in _rules(
        validate_settings(_set(default_settings(), key, bad))
    )


@pytest.mark.parametrize(
    ("key", "bad"),
    [
        ("lease.mode", "always"),
        ("general.off_strategy", "frost"),
    ],
)
def test_enums_reject_unknown_values(key: str, bad: str):
    assert (key, "choice") in _rules(
        validate_settings(_set(default_settings(), key, bad))
    )


@pytest.mark.parametrize("mode", ["renew_same", "renew_nudge", "aligned", "disabled"])
def test_every_lease_mode_is_accepted(mode: str):
    assert validate_settings(_set(default_settings(), "lease.mode", mode)) == []


@pytest.mark.parametrize("strategy", ["hvac_off", "frost_setpoint"])
def test_every_off_strategy_is_accepted(strategy: str):
    assert (
        validate_settings(_set(default_settings(), "general.off_strategy", strategy))
        == []
    )


# --- cross-field rules ---------------------------------------------------------------------------


def test_narrowest_valid_selectable_range_is_accepted():
    # 04 ranges: temp_min <= 15 and temp_max >= 16, so min < max holds by construction.
    s = _set(default_settings(), "general.temp_min", 15.0)
    s = _set(s, "general.temp_max", 16.0)
    s = _set(s, "general.boost_temp", 16.0)
    s = _set(
        s,
        "general.default_schedule",
        {
            d: [{"start": "00:00", "target": 16.0}]
            for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
        },
    )
    assert validate_settings(s) == []


def test_temp_min_not_below_temp_max_is_flagged(monkeypatch):
    """The table's ranges make ``temp_min < temp_max`` automatic, so the cross-field rule
    is defensive; prove it fires by widening the two specs."""
    from custom_components.heatwise import validation

    widened = tuple(
        dataclasses.replace(s, minimum=5.0, maximum=30.0)
        if s.key in {"general.temp_min", "general.temp_max"}
        else s
        for s in SETTINGS
    )
    monkeypatch.setattr(validation, "SETTINGS", widened)
    s = _set(default_settings(), "general.temp_min", 20.0)
    s = _set(s, "general.temp_max", 20.0)
    s = _set(s, "general.boost_temp", 20.0)
    assert ("general.temp_min", "temp_min_lt_temp_max") in _rules(validate_settings(s))


def test_boost_temp_must_be_inside_selectable_range():
    s = _set(default_settings(), "general.temp_max", 22.0)  # boost 25 > 22
    assert ("general.boost_temp", "boost_temp_range") in _rules(validate_settings(s))
    s = _set(default_settings(), "general.temp_min", 10.0)
    s = _set(s, "general.boost_temp", 9.5)
    assert ("general.boost_temp", "boost_temp_range") in _rules(validate_settings(s))
    s = _set(default_settings(), "general.boost_temp", 25.0)
    assert validate_settings(s) == []


@pytest.mark.parametrize(
    ("timer", "interval", "ok"),
    [
        (120, 100, True),  # timer - 20 is the maximum
        (120, 101, False),
        (60, 40, True),
        (60, 41, False),
        (720, 700, True),
        (120, 30, True),
    ],
)
def test_lease_interval_must_leave_20_minutes_before_timer(
    timer: int, interval: int, ok: bool
):
    s = _set(default_settings(), "lease.timer_min", timer)
    s = _set(s, "lease.interval_min", interval)
    s = _set(s, "lease.jitter_min", 0)
    rules = _rules(validate_settings(s))
    assert (("lease.interval_min", "lease_interval_vs_timer") in rules) is (not ok)


def test_lease_interval_rule_can_be_tolerated_for_stored_data():
    s = _set(default_settings(), "lease.interval_min", 115)
    assert validate_settings(s) != []
    assert validate_settings(s, tolerate_lease_config=True) == []


@pytest.mark.parametrize(
    ("interval", "jitter", "ok"),
    [(30, 5, True), (30, 6, False), (45, 15, True), (36, 15, False), (90, 15, True)],
)
def test_lease_jitter_must_keep_interval_minus_jitter_at_least_25(
    interval: int, jitter: int, ok: bool
):
    s = _set(default_settings(), "lease.interval_min", interval)
    s = _set(s, "lease.jitter_min", jitter)
    rules = _rules(validate_settings(s))
    assert (("lease.jitter_min", "lease_jitter_vs_interval") in rules) is (not ok)


# --- structure ----------------------------------------------------------------------------------------


def test_missing_keys_are_reported_unless_partial_is_allowed():
    s = default_settings()
    del s["writes"]["retries"]
    del s["lease"]
    rules = _rules(validate_settings(s))
    assert ("writes.retries", "missing") in rules
    assert ("lease.mode", "missing") in rules
    assert validate_settings(s, require_complete=False) == []


def test_unknown_keys_rejected_for_set_but_allowed_for_store():
    s = default_settings()
    s["general"]["brand_new"] = 1
    s["presence"] = {"auto_mode": True}  # later-phase group
    assert ("general.brand_new", "unknown_key") in _rules(validate_settings(s))
    assert ("presence.auto_mode", "unknown_key") in _rules(validate_settings(s))
    assert validate_settings(s, allow_unknown=True) == []


def test_non_mapping_settings_and_groups():
    assert validate_settings(None) == [{"key": "", "rule": "type"}]
    s = default_settings()
    s["extra"] = 5
    assert ("extra", "type") in _rules(validate_settings(s))


# --- override policy ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("policy", "ok"),
    [
        ({"type": "until_next_block", "duration_min": 120}, True),
        ({"type": "until_next_block"}, True),
        ({"type": "until_next_block", "duration_min": None}, True),
        ({"type": "fixed_duration", "duration_min": 15}, True),
        ({"type": "fixed_duration", "duration_min": 720}, True),
        ({"type": "fixed_duration", "duration_min": 14}, False),
        ({"type": "fixed_duration", "duration_min": 721}, False),
        ({"type": "fixed_duration"}, False),  # required for fixed_duration
        ({"type": "fixed_duration", "duration_min": 60.5}, False),
        ({"type": "until_resumed", "duration_min": None}, True),
        ({"type": "always_revert", "duration_min": 120}, False),  # removed by OQ-026
        ({"type": None}, False),
        ("until_next_block", False),
    ],
)
def test_default_override_policy(policy: Any, ok: bool):
    s = _set(default_settings(), "general.default_override_policy", policy)
    violations = validate_settings(s)
    assert (violations == []) is ok
    if not ok:
        assert violations[0]["key"] == "general.default_override_policy"
        assert violations[0]["rule"] == "override_policy"


# --- default schedule -------------------------------------------------------------------------------------


def test_default_schedule_week_is_validated_with_copy_shorthand():
    s = _set(
        default_settings(),
        "general.default_schedule",
        {
            "mon": [{"start": "00:00", "target": 17.0}],
            "tue": "copy:mon",
            "wed": "copy:mon",
            "thu": "copy:mon",
            "fri": "copy:mon",
            "sat": "copy:mon",
            "sun": "copy:mon",
        },
    )
    assert validate_settings(s) == []


def test_default_schedule_violations_carry_the_sch_rule_and_position():
    week = {
        d: [{"start": "00:00", "target": 17.0}]
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }
    week["wed"] = [
        {"start": "00:00", "target": 17.0},
        {"start": "06:10", "target": 20.0},
    ]
    s = _set(default_settings(), "general.default_schedule", week)
    assert validate_settings(s) == [
        {"key": "general.default_schedule", "rule": "schedule", "detail": "SCH-4:wed/1"}
    ]


def test_default_schedule_targets_use_the_effective_temperature_range():
    week = {
        d: [{"start": "00:00", "target": 24.0}]
        for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }
    s = _set(default_settings(), "general.default_schedule", week)
    s = _set(s, "general.temp_max", 22.0)
    s = _set(s, "general.boost_temp", 22.0)
    details = {v.get("detail", "").split(":")[0] for v in validate_settings(s)}
    assert details == {"SCH-5"}


# --- partial updates (heatwise/settings/set) --------------------------------------------------------------------


def test_apply_update_merges_partially_and_leaves_the_input_untouched():
    current = default_settings()
    merged, violations = apply_settings_update(
        current,
        {"lease": {"timer_min": 180, "interval_min": 120}, "writes": {"retries": 0}},
    )
    assert violations == []
    assert (
        merged["lease"]["timer_min"] == 180 and merged["lease"]["interval_min"] == 120
    )
    assert merged["lease"]["mode"] == "renew_same"  # untouched keys keep their value
    assert merged["writes"]["retries"] == 0
    assert current == default_settings()  # input unchanged


def test_apply_update_is_validated_as_a_whole_so_cross_field_uses_merged_values():
    _, violations = apply_settings_update(
        default_settings(), {"lease": {"timer_min": 60}}
    )
    assert ("lease.interval_min", "lease_interval_vs_timer") in _rules(
        violations
    )  # 90 > 60 - 20


def test_apply_update_rejects_unknown_and_malformed_input():
    _, violations = apply_settings_update(
        default_settings(),
        {
            "lease": {"nope": 1},
            "bogus": {"x": 1},
            "writes": 3,
            "general": {"temp_min": 3.0},
        },
    )
    rules = _rules(violations)
    assert ("lease.nope", "unknown_key") in rules
    assert ("bogus.x", "unknown_key") in rules
    assert ("writes", "type") in rules
    assert ("general.temp_min", "range") in rules
    _, violations = apply_settings_update(default_settings(), "nope")
    assert violations == [{"key": "", "rule": "type"}]


def test_apply_update_keeps_unknown_keys_already_in_current():
    current = default_settings()
    current["presence"] = {"auto_mode": True}  # stored by a newer minor
    merged, violations = apply_settings_update(current, {"writes": {"retries": 1}})
    assert violations == []
    assert merged["presence"] == {"auto_mode": True}
