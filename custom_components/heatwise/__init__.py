"""The Heatwise integration: lifecycle of the single config entry.

Spec: ``docs/04-ha-integration.md`` § Lifecycle, § Migrations, § Removal and
uninstall, § Repairs (Store issues only).

* ``async_setup`` runs once per process and registers the WebSocket commands
  (``websocket_api.py``) and the HTTP surface (``http.py``: version view, static paths,
  SPA shell). Registered once, never removed (04 Lifecycle).
* ``async_setup_entry`` loads, migrates and validates the Store, builds
  :class:`~custom_components.heatwise.runtime.HeatwiseRuntime` in
  ``entry.runtime_data``, starts the coordinator
  (:mod:`custom_components.heatwise.engine.coordinator`), registers the entity-candidate
  provider (``discovery.py``), consumes ``import_area_ids`` once (first setup: one room
  per selected area, FR-010), registers the link-only panel (``panel.py``), starts the
  new-device ``SuggestionManager`` (``suggestions.py``) and forwards ``PLATFORMS``. The
  startup reconciliation runs at ``async_at_started``. It never waits for zones (04:
  HA's bootstrap has stage timeouts, NFR-009).
* ``async_unload_entry`` stops the suggestion manager and the coordinator (timers,
  listeners, write path), flushes the Store, removes the panel and unloads platforms; it
  writes nothing to zones.
* ``async_migrate_entry`` migrates the config entry (version 1.1 is the first release,
  the chain is empty and exists so later bumps never strand an entry).
* ``async_remove_entry`` deletes ``.storage/heatwise`` and ``.pre_migration``.
"""

from __future__ import annotations

from collections.abc import Callable
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import Context, Event, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import (
    config_validation as cv,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from . import discovery, websocket_api
from .const import (
    CONF_IMPORT_AREA_IDS,
    DATA_SETUP_DONE,
    DOMAIN,
    ENTRY_MINOR_VERSION,
    ENTRY_VERSION,
    ISSUE_STORE_MIGRATION_FAILED,
    ISSUE_STORE_VERSION_UNSUPPORTED,
    PLATFORMS,
    IgnoreReason,
)
from .engine.coordinator import HeatwiseCoordinator
from .engine.errors import ServiceError
from .http import async_register_http
from .models import Room
from .panel import async_register_panel, async_remove_panel
from .repairs import async_clear_zone_missing
from .runtime import HeatwiseConfigEntry, HeatwiseRuntime
from .store import (
    HeatwiseStore,
    StoreMigrationFailed,
    StoreVersionUnsupported,
    utc_now_iso,
)
from .suggestions import SuggestionManager

_LOGGER = logging.getLogger(__name__)

# 04 Packaging: entry-only schema (hassfest flags async_setup without a CONFIG_SCHEMA).
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

# One step of the config-entry migration chain: (version, minor) -> new values.
type EntryMigrationStep = Callable[[ConfigEntry], dict[str, Any]]

# (from_version, from_minor) -> function returning the keyword arguments for
# ``hass.config_entries.async_update_entry`` (data=, options=, version=, minor_version=).
# Empty: 1.1 is the first release (04 Config entry versioning).
ENTRY_MIGRATIONS: dict[tuple[int, int], EntryMigrationStep] = {}


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the integration once per process (04 Lifecycle, ``async_setup``)."""
    hass.data.setdefault(DATA_SETUP_DONE, False)
    if hass.data[DATA_SETUP_DONE]:
        return True
    hass.data[DATA_SETUP_DONE] = True

    # WebSocket commands have no unregister API: register once per process; handlers
    # answer ``not_loaded`` when no entry is loaded (04 Registration; wave 4 fills in
    # the real handlers behind this call).
    websocket_api.async_register_commands(hass)

    # Static paths /heatwise/assets and /heatwise/icons, the SPA shell view and the
    # /api/heatwise/version view; once per process, no unregister API (04 Lifecycle,
    # NFR-009, FR-817).
    if hass.http is not None:
        await async_register_http(hass)
    else:
        # ``http`` is a manifest dependency, so HA always has it here. Only the test
        # harness, which stubs the dependency as "set up", can reach this branch.
        _LOGGER.debug("hass.http is not available; HTTP views not registered")
    return True


def _raise_store_issue(
    hass: HomeAssistant,
    entry: ConfigEntry,
    issue_id: str,
    placeholders: dict[str, str],
) -> None:
    """Create a CRITICAL, non-fixable Repairs issue for a Store failure (04 Repairs)."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        config_entry_id=entry.entry_id,
        is_fixable=False,
        is_persistent=False,
        severity=ir.IssueSeverity.CRITICAL,
        translation_key=issue_id,
        translation_placeholders=placeholders,
    )


