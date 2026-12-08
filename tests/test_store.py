"""Store tests: seeding, saves, migration framework, failures, corruption, removal.

Requirements: NFR-003 (one Store file ``.storage/heatwise``), NFR-004 (``private``,
``atomic_writes``, 2 s delayed save, immediate saves), NFR-005 (removal), FR-805 (corrupt
Store: empty data, ``data_reset``, no re-seed), FR-820 (stepwise migration), FR-821
(failed/invalid migration never overwrites), FR-822 (newer major version), NFR-801 /
NFR-802 (migratable forever; pure, idempotent, unknown fields preserved, fixtures per
released version). Specs: 04 Store mechanics / Migrations, 11 Migration policy,
ADR-003/ADR-016.
"""

from __future__ import annotations

import copy
from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
import stat
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.heatwise.const import (
    SETTINGS,
    STORE_KEY,
    STORE_MINOR_VERSION,
    STORE_SAVE_DELAY_S,
    STORE_VERSION,
)
from custom_components.heatwise.store import (
    MIGRATIONS,
    HeatwiseStore,
    Migration,
    StoreMigrationFailed,
    StoreVersionUnsupported,
    build_seed_data,
    default_settings,
    from_utc_iso,
    to_utc_iso,
    utc_now_iso,
)
from custom_components.heatwise.validation import is_uuid4, validate_store_data
from tests.harness import add_room, seed_data, store_envelope

FIXTURES = Path(__file__).parent / "fixtures"


def _load(hass: HomeAssistant, **kwargs: Any) -> HeatwiseStore:
    return HeatwiseStore(hass, **kwargs)


# --- constants and construction ---------------------------------------------------------------


def test_store_constants_match_spec():
    assert STORE_KEY == "heatwise"
    assert (STORE_VERSION, STORE_MINOR_VERSION) == (1, 2)
    assert STORE_SAVE_DELAY_S == 2
    assert [(m.from_version, m.to_version) for m in MIGRATIONS] == [((1, 1), (1, 2))]


async def test_store_is_private_atomic_and_keyed(hass: HomeAssistant):
    store = _load(hass)
    assert store.key == "heatwise"
    assert store.path.endswith(os.path.join(".storage", "heatwise"))
    assert store.pre_migration_path == store.path + ".pre_migration"
    assert (store.version, store.minor_version) == (1, 2)
    assert store._io._private is True
    assert store._io._atomic_writes is True


# --- seeding -----------------------------------------------------------------------------------


async def test_first_run_seeds_defaults_and_saves_immediately(
    hass: HomeAssistant, hass_storage
):
    result = await _load(hass).async_load_data(integration_version="1.0.0")

    assert result.seeded and not result.data_reset and not result.migrated
    data = result.data
    assert set(data) == {
        "meta",
        "settings",
        "global",
        "rooms",
        "schedules",
        "overrides",
        "zone_state",
        "suggestions",
        "mirror",
    }
    assert data["rooms"] == {} and data["schedules"] == {} and data["overrides"] == {}
    assert data["zone_state"] == {}
    assert data["suggestions"] == {"pending": [], "ignored": []}
    assert data["mirror"] is None
    meta = data["meta"]
    assert is_uuid4(meta["instance_id"])
    assert meta["created_by_version"] == meta["last_written_by_version"] == "1.0.0"
    assert meta["data_reset"] is None and meta["acknowledged_notices"] == {}
    assert meta["config_revision"] == 0
    assert data["global"]["mode"] == "home"
    assert data["global"]["mode_source"] == "manual"
    assert data["global"]["changed_by_user_id"] is None
    assert validate_store_data(data) == []
    # saved immediately, in HA's envelope
    saved = hass_storage[STORE_KEY]
    assert (saved["version"], saved["minor_version"], saved["key"]) == (
        1,
        2,
        "heatwise",
    )
    assert saved["data"] == json.loads(json.dumps(data))


