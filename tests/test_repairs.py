"""Repairs helpers and translations (04 § Repairs).

Requirements: FR-116 (new-device issue), FR-118 (``zone_missing``), FR-229
(``lease_config_invalid``), FR-230 (``lease_renewal_failing``), FR-238
(``write_failing``), NFR-005 (issues are tied to the config entry).
"""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any

from homeassistant.helpers import issue_registry as ir
import pytest

from custom_components.heatwise import repairs
from custom_components.heatwise.const import DOMAIN
from tests.harness import SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running

TRANSLATIONS = json.loads(
    (
        Path(__file__).parents[1]
        / "custom_components"
        / "heatwise"
        / "translations"
        / "en.json"
    ).read_text(encoding="utf-8")
)


async def _env(
    hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, **kw: Any
) -> RunningEnv:
    return await async_setup_running(hass, hass_storage, sim, freezer, **kw)


def _issue(hass: Any, issue_id: str) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, issue_id)


async def test_helpers_create_and_delete_every_mvp_issue(
    hass, hass_storage, sim, freezer
):
    """Each helper creates its 04 issue (severity, key, entry) and deletes it again."""
    env = await _env(hass, hass_storage, sim, freezer)
    entry_id = env.entry.entry_id
    cases = [
        (
            lambda: repairs.async_raise_zones_unavailable(hass, entry_id, "r1", "Hall"),
            lambda: repairs.async_clear_zones_unavailable(hass, "r1"),
            "zones_unavailable_r1",
            ir.IssueSeverity.ERROR,
            "zones_unavailable",
        ),
        (
            lambda: repairs.async_raise_all_zones_unavailable(hass, entry_id),
            lambda: repairs.async_clear_all_zones_unavailable(hass),
            "all_zones_unavailable",
            ir.IssueSeverity.CRITICAL,
            "all_zones_unavailable",
        ),
        (
            lambda: repairs.async_raise_lease_renewal_failing(
                hass, entry_id, "climate.a"
            ),
            lambda: repairs.async_clear_lease_renewal_failing(hass, "climate.a"),
            "lease_renewal_failing_climate.a",
            ir.IssueSeverity.ERROR,
            "lease_renewal_failing",
        ),
        (
            lambda: repairs.async_raise_write_failing(hass, entry_id, "climate.a"),
            lambda: repairs.async_clear_write_failing(hass, "climate.a"),
            "write_failing_climate.a",
            ir.IssueSeverity.WARNING,
            "write_failing",
        ),
        (
            lambda: repairs.async_raise_lease_config_invalid(hass, entry_id, 110, 120),
            lambda: repairs.async_clear_lease_config_invalid(hass),
            "lease_config_invalid",
            ir.IssueSeverity.ERROR,
            "lease_config_invalid",
        ),
        (
            lambda: repairs.async_raise_tado_settings_check(hass, entry_id),
            lambda: repairs.async_clear_tado_settings_check(hass),
            "tado_settings_check",
            ir.IssueSeverity.WARNING,
            "tado_settings_check",
        ),
        (
            lambda: repairs.async_raise_zone_missing(
                hass, entry_id, "r1", "Hall", ["climate.b", "climate.a"]
            ),
            lambda: repairs.async_clear_zone_missing(hass, "r1"),
            "zone_missing_r1",
            ir.IssueSeverity.ERROR,
            "zone_missing",
        ),
        (
            lambda: repairs.async_raise_new_climate(
                hass, entry_id, "sug1", "climate.new", "New TRV"
            ),
            lambda: repairs.async_clear_new_climate(hass, "sug1"),
            "new_climate_sug1",
            ir.IssueSeverity.WARNING,
            "new_climate",
        ),
    ]
    for raise_issue, clear_issue, issue_id, severity, key in cases:
        raise_issue()
        issue = _issue(hass, issue_id)
        assert issue is not None, issue_id
        assert issue.severity == severity and issue.translation_key == key
        assert issue.is_persistent is False and issue.domain == DOMAIN
        # the three issues 04 marks fixable have fix flows since p14
        assert issue.is_fixable is (
            key in {"tado_settings_check", "zone_missing", "new_climate"}
        )
        clear_issue()
        assert _issue(hass, issue_id) is None
        clear_issue()  # deleting a missing issue is safe