async def async_setup_entry(hass: HomeAssistant, entry: HeatwiseConfigEntry) -> bool:
    """Set up Heatwise from its (single) config entry (04 Lifecycle).

    Order: Store load + migration (with validation) -> runtime -> platforms. Does not
    wait for zones; reconciliation is started by the coordinator at
    ``async_at_started`` (a later package).
    """
    integration = await async_get_integration(hass, DOMAIN)
    store = HeatwiseStore(hass)
    try:
        result = await store.async_load_data(
            integration_version=str(integration.version)
        )
    except StoreVersionUnsupported as err:
        # The file is not overwritten (04 Store versioning rule 8).
        _raise_store_issue(
            hass,
            entry,
            ISSUE_STORE_VERSION_UNSUPPORTED,
            {
                "found_version": str(err.found_version),
                "supported_version": str(err.supported_version),
            },
        )
        raise ConfigEntryError(
            translation_domain=DOMAIN,
            translation_key=ISSUE_STORE_VERSION_UNSUPPORTED,
            translation_placeholders={
                "found_version": str(err.found_version),
                "supported_version": str(err.supported_version),
            },
        ) from err
    except StoreMigrationFailed as err:
        _LOGGER.error(
            "Heatwise Store migration/validation failed: %s (violations: %s)",
            err.reason,
            err.violations[:10],
        )
        _raise_store_issue(
            hass,
            entry,
            ISSUE_STORE_MIGRATION_FAILED,
            {
                "error": err.reason,
                "pre_migration_path": err.pre_migration_path or "-",
            },
        )
        raise ConfigEntryError(
            translation_domain=DOMAIN,
            translation_key=ISSUE_STORE_MIGRATION_FAILED,
            translation_placeholders={"error": err.reason},
        ) from err

    # Successful setup clears both Store issues (04 Repairs: "Successful setup").
    ir.async_delete_issue(hass, DOMAIN, ISSUE_STORE_MIGRATION_FAILED)
    ir.async_delete_issue(hass, DOMAIN, ISSUE_STORE_VERSION_UNSUPPORTED)

    entry.runtime_data = HeatwiseRuntime(
        store=store,
        data=result.data,
        integration_version=str(integration.version),
        seeded=result.seeded,
        data_reset=result.data_reset,
    )

    # The coordinator wires the engine (p4) and the write path (p5). It never waits for
    # zones; reconciliation starts at ``async_at_started`` (04 Lifecycle, NFR-009).
    runtime = entry.runtime_data
    coordinator = HeatwiseCoordinator(hass, entry, runtime)
    runtime.coordinator = coordinator
    runtime.engine = coordinator.engine
    await coordinator.async_start()

    try:
        # The entity-candidate provider of ``heatwise/entities/candidates`` (04 WebSocket
        # commands); discovery reads the registries and the live Store (zones in use).
        coordinator.service.candidates_provider = _candidates_provider(hass, runtime)
        # First setup: one room per selected area (04 What is stored where, FR-010).
        await _async_import_areas(hass, entry, runtime, coordinator)
        await async_register_panel(hass)  # link-only ``heatwise-panel`` (04 Panel)
        await _async_start_suggestions(hass, entry, runtime, coordinator)
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    except Exception:
        await _async_stop_runtime(hass, runtime)
        raise
    # Runs now when HA is already running (reload, first install), else at STARTED.
    entry.async_on_unload(async_at_started(hass, coordinator.async_started))
    return True


def _candidates_provider(
    hass: HomeAssistant, runtime: HeatwiseRuntime
) -> Callable[[str | None], dict[str, Any]]:
    """Return ``area_id | None -> heatwise/entities/candidates result`` (04 Candidate discovery)."""

    def provide(area_id: str | None = None) -> dict[str, Any]:
        used = discovery.zones_in_use(runtime.data)
        return discovery.async_entities_candidates(hass, used, area_id)

    return provide