def test_seed_settings_match_04_table():
    settings = default_settings()
    # spot-check against 04 § settings object
    assert settings["general"]["temp_min"] == 5.0
    assert settings["general"]["temp_max"] == 25.0
    assert settings["general"]["frost_protection_temp"] == 10.0
    assert settings["general"]["off_strategy"] == "hvac_off"
    assert settings["general"]["boost_temp"] == 25.0
    assert settings["general"]["boost_duration_min"] == 30
    assert settings["general"]["archive_retention_days"] == 30
    assert settings["general"]["statistics_sensors"] is True
    assert settings["general"]["new_device_repairs_issue"] is False
    assert settings["general"]["default_override_policy"]["type"] == "until_next_block"
    assert settings["detection"]["debounce_s"] == 10
    assert settings["detection"]["reconcile_missed_transitions"] is True
    assert settings["lease"]["mode"] == "renew_same"
    assert (
        settings["lease"]["timer_min"],
        settings["lease"]["interval_min"],
        settings["lease"]["jitter_min"],
    ) == (120, 90, 5)
    assert settings["writes"]["coalesce_s"] == 2
    assert settings["writes"]["retries"] == 2
    # one entry per table row, nothing else; later-phase groups (window, preheat) are absent
    assert sum(len(g) for g in settings.values()) == len(SETTINGS)
    assert set(settings) == {"general", "presence", "detection", "lease", "writes"}


def test_seed_does_not_share_mutable_defaults():
    one, two = default_settings(), default_settings()
    one["general"]["default_override_policy"]["type"] = "until_resumed"
    one["general"]["default_schedule"]["mon"].append({"start": "23:00", "target": 5.0})
    assert two["general"]["default_override_policy"]["type"] == "until_next_block"
    assert len(two["general"]["default_schedule"]["mon"]) == 3


def test_build_seed_data_is_deterministic_with_injected_inputs():
    now = datetime(2026, 11, 22, 9, 30, tzinfo=UTC)
    data = build_seed_data(
        "9.9.9", now=now, instance_id="a3c1d5e7-0b2f-4c6d-8e9a-1b3c5d7e9f01"
    )
    assert data["meta"]["instance_id"] == "a3c1d5e7-0b2f-4c6d-8e9a-1b3c5d7e9f01"
    assert data["meta"]["created_at"] == "2026-11-22T09:30:00Z"
    assert data["global"]["changed_at"] == "2026-11-22T09:30:00Z"


def test_timestamp_helpers_round_trip():
    moment = datetime(2026, 11, 22, 9, 30, 15, 987654, tzinfo=UTC)
    text = to_utc_iso(moment)
    assert text == "2026-11-22T09:30:15Z"
    assert from_utc_iso(text) == moment.replace(microsecond=0)
    assert utc_now_iso().endswith("Z")


# --- saving --------------------------------------------------------------------------------------


async def test_delayed_save_waits_two_seconds_and_coalesces(
    hass: HomeAssistant, hass_storage
):
    store = _load(hass)
    result = await store.async_load_data(integration_version="1.0.0")
    data = result.data
    saved_before = json.loads(json.dumps(hass_storage[STORE_KEY]))

    data["meta"]["config_revision"] = 1
    store.async_delay_save_data(data)
    data["meta"]["config_revision"] = 2  # in-memory change before the timer fires

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
    await hass.async_block_till_done()
    assert hass_storage[STORE_KEY] == saved_before  # 2 s have not passed: not written

    async_fire_time_changed(
        hass, dt_util.utcnow() + timedelta(seconds=STORE_SAVE_DELAY_S + 1)
    )
    await hass.async_block_till_done()
    # data is serialized at write time, so the later change is included (one write)
    assert hass_storage[STORE_KEY]["data"]["meta"]["config_revision"] == 2


async def test_immediate_save(hass: HomeAssistant, hass_storage):
    store = _load(hass)
    data = (await store.async_load_data(integration_version="1.0.0")).data
    data["global"]["mode"] = "off"

    await store.async_save_data(data)

    assert hass_storage[STORE_KEY]["data"]["global"]["mode"] == "off"


# --- loading existing data ---------------------------------------------------------------------


