"""Setup, unload, remove and migrate of the config entry (04 Lifecycle, Migrations,
Removal).

Requirements: NFR-002 (config entry only), NFR-003 (single Store), NFR-005 (removal
deletes the Store), NFR-009 (setup never waits for zones), FR-820 (``async_migrate_entry``
exists from 1.0.0), FR-821 (invalid data: ``store_migration_failed``, never overwritten),
FR-822 (newer Store: ``store_version_unsupported``, never overwritten).
"""

from __future__ import annotations

import os

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir

from custom_components import heatwise
from custom_components.heatwise import (
    ENTRY_MIGRATIONS,
    async_migrate_entry,
)
from custom_components.heatwise.const import (
    DOMAIN,
    ENTRY_MINOR_VERSION,
    ENTRY_VERSION,
    ISSUE_STORE_MIGRATION_FAILED,
    ISSUE_STORE_VERSION_UNSUPPORTED,
    PLATFORMS,
    STORE_KEY,
)
from custom_components.heatwise.runtime import HeatwiseRuntime
from custom_components.heatwise.store import HeatwiseStore
from tests.harness import (
    MANIFEST_VERSION,
    add_room,
    make_entry,
    seed_data,
    store_envelope,
)


def test_platforms_are_mvp_entity_platforms():
    """MVP entity platforms (04 Entities; FR-119..FR-123)."""
    assert [str(p) for p in PLATFORMS] == [
        "climate",
        "sensor",
        "binary_sensor",
        "select",
        "switch",
    ]


async def test_setup_and_unload(hass: HomeAssistant, hass_storage, heatwise_entry):
    entry = heatwise_entry

    assert entry.state is ConfigEntryState.LOADED
    runtime = entry.runtime_data
    assert isinstance(runtime, HeatwiseRuntime)
    assert runtime.seeded and not runtime.data_reset
    assert runtime.data["global"]["mode"] == "home"
    assert runtime.data["rooms"] == {}
    assert runtime.integration_version == MANIFEST_VERSION
    # first run saved immediately (04: first-time setup)
    assert hass_storage[STORE_KEY]["version"] == 1
    assert (
        hass_storage[STORE_KEY]["data"]["meta"]["instance_id"]
        == (runtime.data["meta"]["instance_id"])
    )

    assert await hass.config_entries.async_unload(entry.entry_id)
    assert entry.state is ConfigEntryState.NOT_LOADED


async def test_unload_flushes_pending_changes_and_writes_nothing_to_zones(
    hass: HomeAssistant, hass_storage, heatwise_entry
):
    entry = heatwise_entry
    runtime = entry.runtime_data
    runtime.data["meta"]["config_revision"] = 7
    runtime.async_schedule_save()  # delayed, not yet written
    assert hass_storage[STORE_KEY]["data"]["meta"]["config_revision"] == 0

    calls = []
    hass.services.async_register("climate", "set_temperature", calls.append)
    hass.services.async_register("climate", "set_hvac_mode", calls.append)
    assert await hass.config_entries.async_unload(entry.entry_id)

    assert hass_storage[STORE_KEY]["data"]["meta"]["config_revision"] == 7
    assert calls == []


