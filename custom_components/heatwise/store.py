"""The single Heatwise Store: seeding, saving, migrations and failure handling.

Spec: ``docs/04-ha-integration.md`` § Store mechanics and § Migrations (Store
versioning rules 1-11); ``docs/11-updates-and-versioning.md`` § Migration policy;
ADR-003 (single Store), ADR-016 (versioning and migrations).

Public API (import these)
-------------------------
* :class:`HeatwiseStore` - ``Store`` subclass, key ``heatwise``, ``private=True``,
  ``atomic_writes=True``, version 1.2.

  * ``await store.async_load_data(integration_version=...)`` ->
    :class:`StoreLoadResult` (seeds on first run, migrates, validates, handles a
    corrupt file). Raises :class:`StoreMigrationFailed` /
    :class:`StoreVersionUnsupported`; the file is **never** overwritten in those
    cases.
  * ``store.async_delay_save_data(data)`` - delayed save (``STORE_SAVE_DELAY_S`` =
    2 s, coalescing; flushed by HA on shutdown).
  * ``await store.async_save_data(data)`` - immediate save, for the events listed in
    04 (room delete/restore/purge, import, first-time setup, pairing events, ...).
  * ``await store.async_remove_all()`` - ``Store.async_remove()`` plus deleting
    ``.storage/heatwise.pre_migration``.

* :func:`build_seed_data` - the data object of a first run (also used by tests).
* :class:`Migration` / :data:`MIGRATIONS` - the stepwise migration registry.
* Helpers :func:`utc_now_iso`, :func:`to_utc_iso`, :func:`from_utc_iso` for the
  Store's timestamp convention (UTC ISO-8601 with ``Z``, second precision).

Migration framework (04 Store versioning)
-----------------------------------------
``_async_migrate_func`` runs the registered steps from the stored ``(major, minor)``
up to ``(STORE_VERSION, STORE_MINOR_VERSION)``: each step is a pure function of the
previous data (no zone writes, no service calls), forward-only and idempotent. The
chain ends with :func:`custom_components.heatwise.validation.validate_store_data`;
a raised step or a validation failure raises :class:`StoreMigrationFailed` *before*
HA saves anything, so the file stays as it was. A **major** bump first writes the
transient ``.storage/heatwise.pre_migration`` copy. Data that needed no migration
is validated after loading in the same way (not saved). A Store written by a newer
major version raises :class:`StoreVersionUnsupported`; a newer *minor* of the same
major is accepted as-is.

To add a migration (a later package): append a :class:`Migration` to ``MIGRATIONS``,
bump ``STORE_VERSION``/``STORE_MINOR_VERSION`` in ``const.py``, add the new fields to
``validation.py`` and keep a fixture of every released version under
``tests/fixtures/`` (11 Migration policy rule 8).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import copy
from dataclasses import dataclass, field
from datetime import UTC, datetime
import glob
import json
import logging
import os
from typing import Any
import uuid

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import UnsupportedStorageVersionError
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.file import write_utf8_file_atomic

from .const import (
    DEFAULT_OVERRIDE_POLICY,
    SETTINGS,
    STORE_CORRUPT_INFIX,
    STORE_KEY,
    STORE_MINOR_VERSION,
    STORE_PRE_MIGRATION_SUFFIX,
    STORE_SAVE_DELAY_S,
    STORE_VERSION,
    DataResetReason,
    GlobalMode,
    ModeSource,
)
from .models import StoreData
from .validation import StoreViolation, validate_store_data

_LOGGER = logging.getLogger(__name__)

STORAGE_DIR = ".storage"


# --- Timestamps -------------------------------------------------------------------------


def to_utc_iso(value: datetime) -> str:
    """Format an aware datetime as UTC ISO-8601 with ``Z`` (second precision)."""
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_now_iso() -> str:
    """Return ``now`` (Home Assistant's clock, freezable in tests) as UTC ISO ``Z``."""
    return to_utc_iso(dt_util.utcnow())


def from_utc_iso(value: str) -> datetime:
    """Parse a Store timestamp into an aware UTC datetime."""
    return datetime.fromisoformat(value).astimezone(UTC)


# --- Errors -----------------------------------------------------------------------------


class StoreError(Exception):
    """Base class of the Store failures that fail setup."""


class StoreMigrationFailed(StoreError):
    """A migration step raised, no migration path exists, or validation failed.

    The file on disk is unchanged. Maps to the Repairs issue
    ``store_migration_failed`` (04 Repairs).
    """

    def __init__(
        self,
        reason: str,
        *,
        from_version: tuple[int, int] | None = None,
        violations: list[StoreViolation] | None = None,
        pre_migration_path: str | None = None,
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.from_version = from_version
        self.violations = violations or []
        self.pre_migration_path = pre_migration_path


class StoreVersionUnsupported(StoreError):
    """The Store was written by a newer major version (downgrade).

    The file is not overwritten. Maps to the Repairs issue
    ``store_version_unsupported`` (placeholders: stored and supported versions).
    """

    def __init__(self, found_version: int, supported_version: int) -> None:
        super().__init__(
            f"Store version {found_version} is newer than the supported "
            f"version {supported_version}"
        )
        self.found_version = found_version
        self.supported_version = supported_version


# --- Migration registry -------------------------------------------------------------------

type MigrationFunc = Callable[[dict[str, Any]], dict[str, Any]]


@dataclass(frozen=True, slots=True)
class Migration:
    """One migration step ``from_version`` -> ``to_version`` (``(major, minor)``).

    ``func`` receives a deep copy of the stored ``data`` object and returns the data
    of ``to_version``. It must be pure (no I/O, no HA calls), idempotent (applying it
    to already migrated data changes nothing), preserve unknown fields, and never
    change a value the user has set (04 Store versioning rules 1, 2, 5, 6).
    """

    from_version: tuple[int, int]
    to_version: tuple[int, int]
    func: MigrationFunc
    description: str = ""


def _migrate_1_1_to_1_2(data: dict[str, Any]) -> dict[str, Any]:
    """Store 1.1 -> 1.2: add the presence settings (ADR-021; FR-303, FR-330..FR-333).

    Adds ``general.away_temp_default`` and the ``presence`` group with the defaults of
    04's settings table. Pure and idempotent; a value already present (including an
    unknown future key inside ``presence``) is never overridden (11 Migration policy).
    """
    settings = data.setdefault("settings", {})
    for spec in SETTINGS:
        if spec.group not in ("general", "presence"):
            continue
        group = settings.setdefault(spec.group, {})
        if spec.name not in group:
            group[spec.name] = copy.deepcopy(spec.default)
    return data


# Released versions append steps here (11 Migration policy). 1.1 was the first release.
MIGRATIONS: tuple[Migration, ...] = (
    Migration(
        (1, 1),
        (1, 2),
        _migrate_1_1_to_1_2,
        "add general.away_temp_default and the presence settings group",
    ),
)


def _plan_migration(
    start: tuple[int, int],
    target: tuple[int, int],
    migrations: Iterable[Migration],
) -> list[Migration] | None:
    """Return the chain of steps from ``start`` to ``target`` or None if none exists."""
    by_from = {m.from_version: m for m in migrations}
    chain: list[Migration] = []
    current = start
    while current != target:
        step = by_from.get(current)
        if step is None or step.to_version <= current or len(chain) > 1000:
            return None
        chain.append(step)
        current = step.to_version
    return chain


# --- Seed data --------------------------------------------------------------------------


def default_settings() -> dict[str, dict[str, Any]]:
    """Return the MVP ``settings`` object with every default of 04's settings table."""
    settings: dict[str, dict[str, Any]] = {}
    for spec in SETTINGS:
        settings.setdefault(spec.group, {})[spec.name] = copy.deepcopy(spec.default)
    return settings


def build_seed_data(
    integration_version: str,
    *,
    now: datetime | None = None,
    instance_id: str | None = None,
    data_reset: Mapping[str, Any] | None = None,
) -> StoreData:
    """Build the Store data of a first run (04 Top-level structure, MVP keys).

    No rooms are created here: importing rooms from areas is the job of the config
    flow / first-setup code (04 What is stored where). ``data_reset`` seeds
    ``meta.data_reset`` for the corrupt-Store path.
    """
    stamp = to_utc_iso(now or dt_util.utcnow())
    return {  # type: ignore[return-value]
        "meta": {
            "instance_id": instance_id or str(uuid.uuid4()),
            "created_at": stamp,
            "created_by_version": integration_version,
            "last_written_by_version": integration_version,
            "data_reset": dict(data_reset) if data_reset is not None else None,
            "acknowledged_notices": {},
            "config_revision": 0,
        },
        "settings": default_settings(),
        "global": {
            "mode": GlobalMode.HOME.value,
            "mode_source": ModeSource.MANUAL.value,
            "changed_at": stamp,
            "changed_by_user_id": None,
        },
        "rooms": {},
        "schedules": {},
        "overrides": {},
        "zone_state": {},
        "suggestions": {"pending": [], "ignored": []},
        "mirror": None,
    }


# Kept for importers that need a fresh policy dict.
def default_override_policy() -> dict[str, Any]:
    """Return a copy of the default room override policy."""
    return copy.deepcopy(DEFAULT_OVERRIDE_POLICY)


# --- Load result ------------------------------------------------------------------------


@dataclass(slots=True)
class StoreLoadResult:
    """Outcome of :meth:`HeatwiseStore.async_load_data`.

    ``data`` is the live, mutable Store data object (the one to keep in
    ``HeatwiseRuntime.data``). ``seeded`` = first run (already saved).
    ``data_reset`` = a corrupt file was found, empty data with
    ``meta.data_reset`` was created and saved (04 Corruption handling).
    ``migrated`` = HA ran ``_async_migrate_func`` and saved the result.
    """

    data: StoreData
    seeded: bool = False
    data_reset: bool = False
    migrated: bool = False
    warnings: list[str] = field(default_factory=list)


# --- The Store --------------------------------------------------------------------------


class HeatwiseStore(Store[dict[str, Any]]):
    """``.storage/heatwise`` with migrations, validation and failure handling."""

    def __init__(
        self,
        hass: HomeAssistant,
        *,
        version: int = STORE_VERSION,
        minor_version: int = STORE_MINOR_VERSION,
        migrations: Iterable[Migration] | None = None,
        validator: Callable[[Any], list[StoreViolation]] = validate_store_data,
    ) -> None:
        """Create the Store.

        ``version``, ``minor_version``, ``migrations`` and ``validator`` default to the
        production values and exist so tests (and only tests) can exercise the
        framework with a synthetic step.
        """
        super().__init__(
            hass,
            version,
            STORE_KEY,
            private=True,  # 04: the Store holds HMAC keys, file mode 0600
            atomic_writes=True,  # 04: temp file + rename
            minor_version=minor_version,
        )
        self._migrations: tuple[Migration, ...] = (
            tuple(migrations) if migrations is not None else MIGRATIONS
        )
        self._validator = validator
        self._did_migrate = False

    # -- paths ----------------------------------------------------------------------------

    @property
    def pre_migration_path(self) -> str:
        """Path of the transient pre-migration copy (``.storage/heatwise.pre_migration``)."""
        return f"{self.path}{STORE_PRE_MIGRATION_SUFFIX}"

    def _corrupt_files(self) -> list[str]:
        """Return ``heatwise.corrupt.*`` files next to the Store (blocking I/O)."""
        return sorted(glob.glob(f"{glob.escape(self.path)}{STORE_CORRUPT_INFIX}*"))

    def _write_pre_migration_copy(self, envelope: dict[str, Any]) -> None:
        """Write the unmigrated envelope as ``.storage/heatwise.pre_migration``.

        Blocking; replaces any older copy (04 Store versioning rule 11). Mode 0600.
        """
        os.makedirs(os.path.dirname(self.pre_migration_path), exist_ok=True)
        write_utf8_file_atomic(
            self.pre_migration_path,
            json.dumps(envelope, ensure_ascii=False, indent=2),
            True,
        )

    def _remove_pre_migration_copy(self) -> None:
        """Delete the pre-migration copy if present (blocking)."""
        try:
            os.unlink(self.pre_migration_path)
        except FileNotFoundError:
            pass

    # -- migration ------------------------------------------------------------------------

    async def _async_migrate_func(
        self,
        old_major_version: int,
        old_minor_version: int,
        old_data: dict[str, Any],
    ) -> dict[str, Any]:
        """Migrate stored data to the current version, validate, return it.

        Called by HA from ``async_load`` when the stored version differs; HA saves the
        return value immediately, which is why validation happens here and a raised
        error leaves the file untouched (04 Store versioning rule 7).
        """
        start = (old_major_version, old_minor_version)
        target = (self.version, self.minor_version)
        if old_major_version == self.version and old_minor_version > self.minor_version:
            # Written by a newer minor of the same major: readable as-is (11
            # Downgrades). HA accepts the stored data unchanged on NotImplementedError.
            raise NotImplementedError

        chain = _plan_migration(start, target, self._migrations)
        if chain is None:
            raise StoreMigrationFailed(
                f"no migration path from {start[0]}.{start[1]} to "
                f"{target[0]}.{target[1]}",
                from_version=start,
            )

        pre_path: str | None = None
        if old_major_version < self.version:
            # Major bump: keep one transient copy of the unmigrated data.
            envelope = {
                "version": old_major_version,
                "minor_version": old_minor_version,
                "key": self.key,
                "data": old_data,
            }
            try:
                await self.hass.async_add_executor_job(
                    self._write_pre_migration_copy, envelope
                )
                pre_path = self.pre_migration_path
            except OSError as err:
                raise StoreMigrationFailed(
                    f"cannot write {self.pre_migration_path}: {err}",
                    from_version=start,
                ) from err

        data = copy.deepcopy(old_data)
        for step in chain:
            try:
                data = step.func(data)
            except Exception as err:
                raise StoreMigrationFailed(
                    f"migration {step.from_version} -> {step.to_version} failed: "
                    f"{err!r}",
                    from_version=start,
                    pre_migration_path=pre_path,
                ) from err
            _LOGGER.debug(
                "Applied Store migration %s -> %s", step.from_version, step.to_version
            )

        violations = self._validator(data)
        if violations:
            raise StoreMigrationFailed(
                "migrated data failed validation",
                from_version=start,
                violations=violations,
                pre_migration_path=pre_path,
            )
        self._did_migrate = True
        return data

    # -- loading --------------------------------------------------------------------------

    async def async_load_data(self, *, integration_version: str) -> StoreLoadResult:
        """Load, migrate and validate the Store; seed on first run.

        * No data and no ``heatwise.corrupt.*`` file: first run -> seed defaults and
          save immediately (04 Immediate save: first-time setup).
        * No data but a ``heatwise.corrupt.*`` file: HA found a corrupt file. Start
          empty with ``meta.data_reset = {at, reason: "corrupt"}``, save immediately,
          never silently re-seed rooms (04 Corruption handling, 10 R-4).
        * Stored version differs: migrate (``_async_migrate_func``); HA saves the
          migrated, validated result.
        * Otherwise: validate the loaded data; invalid data raises
          :class:`StoreMigrationFailed` and is not saved.

        Raises :class:`StoreMigrationFailed` and :class:`StoreVersionUnsupported`;
        neither case modifies the file.
        """
        self._did_migrate = False
        try:
            stored = await self.async_load()
        except UnsupportedStorageVersionError as err:
            raise StoreVersionUnsupported(
                err.found_version, err.max_supported_version
            ) from err
        except StoreError:
            raise
        except Exception as err:
            # A step raising something unexpected in HA's own code path.
            raise StoreMigrationFailed(f"cannot load the Store: {err!r}") from err

        if stored is None:
            corrupt = await self.hass.async_add_executor_job(self._corrupt_files)
            if corrupt:
                reason = {"at": utc_now_iso(), "reason": DataResetReason.CORRUPT.value}
                data = build_seed_data(integration_version, data_reset=reason)
                await self.async_save(data)  # type: ignore[arg-type]
                _LOGGER.error(
                    "Heatwise Store was corrupt (%s); started empty with data_reset",
                    corrupt[-1],
                )
                return StoreLoadResult(data=data, data_reset=True)
            data = build_seed_data(integration_version)
            await self.async_save(data)  # type: ignore[arg-type]
            return StoreLoadResult(data=data, seeded=True)

        violations = self._validator(stored)
        if violations:
            raise StoreMigrationFailed(
                "stored data failed validation", violations=violations
            )
        data = stored  # type: ignore[assignment]
        meta = data["meta"]
        if meta["last_written_by_version"] != integration_version:
            meta["last_written_by_version"] = integration_version
            self.async_delay_save_data(data)
        return StoreLoadResult(data=data, migrated=self._did_migrate)

    # -- saving ---------------------------------------------------------------------------

    def async_delay_save_data(self, data: Mapping[str, Any]) -> None:
        """Schedule a save of ``data`` in ``STORE_SAVE_DELAY_S`` (coalescing).

        ``data`` is serialized at write time (``serialize_in_event_loop`` stays True),
        so later in-memory changes made before the timer fires are included.
        """
        self.async_delay_save(lambda: data, STORE_SAVE_DELAY_S)  # type: ignore[arg-type,return-value]

    async def async_save_data(self, data: Mapping[str, Any]) -> None:
        """Save ``data`` immediately (04 Immediate save list)."""
        await self.async_save(data)  # type: ignore[arg-type]

    async def async_remove_all(self) -> None:
        """Delete the Store file and the pre-migration copy (04 Removal)."""
        await self.async_remove()
        await self.hass.async_add_executor_job(self._remove_pre_migration_copy)