async def test_load_existing_valid_data_is_not_resaved(
    hass: HomeAssistant, hass_storage
):
    data = seed_data()
    add_room(data, "Living room", ["climate.a"])
    hass_storage[STORE_KEY] = store_envelope(data)
    snapshot = json.loads(json.dumps(hass_storage[STORE_KEY]))

    result = await _load(hass).async_load_data(integration_version="1.0.0")

    assert not result.seeded and not result.migrated and not result.data_reset
    assert result.data["rooms"] == data["rooms"]
    await hass.async_block_till_done()
    assert hass_storage[STORE_KEY] == snapshot


async def test_load_stamps_last_written_by_version_with_delayed_save(
    hass: HomeAssistant, hass_storage
):
    hass_storage[STORE_KEY] = store_envelope(seed_data())  # written by 1.0.0
    store = _load(hass)

    result = await store.async_load_data(integration_version="1.2.0")

    assert result.data["meta"]["last_written_by_version"] == "1.2.0"
    assert hass_storage[STORE_KEY]["data"]["meta"]["last_written_by_version"] == "1.0.0"
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=3))
    await hass.async_block_till_done()
    assert hass_storage[STORE_KEY]["data"]["meta"]["last_written_by_version"] == "1.2.0"
    assert hass_storage[STORE_KEY]["data"]["meta"]["created_by_version"] == "1.0.0"


async def test_released_fixture_1_1_migrates_to_1_2_and_preserves_values(
    hass: HomeAssistant, hass_storage
):
    """11 Migration policy rule 8 + FR-820: the 1.1 fixture migrates stepwise to 1.2.

    ADR-021 / FR-303 / FR-330..FR-333: the presence settings are added with defaults,
    values the user already had (and unknown future keys) are never overridden.
    """
    envelope = json.loads((FIXTURES / "store_1_1.json").read_text(encoding="utf-8"))
    hass_storage[STORE_KEY] = envelope

    result = await _load(hass).async_load_data(integration_version="1.0.0")

    assert result.migrated and not result.seeded
    data = result.data
    assert validate_store_data(data) == []
    saved = hass_storage[STORE_KEY]
    assert (saved["version"], saved["minor_version"]) == (1, 2)
    settings = data["settings"]
    assert settings["general"]["away_temp_default"] == 16.0
    presence = settings["presence"]
    # defaults added, the stored auto_mode and the unknown key are kept
    assert presence["source"] == "ha_person"
    assert presence["participants"] == []
    assert presence["approach_zone"] is None
    assert presence["approach_timeout_min"] == 60
    assert presence["auto_mode"] is True
    assert presence["unknown_future_key"] == 1
    # unknown fields survive (11 rule 6)
    assert data["future_top_level_key"] == {"kept": True}
    room = data["rooms"]["3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10"]
    assert room["future_room_field"] == "kept"
    assert len(data["rooms"]) == 1 and len(data["schedules"]) == 2


def test_migration_1_1_to_1_2_never_overrides_user_values_and_is_idempotent():
    """FR-820, NFR-801, NFR-802: pure, idempotent, user values win."""
    migrate = MIGRATIONS[0].func
    raw = (FIXTURES / "store_1_1.json").read_text(encoding="utf-8")
    data = json.loads(raw)["data"]
    data["settings"]["general"]["away_temp_default"] = 12.5
    data["settings"]["presence"].update(
        {
            "auto_mode": False,
            "participants": ["person.alice"],
            "approach_timeout_min": 30,
        }
    )
    once = migrate(copy.deepcopy(data))
    assert once["settings"]["general"]["away_temp_default"] == 12.5
    assert once["settings"]["presence"]["auto_mode"] is False
    assert once["settings"]["presence"]["participants"] == ["person.alice"]
    assert once["settings"]["presence"]["approach_timeout_min"] == 30
    assert once["settings"]["presence"]["source"] == "ha_person"
    assert migrate(copy.deepcopy(once)) == once


def test_migration_1_1_to_1_2_creates_a_missing_presence_group():
    data = copy.deepcopy(dict(seed_data()))
    del data["settings"]["presence"]
    del data["settings"]["general"]["away_temp_default"]
    migrated = MIGRATIONS[0].func(data)
    assert migrated["settings"]["presence"] == default_settings()["presence"]
    assert migrated["settings"]["general"]["away_temp_default"] == 16.0


