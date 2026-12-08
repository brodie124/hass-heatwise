"""Packaging files and constants (04 Packaging, § manifest.json, § hacs.json,
Repository layout; 11 version numbering).

Requirements: FR-001/FR-002 (HACS packaging, ``manifest.json``/``hacs.json``), FR-005
(single config entry), NFR-001 (``requirements: []``), NFR-006 (install footprint),
NFR-007 (HA 2026.11.0 in ``hacs.json``), NFR-008 (no update listener / options flow),
FR-820 (entry/Store versions), FR-817 (API version constants).
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import struct

import pytest

from custom_components.heatwise import const

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION = ROOT / "custom_components" / "heatwise"


def _json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_manifest_matches_04():
    manifest = _json(INTEGRATION / "manifest.json")
    assert manifest["domain"] == const.DOMAIN == "heatwise"
    assert manifest["name"] == "Heatwise"
    # The 0.0.0-dev placeholder, or X.Y.Z[-pre][+build] once scripts/version.mjs stamped it.
    assert re.fullmatch(
        r"\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?", manifest["version"]
    )
    assert manifest["config_flow"] is True
    assert manifest["single_config_entry"] is True
    assert manifest["integration_type"] == "service"
    assert manifest["iot_class"] == "calculated"
    assert manifest["requirements"] == []  # ADR-002: no third-party requirements
    assert manifest["dependencies"] == [
        "frontend",
        "http",
        "panel_custom",
        "webhook",
        "websocket_api",
    ]
    assert manifest["after_dependencies"] == ["cloud", "history", "person", "recorder"]


def test_manifest_keys_are_sorted_domain_name_then_alphabetical():
    keys = list(_json(INTEGRATION / "manifest.json"))
    assert keys[:2] == ["domain", "name"]
    assert keys[2:] == sorted(keys[2:])


def test_hacs_json_matches_04():
    assert _json(ROOT / "hacs.json") == {
        "name": "Heatwise",
        "homeassistant": "2026.11.0",
        "zip_release": True,
        "filename": "heatwise.zip",
    }


def test_no_options_flow_and_no_update_listener_in_source():
    source = "\n".join(p.read_text(encoding="utf-8") for p in INTEGRATION.glob("*.py"))
    assert "async_add_update_listener" not in source
    assert "OptionsFlow" not in source


def test_translations_cover_the_files_needs():
    strings = _json(INTEGRATION / "translations" / "en.json")
    assert "title" in strings["config"]["step"]["user"]
    assert "single_instance_allowed" in strings["config"]["abort"]
    for issue in (
        const.ISSUE_STORE_MIGRATION_FAILED,
        const.ISSUE_STORE_VERSION_UNSUPPORTED,
    ):
        assert strings["issues"][issue]["title"]
        assert strings["issues"][issue]["description"]
        assert strings["exceptions"][issue]["message"]
    assert (
        "{pre_migration_path}"
        in strings["issues"]["store_migration_failed"]["description"]
    )
    assert (
        "{found_version}"
        in strings["issues"]["store_version_unsupported"]["description"]
    )


def test_issue_translations_follow_the_hassfest_fixable_rule():
    """hassfest (04 § Repairs, 11 § CI validation): an issue has either a top-level
    ``description`` (not fixable) or a ``fix_flow`` (fixable), never both, and a
    fixable issue describes itself in the first step of its flow."""
    issues = _json(INTEGRATION / "translations" / "en.json")["issues"]
    for key, text in issues.items():
        assert text["title"], key
        if "fix_flow" in text:
            assert "description" not in text, key
            first_step = next(iter(text["fix_flow"]["step"].values()))
            assert first_step["description"], key
        else:
            assert text["description"], key


@pytest.mark.parametrize(
    ("name", "size"),
    [
        ("icon.png", (256, 256)),
        ("icon@2x.png", (512, 512)),
        ("dark_icon.png", (256, 256)),
        ("dark_icon@2x.png", (512, 512)),
        ("logo.png", (512, 128)),
        ("logo@2x.png", (1024, 256)),
        ("dark_logo.png", (512, 128)),
        ("dark_logo@2x.png", (1024, 256)),
    ],
)
def test_brand_images_exist_with_expected_size(name: str, size: tuple[int, int]):
    data = (INTEGRATION / "brand" / name).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack(">II", data[16:24])
    assert (width, height) == size


def test_install_footprint_budget():
    """04 Size limits: the integration folder should stay under 5 MiB and 500 files."""
    files = [
        p
        for p in INTEGRATION.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts
    ]
    assert len(files) < 500
    assert sum(p.stat().st_size for p in files) < 5 * 1024 * 1024


def test_shell_script_is_lf_only():
    script = (ROOT / "scripts" / "dev" / "py.sh").read_bytes()
    assert b"\r" not in script
    assert script.startswith(b"#!/usr/bin/env bash")


# --- const ---------------------------------------------------------------------------------


def test_versions_and_platforms():
    assert [str(p) for p in const.PLATFORMS] == [
        "climate",
        "sensor",
        "binary_sensor",
        "select",
        "switch",
    ]
    assert (const.STORE_VERSION, const.STORE_MINOR_VERSION) == (1, 2)
    assert const.API_VERSION == 1
    assert 1 <= const.MIN_CLIENT_API_VERSION <= const.API_VERSION


def test_dispatcher_signals_match_04():
    assert const.SIGNAL_ROOM_ADDED == "heatwise_room_added"
    assert const.SIGNAL_ROOM_REMOVED == "heatwise_room_removed"
    assert const.SIGNAL_DEVICE_ADDED == "heatwise_device_added"
    assert const.SIGNAL_DEVICE_REMOVED == "heatwise_device_removed"
    assert const.SIGNAL_GLOBAL_UPDATED == "heatwise_global_updated"
    assert const.signal_room_updated("abc") == "heatwise_room_updated_abc"


def test_domain_error_codes_match_04_table():
    assert {
        "not_loaded",
        "room_not_found",
        "schedule_not_found",
        "device_not_found",
        "suggestion_not_found",
        "invalid_schedule",
        "invalid_target",
        "invalid_setting",
        "zone_in_use",
        "entity_not_eligible",
        "name_conflict",
        "revision_conflict",
        "room_disabled",
        "phase_disabled",
        "pairing_expired",
        "pairing_not_pending",
        "invalid_owner",
        "import_invalid",
        "import_unsupported_version",
        "ui_version_mismatch",
    } == const.DOMAIN_ERROR_CODES


def test_enums_match_04_and_09():
    values = lambda e: {m.value for m in e}  # noqa: E731
    assert values(const.OverrideSource) == {
        "app",
        "entity",
        "boost",
        "external",
        "reconciled",
    }
    assert values(const.OverrideSubSource) == {
        "device",
        "ha_user",
        "ha_automation",
        "startup",
        "reconnect",
        "room_created",
        "import",
        "burst",
    }
    assert values(const.OverridePolicyType) == {
        "until_next_block",
        "fixed_duration",
        "until_resumed",
    }
    assert "always_revert" not in values(const.OverridePolicyType)  # OQ-026
    assert values(const.Reason) == {
        "schedule",
        "override",
        "manual_on_device",
        "boost",
        "away",
        "arriving",
        "preheat",
        "window",
        "global_off",
        "frost_floor",
        "disabled",
        "unavailable",
    }
    assert values(const.WriteReason) == {
        "transition",
        "override",
        "override_propagate",
        "resume",
        "mode_change",
        "window",
        "lease",
        "lease_nudge",
        "reconcile_write",
        "verify_retry",
        "tado_fallback_reassert",
        "deferred",
    }
    assert values(const.GlobalMode) == {"home", "off", "away"}
    assert values(const.ModeSource) == {"manual", "presence"}
    assert values(const.ZoneProfile) == {"tado_homekit", "generic"}
    assert values(const.ZoneWriteMode) == {"all", "primary"}
    assert values(const.ScheduleKind) == {"room", "fallback"}
    assert values(const.LeaseMode) == {
        "renew_same",
        "renew_nudge",
        "aligned",
        "disabled",
    }
    assert values(const.OffStrategy) == {"hvac_off", "frost_setpoint"}
    assert values(const.ZoneWriteState) == {"ok", "pending", "failed", "deferred"}
    assert values(const.NoticeCode) >= {
        "write_failed",
        "lease_failing",
        "reconciled_override",
        "tado_fallback_reasserted",
    }
    assert const.WEEKDAYS == ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


def test_constants_not_tunable():
    assert const.TEMP_STEP_C == 0.5
    assert const.SCHEDULE_GRID_MIN == 15
    assert const.MAX_BLOCKS_PER_DAY == 24
    assert (const.PLAUSIBLE_TEMP_MIN_C, const.PLAUSIBLE_TEMP_MAX_C) == (-10.0, 45.0)
    assert (const.ROOM_MIN_ZONES, const.ROOM_MAX_ZONES) == (1, 8)
    assert const.STORE_SAVE_DELAY_S == 2
    assert const.OWN_CONTEXT_MAX_IDS == 32 and const.OWN_CONTEXT_MAX_AGE_S == 600


def test_every_setting_has_a_group_and_name():
    assert {s.group for s in const.SETTINGS} == set(const.SETTING_GROUPS)
    assert all(
        s.key == f"{s.group}.{s.name}" and s.phase == "mvp" for s in const.SETTINGS
    )