async def _async_import_areas(
    hass: HomeAssistant,
    entry: ConfigEntry,
    runtime: HeatwiseRuntime,
    coordinator: HeatwiseCoordinator,
) -> None:
    """Consume ``entry.data["import_area_ids"]`` once (04 What is stored where; FR-009, FR-010).

    The key is present exactly when the config flow showed the ``import_areas`` step. When
    the Store has no rooms, one room per selected area is created through the room
    operations (pre-filled zones and sensors, the default schedule and override policy;
    the ``room_created`` reconciliation starts, so nothing is written to the zones
    first), and the eligible climate entities of the **non-selected** candidate areas are
    recorded in ``suggestions.ignored`` with reason ``not_imported`` so new-device
    detection does not re-suggest them. Thermostats without an area are not ignored: the
    first detection run offers them (FR-124). The Store is saved immediately and the key
    is cleared (``entry.data == {}``) even when a room could not be created, so the
    import never runs twice.
    """
    if CONF_IMPORT_AREA_IDS not in entry.data:
        return
    selected = {str(area_id) for area_id in entry.data[CONF_IMPORT_AREA_IDS] or ()}
    if not runtime.data["rooms"]:
        found = discovery.async_discover(hass, discovery.zones_in_use(runtime.data))
        ignored = runtime.data["suggestions"]["ignored"]
        known = {item["entity_id"] for item in ignored}
        for area in found.areas:
            if area.area_id in selected:
                await _async_create_area_room(coordinator, area)
                continue
            for climate in area.climates:
                if climate.entity_id not in known:
                    ignored.append(
                        {
                            "entity_id": climate.entity_id,
                            "reason": IgnoreReason.NOT_IMPORTED.value,
                            "ignored_at": utc_now_iso(),
                        }
                    )
        await runtime.async_save_now()
    hass.config_entries.async_update_entry(entry, data={})


async def _async_create_area_room(
    coordinator: HeatwiseCoordinator, area: discovery.AreaCandidate
) -> Room | None:
    """Create the room of one imported area; a failure skips only that area."""
    params = {
        "name": area.name,
        "zones": [
            {"entity_id": c.entity_id, "profile": c.suggested_profile}
            for c in area.climates
        ],
        "area_id": area.area_id,
        "sensors": dict(area.sensors),
    }
    try:
        return await coordinator.rooms.async_create_room(params, Context())
    except ServiceError as err:
        _LOGGER.warning(
            "Heatwise could not create a room for the area %s: %s", area.name, err.code
        )
        return None


async def _async_start_suggestions(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    runtime: HeatwiseRuntime,
    coordinator: HeatwiseCoordinator,
) -> None:
    """Create and start the ``SuggestionManager`` and the zone-missing registry listener.

    The manager's room callables use p8's room operations with a system ``Context``.
    ``manage_zone_missing_issues`` is off: the coordinator's ``evaluate_issues`` is the
    single place that raises ``zone_missing_<room_id>`` (it runs at start and after every
    room change); :func:`_zone_registry_event` re-runs it when an entity is created or
    removed (FR-118).
    """

    async def create_room(params: dict[str, Any]) -> Room:
        return await coordinator.rooms.async_create_room(params, Context())

    async def update_room(room_id: str, changes: dict[str, Any]) -> Room:
        return await coordinator.rooms.async_update_room(
            room_id, changes, context=Context()
        )

    @callback
    def entity_renamed(old_entity_id: str, new_entity_id: str) -> None:
        """Rewrite done by the manager (FR-117): re-sync the engine with the new id."""
        for room in coordinator.rooms.active_rooms():
            if any(z["entity_id"] == new_entity_id for z in room["zones"]) or (
                new_entity_id in _room_sensor_ids(room)
            ):
                coordinator.update_room(room["id"])

    manager = SuggestionManager(
        hass,
        runtime,
        entry_id=entry.entry_id,
        create_room=create_room,
        update_room=update_room,
        on_change=coordinator.hub.suggestions_changed,
        on_entity_renamed=entity_renamed,
        manage_zone_missing_issues=False,
    )
    runtime.suggestions = manager

    @callback
    def room_event(event: str, room: Room, _extra: dict[str, Any]) -> None:
        if event in ("created", "updated", "restored"):
            manager.rooms_changed(room)

    entry.async_on_unload(coordinator.rooms.add_listener(room_event))
    await manager.async_start()

    @callback
    def zone_registry_changed(_event: Event[Any]) -> None:
        coordinator.evaluate_issues()

    def room_event(event: str, room: Room, _extra: dict[str, Any]) -> None:
        """An archived room no longer has a ``zone_missing`` issue (the loop skips it)."""
        if event in ("deleted", "purged"):
            async_clear_zone_missing(hass, room["id"])

    entry.async_on_unload(coordinator.rooms.add_listener(room_event))
    entry.async_on_unload(
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            zone_registry_changed,
            event_filter=_zone_registry_event,
        )
    )