async def test_fresh_store_has_presence_defaults(hass: HomeAssistant, hass_storage):
    """FR-303, FR-330: a first run seeds the presence settings."""
    result = await _load(hass).async_load_data(integration_version="1.0.0")
    assert result.seeded
    assert result.data["settings"]["presence"]["source"] == "ha_person"
    assert result.data["settings"]["general"]["away_temp_default"] == 16.0
    assert hass_storage[STORE_KEY]["minor_version"] == 2


async def test_stored_lease_misconfiguration_is_loadable(
    hass: HomeAssistant, hass_storage
):
    """04 Repairs ``lease_config_invalid``: not a Store failure, only settings/set refuses."""
    data = seed_data()
    data["settings"]["lease"]["interval_min"] = 115  # > timer_min - 20
    hass_storage[STORE_KEY] = store_envelope(data)

    result = await _load(hass).async_load_data(integration_version="1.0.0")
    assert result.data["settings"]["lease"]["interval_min"] == 115


async def test_invalid_data_without_migration_raises_and_never_saves(
    hass: HomeAssistant, hass_storage
):
    data = seed_data()
    data["settings"]["general"]["temp_max"] = 99.0
    envelope = store_envelope(data)
    hass_storage[STORE_KEY] = envelope

    with pytest.raises(StoreMigrationFailed) as err:
        await _load(hass).async_load_data(integration_version="1.0.0")

    assert any(v["path"] == "settings.general.temp_max" for v in err.value.violations)
    assert hass_storage[STORE_KEY] == envelope


# --- migration framework -------------------------------------------------------------------------


def _v2_store(hass: HomeAssistant, step, **kwargs: Any) -> HeatwiseStore:
    return HeatwiseStore(
        hass,
        version=2,
        minor_version=1,
        migrations=[Migration((1, 1), (2, 1), step, "synthetic")],
        **kwargs,
    )


def _rename_step(data: dict[str, Any]) -> dict[str, Any]:
    """Synthetic idempotent step: records that the step ran, keeps everything else."""
    data["meta"]["migrated_by_test"] = True
    return data


async def test_major_migration_runs_step_saves_and_writes_pre_migration_copy(
    hass: HomeAssistant, hass_storage
):
    old = seed_data()
    add_room(old, "Living room", ["climate.a"])
    hass_storage[STORE_KEY] = store_envelope(old, version=1, minor_version=1)
    store = _v2_store(hass, _rename_step)

    result = await store.async_load_data(integration_version="2.0.0")

    assert result.migrated
    assert result.data["meta"]["migrated_by_test"] is True
    saved = hass_storage[STORE_KEY]
    assert (saved["version"], saved["minor_version"]) == (2, 1)
    assert saved["data"]["meta"]["migrated_by_test"] is True
    assert len(saved["data"]["rooms"]) == 1  # data preserved
    # 04 Store versioning rule 11: transient copy of the *unmigrated* data
    pre = Path(store.pre_migration_path)
    assert pre.exists()
    copy = json.loads(pre.read_text(encoding="utf-8"))
    assert (copy["version"], copy["minor_version"], copy["key"]) == (1, 1, "heatwise")
    assert "migrated_by_test" not in copy["data"]["meta"]
    assert copy["data"]["rooms"] == json.loads(json.dumps(old["rooms"]))
    if os.name == "posix":
        assert stat.S_IMODE(pre.stat().st_mode) == 0o600


async def test_pre_migration_copy_replaces_an_older_copy(
    hass: HomeAssistant, hass_storage
):
    store = _v2_store(hass, _rename_step)
    pre = Path(store.pre_migration_path)
    pre.parent.mkdir(parents=True, exist_ok=True)
    pre.write_text("stale", encoding="utf-8")
    hass_storage[STORE_KEY] = store_envelope(seed_data(), minor_version=1)

    await store.async_load_data(integration_version="2.0.0")

    assert json.loads(pre.read_text(encoding="utf-8"))["version"] == 1


