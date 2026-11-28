"""The ``entry.runtime_data`` object of the Heatwise config entry.

Spec: ``docs/04-ha-integration.md`` § Lifecycle (``async_setup_entry``: "build runtime
... in ``entry.runtime_data``") and § Runtime room changes, Mechanics (platforms keep
their ``async_add_entities`` callbacks in ``entry.runtime_data``).

``HeatwiseRuntime`` is created by ``async_setup_entry`` after the Store has been
loaded, migrated and validated. HA removes it on unload. Fields marked **slot** are
``None``/empty in the foundation (p1); later waves fill them and may narrow the
``Any`` types to their concrete classes (an import of the concrete class here would
create cycles, so slots are typed ``Any`` until then).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntry

from .models import StoreData
from .store import HeatwiseStore

if TYPE_CHECKING:
    from .engine.coordinator import EngineObjects, HeatwiseCoordinator


@dataclass
class HeatwiseRuntime:
    """Runtime objects of one loaded Heatwise entry.

    Fields
    ------
    ``store``
        The :class:`~custom_components.heatwise.store.HeatwiseStore` (the single
        Store). Save through ``runtime.async_schedule_save()`` /
        ``runtime.async_save_now()``.
    ``data``
        The live, mutable Store data object (``StoreData``). Mutations are made in
        memory (event loop only) and persisted with ``async_schedule_save()`` (2 s
        delayed, coalescing) or ``async_save_now()`` (the immediate-save events of 04).
    ``integration_version``
        Version string from ``manifest.json``; written to ``meta`` and reported by
        ``heatwise/info``.
    ``seeded``, ``data_reset``
        Flags from the Store load: this start created the first-run data / started
        empty after a corrupt Store. Read by the first-setup code (wave 4 area import)
        and the notices (``meta.data_reset``).
    ``coordinator`` **slot**
        The engine coordinator (p8,
        :class:`~custom_components.heatwise.engine.coordinator.HeatwiseCoordinator`):
        owns timers, the room runtimes and the subscription fan-out; exposes
        ``service``, ``rooms``, ``hub`` and ``builder``.
    ``add_entities`` **slot**
        ``{platform_name: AddConfigEntryEntitiesCallback}``; each platform's
        ``async_setup_entry`` stores its callback under its ``Platform`` value so rooms
        added at runtime can create entities without a reload (04 Runtime room
        changes).
    ``suggestions`` **slot**
        The new-device detection manager (04 New-device detection).
    ``engine`` **slot**
        Container for the wave-2 engine objects implementing the Protocols in
        ``engine/types.py`` (schedule lookup, target engine, override API, zone
        writer).
    ``extras`` **slot**
        Free-form per-package storage for objects that do not deserve a field yet.
        Keys must be namespaced by the owning package (for example
        ``"websocket_api.subscriptions"``).
    """

    store: HeatwiseStore
    data: StoreData
    integration_version: str
    seeded: bool = False
    data_reset: bool = False

    # --- slots filled by later waves -------------------------------------------------
    # ``coordinator`` and ``engine`` are filled by ``async_setup_entry`` (package p8):
    # ``runtime.coordinator.service`` is the service layer, ``.rooms`` the room
    # operations, ``.hub`` the subscription API and ``.builder`` the state payloads;
    # ``runtime.engine`` holds the engine objects (``EngineObjects``).
    coordinator: HeatwiseCoordinator | None = None
    add_entities: dict[str, Any] = field(default_factory=dict)
    suggestions: Any | None = None
    engine: EngineObjects | None = None
    extras: dict[str, Any] = field(default_factory=dict)

    def async_schedule_save(self) -> None:
        """Schedule a delayed (2 s, coalescing) save of ``data`` (04 Store mechanics)."""
        self.store.async_delay_save_data(self.data)

    async def async_save_now(self) -> None:
        """Save ``data`` immediately (room delete/restore/purge, import, setup, ...)."""
        await self.store.async_save_data(self.data)


type HeatwiseConfigEntry = ConfigEntry[HeatwiseRuntime]