async def test_every_issue_has_title_and_description_with_matching_placeholders(
    hass, hass_storage, sim, freezer
):
    """07 translations: every raised issue key has en.json strings using only the
    placeholders the helper passes."""
    env = await _env(hass, hass_storage, sim, freezer)
    entry_id = env.entry.entry_id
    repairs.async_raise_zones_unavailable(hass, entry_id, "r1", "Hall")
    repairs.async_raise_all_zones_unavailable(hass, entry_id)
    repairs.async_raise_lease_renewal_failing(hass, entry_id, "climate.a")
    repairs.async_raise_write_failing(hass, entry_id, "climate.a")
    repairs.async_raise_lease_config_invalid(hass, entry_id, 110, 120)
    repairs.async_raise_tado_settings_check(hass, entry_id)
    repairs.async_raise_zone_missing(hass, entry_id, "r1", "Hall", ["climate.a"])
    repairs.async_raise_new_climate(hass, entry_id, "s", "climate.n", "N")
    issues = TRANSLATIONS["issues"]
    registry = ir.async_get(hass)
    raised = [i for (domain, _), i in registry.issues.items() if domain == DOMAIN]
    assert len(raised) == 8
    for issue in raised:
        text = issues[issue.translation_key]
        # An issue with fix-flow strings is described by the first step of its flow
        # (HA shows that step, and hassfest rejects a top-level description next to
        # fix_flow); the rest keep a top-level description.
        if "fix_flow" in text:
            first_step = next(iter(text["fix_flow"]["step"].values()))
            description = first_step["description"]
        else:
            description = text["description"]
        assert text["title"] and description, issue.translation_key
        placeholders = set(issue.translation_placeholders or {})
        used = set(re.findall(r"{(\w+)}", text["title"] + description))
        assert used <= placeholders, (issue.translation_key, used - placeholders)
    # p1's Store issues stay translated as well
    assert {"store_migration_failed", "store_version_unsupported"} <= set(issues)


async def test_p5_issues_use_the_same_ids_and_keys_as_the_helpers(
    hass, hass_storage, sim, freezer
):
    """The write path raises its issues itself; they must match the helpers' ids/keys
    so both creators replace each other's issue (and the strings exist)."""
    env = await _env(hass, hass_storage, sim, freezer, profile="tado_homekit")
    zone = env.zone()
    zone.fail_next_calls(30)
    for _ in range(4):  # three failed writes in a row raise write_failing_<entity_id>
        env.service.set_override(env.room_id(), 21.0 + _ * 0.5)
        for _step in range(8):
            await env.advance(seconds=10)
    issue = _issue(hass, f"write_failing_{zone.entity_id}")
    assert issue is not None and issue.translation_key == "write_failing"
    assert issue.translation_placeholders == {"entity_id": zone.entity_id}
    assert "write_failing" in TRANSLATIONS["issues"]
    assert issue.config_entry_id == env.entry.entry_id


async def test_tado_settings_check_follows_tado_zones_and_acknowledgement(
    hass, hass_storage, sim, freezer
):
    """04: raised while a ``tado_homekit`` zone exists and the notice is not acknowledged;
    adding a new such zone asks again; a generic-only setup raises nothing."""
    env = await _env(hass, hass_storage, sim, freezer)
    assert _issue(hass, "tado_settings_check") is None  # generic zones only
    zone = await sim.async_add_zone("Tado TRV")
    created = await env.service.create_room(
        {
            "name": "Tado room",
            "zones": [{"entity_id": zone.entity_id, "profile": "tado_homekit"}],
        }
    )
    assert _issue(hass, "tado_settings_check") is not None
    env.service.ack_notice("tado_settings")
    assert _issue(hass, "tado_settings_check") is None
    await env.restart()  # acknowledged: stays quiet after a restart
    assert _issue(hass, "tado_settings_check") is None
    more = await sim.async_add_zone("Tado TRV 2")
    await env.service.update_room(
        created["room"]["id"],
        {
            "zones": [
                {"entity_id": zone.entity_id},
                {"entity_id": more.entity_id, "profile": "tado_homekit"},
            ]
        },
    )
    assert _issue(hass, "tado_settings_check") is not None  # a new Tado zone: ask again


async def test_zone_missing_is_raised_and_cleared_with_the_entities(
    hass, hass_storage, sim, freezer
):
    """FR-118: a referenced entity that is gone raises ``zone_missing_<room_id>``;
    it clears when nothing is missing any more."""
    env = await _env(hass, hass_storage, sim, freezer)
    rid = env.room_id()
    assert _issue(hass, f"zone_missing_{rid}") is None
    await env.service.update_room(rid, {"sensors": {"temperature": "sensor.gone"}})
    issue = _issue(hass, f"zone_missing_{rid}")
    assert issue is not None
    assert issue.translation_placeholders == {
        "room": "Living room",
        "entities": "sensor.gone",
    }
    hass.states.async_set("sensor.gone", "20")  # the entity exists again
    env.coordinator.evaluate_issues()
    assert _issue(hass, f"zone_missing_{rid}") is None


async def test_issues_are_removed_with_the_config_entry(
    hass, hass_storage, sim, freezer
):
    """NFR-005: every issue is created with the config entry id, so removal clears it."""
    env = await _env(hass, hass_storage, sim, freezer)
    repairs.async_raise_write_failing(hass, env.entry.entry_id, "climate.a")
    issue = _issue(hass, "write_failing_climate.a")
    assert issue is not None and issue.config_entry_id == env.entry.entry_id


@pytest.mark.parametrize("name", ["tado_settings_check", "zone_missing", "new_climate"])
def test_fix_flows_are_offered(name: str) -> None:
    """The fixable issues are created fixable now that p14 provides the fix flows."""
    assert repairs.FIX_FLOWS_AVAILABLE is True
    assert name in TRANSLATIONS["issues"]