async def test_migration_chain_runs_stepwise_in_order(
    hass: HomeAssistant, hass_storage
):
    order: list[str] = []

    def step_a(data):
        order.append("1.1->1.2")
        data["meta"]["a"] = True
        return data

    def step_b(data):
        order.append("1.2->2.1")
        assert data["meta"]["a"] is True  # previous step's output
        data["meta"]["b"] = True
        return data

    hass_storage[STORE_KEY] = store_envelope(seed_data(), minor_version=1)
    store = HeatwiseStore(
        hass,
        version=2,
        minor_version=1,
        migrations=[
            Migration((1, 2), (2, 1), step_b),  # deliberately registered out of order
            Migration((1, 1), (1, 2), step_a),
        ],
    )

    result = await store.async_load_data(integration_version="2.0.0")

    assert order == ["1.1->1.2", "1.2->2.1"]
    assert result.data["meta"]["a"] and result.data["meta"]["b"]


async def test_minor_migration_writes_no_pre_migration_copy(
    hass: HomeAssistant, hass_storage
):
    hass_storage[STORE_KEY] = store_envelope(seed_data(), version=1, minor_version=1)
    store = HeatwiseStore(
        hass,
        version=1,
        minor_version=2,
        migrations=[Migration((1, 1), (1, 2), _rename_step)],
    )

    result = await store.async_load_data(integration_version="1.1.0")

    assert result.migrated
    assert hass_storage[STORE_KEY]["minor_version"] == 2
    assert not Path(store.pre_migration_path).exists()  # minor bump: no copy


async def test_current_version_does_not_run_migrations(
    hass: HomeAssistant, hass_storage
):
    called = []
    hass_storage[STORE_KEY] = store_envelope(seed_data(), version=2, minor_version=1)
    store = _v2_store(hass, lambda d: called.append(1) or d)

    result = await store.async_load_data(integration_version="2.0.0")

    assert not result.migrated and called == []


async def test_migration_step_is_idempotent_on_reapplication():
    """11 rule 3: re-applying a step to migrated data must not change it."""
    data = seed_data()
    once = _rename_step(json.loads(json.dumps(data)))
    twice = _rename_step(json.loads(json.dumps(once)))
    assert once == twice


async def test_failing_step_raises_and_leaves_file_unchanged(
    hass: HomeAssistant, hass_storage
):
    def boom(data):
        raise ValueError("step exploded")

    envelope = store_envelope(seed_data(), minor_version=1)
    hass_storage[STORE_KEY] = envelope
    store = _v2_store(hass, boom)

    with pytest.raises(StoreMigrationFailed) as err:
        await store.async_load_data(integration_version="2.0.0")

    assert "step exploded" in err.value.reason
    assert err.value.from_version == (1, 1)
    assert (
        err.value.pre_migration_path == store.pre_migration_path
    )  # named for the issue
    assert hass_storage[STORE_KEY] == envelope  # never overwritten
    assert Path(store.pre_migration_path).exists()


async def test_post_migration_validation_failure_raises_and_leaves_file_unchanged(
    hass: HomeAssistant, hass_storage
):
    """04 Store versioning rule 7: invalid migrated data is never saved."""

    def break_data(data):
        data["global"]["mode"] = "sideways"
        del data["settings"]["lease"]["timer_min"]
        return data

    envelope = store_envelope(seed_data(), minor_version=1)
    hass_storage[STORE_KEY] = envelope
    store = _v2_store(hass, break_data)

    with pytest.raises(StoreMigrationFailed) as err:
        await store.async_load_data(integration_version="2.0.0")

    paths = {v["path"] for v in err.value.violations}
    assert {"global.mode", "settings.lease.timer_min"} <= paths
    assert hass_storage[STORE_KEY] == envelope
    assert hass_storage[STORE_KEY]["version"] == 1


async def test_missing_migration_path_raises(hass: HomeAssistant, hass_storage):
    envelope = store_envelope(seed_data(), minor_version=1)
    hass_storage[STORE_KEY] = envelope
    store = HeatwiseStore(hass, version=2, minor_version=1, migrations=[])

    with pytest.raises(StoreMigrationFailed) as err:
        await store.async_load_data(integration_version="2.0.0")

    assert "no migration path" in err.value.reason
    assert hass_storage[STORE_KEY] == envelope