def _room_sensor_ids(room: Room) -> set[str]:
    """Return the entity ids of the room's temperature, humidity and window sensors."""
    sensors = room["sensors"]
    ids = {s for s in (sensors["temperature"], sensors["humidity"]) if s}
    return ids | set(sensors["window_contacts"])


@callback
def _zone_registry_event(data: er.EventEntityRegistryUpdatedData) -> bool:
    """Pre-filter: only entity creation and removal can change ``zone_missing`` (FR-118)."""
    return data["action"] in ("create", "remove")


async def _async_stop_runtime(hass: HomeAssistant, runtime: HeatwiseRuntime) -> None:
    """Stop the manager and the coordinator and remove the panel (setup failure, unload)."""
    if runtime.suggestions is not None:
        await runtime.suggestions.async_stop()
    if runtime.coordinator is not None:
        await runtime.coordinator.async_stop()
    async_remove_panel(hass)


async def async_unload_entry(hass: HomeAssistant, entry: HeatwiseConfigEntry) -> bool:
    """Unload the entry (04 Lifecycle). Writes nothing to zones.

    Order (04): cancel timers and listeners (suggestion manager, coordinator), flush the
    Store, remove the panel, unload the platforms. HTTP views, static paths and
    WebSocket commands stay registered (no remove API).
    """
    runtime = entry.runtime_data
    if runtime.suggestions is not None:
        await runtime.suggestions.async_stop()
    if runtime.coordinator is not None:
        await runtime.coordinator.async_stop()
    await runtime.async_save_now()
    async_remove_panel(hass)
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Migrate the config entry to ``ENTRY_VERSION.ENTRY_MINOR_VERSION`` (04 Migrations).

    Forward-only and stepwise. A newer major version than the code is refused
    (downgrade protection, HA also checks it). ``entry.data`` only holds the transient
    ``import_area_ids``, so no step exists yet.
    """
    version, minor = entry.version, entry.minor_version
    if version > ENTRY_VERSION:
        _LOGGER.error(
            "Config entry %s has version %s.%s, newer than supported %s.%s",
            entry.entry_id,
            version,
            minor,
            ENTRY_VERSION,
            ENTRY_MINOR_VERSION,
        )
        return False

    while (version, minor) != (ENTRY_VERSION, ENTRY_MINOR_VERSION):
        if version == ENTRY_VERSION and minor > ENTRY_MINOR_VERSION:
            # Newer minor of the same major: supported as-is (11 Downgrades).
            return True
        step = ENTRY_MIGRATIONS.get((version, minor))
        if step is None:
            _LOGGER.error(
                "No migration path for config entry %s from %s.%s",
                entry.entry_id,
                version,
                minor,
            )
            return False
        changes = step(entry)
        hass.config_entries.async_update_entry(entry, **changes)
        version, minor = entry.version, entry.minor_version
    return True


async def async_remove_entry(hass: HomeAssistant, entry: HeatwiseConfigEntry) -> None:
    """Delete the Store and the pre-migration copy (04 Removal and uninstall).

    Exceptions are logged and never block removal. Zones are not written.
    """
    try:
        await HeatwiseStore(hass).async_remove_all()
    except Exception:
        _LOGGER.exception("Could not remove the Heatwise Store files")
