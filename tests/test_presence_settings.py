"""Presence settings (ADR-021, Store 1.2): defaults, validation, settings/set merge.

Requirements: FR-303 (``general.away_temp_default``), FR-330 (``presence.source``),
FR-331 (``presence.participants``), FR-332 (``presence.approach_zone``), FR-333
(``presence.approach_timeout_min``), FR-311 (``presence.auto_mode``).
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from custom_components.heatwise.store import default_settings
from custom_components.heatwise.validation import (
    apply_settings_update,
    validate_settings,
)


def _rules(violations) -> set[tuple[str, str]]:
    return {(v["key"], v["rule"]) for v in violations}


def _update(key: str, value: Any):
    group, _, name = key.partition(".")
    return apply_settings_update(default_settings(), {group: {name: value}})


def test_fr303_fr330_defaults():
    s = default_settings()
    assert s["general"]["away_temp_default"] == 16.0
    assert s["presence"] == {
        "source": "ha_person",
        "auto_mode": True,
        "participants": [],
        "approach_zone": None,
        "approach_timeout_min": 60,
    }
    assert validate_settings(s) == []


def test_defaults_are_not_shared_between_calls():
    a, b = default_settings(), default_settings()
    a["presence"]["participants"].append("person.x")
    assert b["presence"]["participants"] == []


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("general.away_temp_default", 5.0),
        ("general.away_temp_default", 21.0),
        ("general.away_temp_default", 5.5),
        ("presence.source", "ha_person"),
        ("presence.auto_mode", False),
        ("presence.participants", ["person.alice", "person.bob_2"]),
        ("presence.participants", [f"person.p{i}" for i in range(20)]),
        ("presence.approach_zone", "zone.approach"),
        ("presence.approach_zone", None),
        ("presence.approach_timeout_min", 10),
        ("presence.approach_timeout_min", 240),
    ],
)
def test_valid_presence_values_round_trip_through_settings_set(key, value):
    merged, violations = _update(key, value)
    group, _, name = key.partition(".")
    assert violations == []
    assert merged[group][name] == value


@pytest.mark.parametrize(
    ("key", "value", "rule"),
    [
        ("general.away_temp_default", 4.5, "range"),
        ("general.away_temp_default", 21.5, "range"),
        ("general.away_temp_default", 16.2, "step"),
        ("general.away_temp_default", "cold", "type"),
        ("presence.source", "webhook", "choice"),
        ("presence.source", 1, "type"),
        ("presence.auto_mode", "yes", "type"),
        ("presence.participants", "person.alice", "type"),
        ("presence.participants", ["light.kitchen"], "entity_id"),
        ("presence.participants", ["person."], "entity_id"),
        ("presence.participants", ["Person.Alice"], "entity_id"),
        ("presence.participants", [5], "entity_id"),
        ("presence.participants", ["person.a", "person.a"], "duplicate"),
        ("presence.participants", [f"person.p{i}" for i in range(21)], "range"),
        ("presence.approach_zone", "person.alice", "entity_id"),
        ("presence.approach_zone", "zone.", "entity_id"),
        ("presence.approach_zone", "zone.home", "excluded"),
        ("presence.approach_zone", 3, "type"),
        ("presence.approach_timeout_min", 9, "range"),
        ("presence.approach_timeout_min", 241, "range"),
        ("presence.approach_timeout_min", 60.5, "type"),
    ],
)
def test_invalid_presence_values_are_rejected(key, value, rule):
    _, violations = _update(key, value)
    assert (key, rule) in _rules(violations)


def test_participants_existence_is_not_checked():
    merged, violations = _update("presence.participants", ["person.not_loaded_yet"])
    assert violations == []
    assert merged["presence"]["participants"] == ["person.not_loaded_yet"]


def test_partial_update_keeps_other_presence_values():
    current = default_settings()
    current["presence"]["participants"] = ["person.alice"]
    merged, violations = apply_settings_update(
        current, {"presence": {"auto_mode": False}}
    )
    assert violations == []
    assert merged["presence"]["participants"] == ["person.alice"]
    assert merged["presence"]["auto_mode"] is False
    assert current["presence"]["auto_mode"] is True  # input untouched


def test_unknown_presence_key_is_rejected_by_settings_set():
    _, violations = _update("presence.rings", {})
    assert ("presence.rings", "unknown_key") in _rules(violations)


def test_stored_settings_missing_presence_are_incomplete():
    s = copy.deepcopy(default_settings())
    del s["presence"]
    assert ("presence.source", "missing") in _rules(validate_settings(s))