async def test_setup_loads_existing_store_without_reseeding(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    data = seed_data()
    room = add_room(data, "Living room", ["climate.living_trv"])
    entry = await setup_heatwise(data=data)

    runtime = entry.runtime_data
    assert not runtime.seeded
    assert runtime.data["meta"]["instance_id"] == data["meta"]["instance_id"]
    assert room["id"] in runtime.data["rooms"]


async def test_setup_does_not_wait_for_zones(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    """A room whose climate entity does not exist must not delay or fail setup."""
    data = seed_data()
    add_room(data, "Ghost room", ["climate.does_not_exist"])
    entry = await setup_heatwise(data=data)
    assert entry.state is ConfigEntryState.LOADED


async def test_runtime_save_helpers(hass: HomeAssistant, hass_storage, heatwise_entry):
    runtime = heatwise_entry.runtime_data
    runtime.data["meta"]["config_revision"] = 3
    await runtime.async_save_now()
    assert hass_storage[STORE_KEY]["data"]["meta"]["config_revision"] == 3


async def test_unsupported_store_version_fails_setup_and_keeps_file(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    """FR-822: newer major -> Repairs issue, setup error, file not overwritten."""
    envelope = store_envelope(seed_data(), version=2, minor_version=0)
    hass_storage[STORE_KEY] = envelope
    entry = await setup_heatwise()

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert hass_storage[STORE_KEY] == envelope
    issue = ir.async_get(hass).async_get_issue(DOMAIN, ISSUE_STORE_VERSION_UNSUPPORTED)
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.CRITICAL
    assert not issue.is_fixable
    assert issue.translation_placeholders == {
        "found_version": "2",
        "supported_version": "1",
    }


async def test_invalid_store_data_fails_setup_with_migration_issue(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    data = seed_data()
    data["global"]["mode"] = "sideways"
    envelope = store_envelope(data)
    hass_storage[STORE_KEY] = envelope
    entry = await setup_heatwise()

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert hass_storage[STORE_KEY] == envelope  # never overwritten
    issue = ir.async_get(hass).async_get_issue(DOMAIN, ISSUE_STORE_MIGRATION_FAILED)
    assert issue is not None and issue.severity is ir.IssueSeverity.CRITICAL


async def test_successful_setup_clears_store_issues(
    hass: HomeAssistant, hass_storage, setup_heatwise
):
    ir.async_create_issue(
        hass,
        DOMAIN,
        ISSUE_STORE_MIGRATION_FAILED,
        is_fixable=False,
        severity=ir.IssueSeverity.CRITICAL,
        translation_key=ISSUE_STORE_MIGRATION_FAILED,
        translation_placeholders={"error": "x", "pre_migration_path": "-"},
    )
    await setup_heatwise()
    assert (
        ir.async_get(hass).async_get_issue(DOMAIN, ISSUE_STORE_MIGRATION_FAILED) is None
    )


async def test_remove_entry_deletes_store_and_pre_migration_copy(
    hass: HomeAssistant, hass_storage, hass_config_dir, heatwise_entry
):
    """04 Removal: async_remove_entry calls Store.async_remove() + deletes the copy."""
    entry = heatwise_entry
    pre_path = HeatwiseStore(hass).pre_migration_path
    os.makedirs(os.path.dirname(pre_path), exist_ok=True)
    with open(pre_path, "w", encoding="utf-8") as handle:
        handle.write("{}")
    assert STORE_KEY in hass_storage

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert STORE_KEY not in hass_storage
    assert not os.path.exists(pre_path)


async def test_remove_entry_never_raises(hass: HomeAssistant, monkeypatch):
    async def boom(self):
        raise OSError("disk gone")

    monkeypatch.setattr(HeatwiseStore, "async_remove_all", boom)
    entry = make_entry()
    entry.add_to_hass(hass)
    await heatwise.async_remove_entry(hass, entry)  # logged, not raised


# --- config entry migration (04 Config entry versioning) -----------------------------------


async def test_migrate_entry_current_version_is_noop(hass: HomeAssistant):
    entry = make_entry()
    entry.add_to_hass(hass)
    assert await async_migrate_entry(hass, entry)
    assert (entry.version, entry.minor_version) == (ENTRY_VERSION, ENTRY_MINOR_VERSION)


async def test_migrate_entry_newer_major_refused(hass: HomeAssistant):
    entry = make_entry(version=ENTRY_VERSION + 1)
    entry.add_to_hass(hass)
    assert not await async_migrate_entry(hass, entry)


async def test_migrate_entry_newer_minor_accepted(hass: HomeAssistant):
    entry = make_entry(minor_version=ENTRY_MINOR_VERSION + 3)
    entry.add_to_hass(hass)
    assert await async_migrate_entry(hass, entry)


async def test_migrate_entry_unknown_path_fails(hass: HomeAssistant):
    entry = make_entry(minor_version=0)  # no step registered for 1.0
    entry.add_to_hass(hass)
    assert not await async_migrate_entry(hass, entry)


async def test_migrate_entry_runs_registered_chain(hass: HomeAssistant, monkeypatch):
    seen = []

    def step(entry):
        seen.append((entry.version, entry.minor_version))
        return {"data": {**entry.data, "migrated": True}, "minor_version": 1}

    monkeypatch.setitem(ENTRY_MIGRATIONS, (1, 0), step)
    entry = make_entry(minor_version=0, data={"keep": 1})
    entry.add_to_hass(hass)

    assert await async_migrate_entry(hass, entry)
    assert seen == [(1, 0)]
    assert dict(entry.data) == {"keep": 1, "migrated": True}
    assert (entry.version, entry.minor_version) == (1, 1)


async def test_ha_runs_migrate_before_setup(
    hass: HomeAssistant, hass_storage, setup_heatwise, monkeypatch
):
    """HA calls async_migrate_entry itself when versions differ, before setup."""
    monkeypatch.setitem(ENTRY_MIGRATIONS, (1, 0), lambda entry: {"minor_version": 1})
    entry = await setup_heatwise(entry=make_entry(minor_version=0))
    assert entry.state is ConfigEntryState.LOADED
    assert entry.minor_version == 1


def test_config_schema_is_entry_only():
    """04: CONFIG_SCHEMA is the entry-only schema (hassfest requires it)."""
    assert callable(heatwise.CONFIG_SCHEMA)
    assert heatwise.CONFIG_SCHEMA({}) == {}  # no YAML config is accepted or needed