# --- unsupported / newer versions -------------------------------------------------------------------


async def test_newer_major_version_is_unsupported_and_not_overwritten(
    hass: HomeAssistant, hass_storage
):
    envelope = store_envelope({"anything": "future"}, version=2, minor_version=3)
    hass_storage[STORE_KEY] = envelope

    with pytest.raises(StoreVersionUnsupported) as err:
        await _load(hass).async_load_data(integration_version="1.0.0")

    assert (err.value.found_version, err.value.supported_version) == (2, 1)
    assert hass_storage[STORE_KEY] == envelope
    await hass.async_block_till_done()
    assert hass_storage[STORE_KEY] == envelope  # nothing scheduled either


async def test_newer_minor_of_same_major_is_accepted_as_is(
    hass: HomeAssistant, hass_storage
):
    """11 Downgrades: a newer *minor* is readable by the previous release."""
    data = seed_data()
    data["meta"]["field_from_1_5"] = "kept"
    envelope = store_envelope(data, version=1, minor_version=5)
    hass_storage[STORE_KEY] = envelope

    result = await _load(hass).async_load_data(integration_version="1.0.0")

    assert not result.migrated
    assert result.data["meta"]["field_from_1_5"] == "kept"


# --- corrupt Store ----------------------------------------------------------------------------------


async def test_corrupt_store_starts_empty_with_data_reset_and_does_not_reseed_rooms(
    hass: HomeAssistant, hass_storage
):
    """04 Corruption handling: None + heatwise.corrupt.* -> data_reset, no silent reseed."""
    store = _load(hass)
    corrupt = Path(store.path + ".corrupt.2026-11-22T10:00:00+00:00")
    corrupt.parent.mkdir(parents=True, exist_ok=True)
    corrupt.write_text("{not json", encoding="utf-8")
    assert STORE_KEY not in hass_storage  # HA already moved the file; load returns None

    result = await store.async_load_data(integration_version="1.0.0")

    assert result.data_reset and not result.seeded
    reset = result.data["meta"]["data_reset"]
    assert reset["reason"] == "corrupt" and reset["at"].endswith("Z")
    assert result.data["rooms"] == {} and result.data["schedules"] == {}
    assert validate_store_data(result.data) == []
    # saved immediately so the reset is not lost, and the corrupt file is untouched
    assert hass_storage[STORE_KEY]["data"]["meta"]["data_reset"] == reset
    assert corrupt.read_text(encoding="utf-8") == "{not json"


async def test_missing_store_without_corrupt_file_is_a_normal_first_run(
    hass: HomeAssistant, hass_storage
):
    result = await _load(hass).async_load_data(integration_version="1.0.0")
    assert result.seeded and not result.data_reset
    assert result.data["meta"]["data_reset"] is None


# --- removal ---------------------------------------------------------------------------------------


async def test_remove_all_deletes_store_and_pre_migration_copy(
    hass: HomeAssistant, hass_storage
):
    store = _load(hass)
    await store.async_load_data(integration_version="1.0.0")
    assert STORE_KEY in hass_storage
    pre = Path(store.pre_migration_path)
    pre.parent.mkdir(parents=True, exist_ok=True)
    pre.write_text("{}", encoding="utf-8")

    await store.async_remove_all()

    assert STORE_KEY not in hass_storage
    assert not pre.exists()


async def test_remove_all_without_files_is_fine(hass: HomeAssistant, hass_storage):
    await _load(hass).async_remove_all()
    assert STORE_KEY not in hass_storage


async def test_load_room_with_null_override_policy(hass: HomeAssistant, hass_storage):
    """FR-218: a stored room whose override_policy is null (use household default)
    loads and validates without migration."""
    data = seed_data()
    room = add_room(data, "Living room", ["climate.a"])
    room["override_policy"] = None
    hass_storage[STORE_KEY] = store_envelope(data)

    result = await _load(hass).async_load_data(integration_version="1.0.0")

    assert not result.migrated and not result.data_reset
    assert validate_store_data(result.data) == []
    assert result.data["rooms"][room["id"]]["override_policy"] is None
