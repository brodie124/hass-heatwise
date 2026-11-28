"""Test environment for the coordinator and the service layer (package p8, additive).

Import from ``tests.harness.coordinator``:

``async_setup_running(hass, hass_storage, sim, freezer, ...)``
    Set up the real integration (config entry, Store, coordinator) around simulated
    zones with the clock frozen at **Monday 2026-11-23 10:00 Europe/Amsterdam** (09:00
    UTC). Rooms are seeded into the Store, so setup runs the real startup path and the
    coordinator's reconciliation starts at ``async_at_started``. Returns a
    :class:`RunningEnv`.

``RunningEnv``
    ``hass``, ``entry``, ``sim``, ``freezer``, ``rooms`` (name -> room id), ``zones``
    (name -> its :class:`SimZone` list); shortcuts ``coordinator``, ``runtime``,
    ``service``, ``writer``, ``overrides``, ``reconciler``; ``await env.advance(**delta)``
    (tick time, fire timers, let tasks run), ``await env.settle()`` (pass the settle
    window and wait for every room's reconciliation), ``env.admin`` / ``env.user``
    (``ServiceUser``), ``await env.unload()``.

Seeded data uses the schedule ``00:00 17.0 | 06:30 20.0 | 10:15 21.0 | 18:00 18.0`` on
every day (``DEFAULT_TEST_DAYS``): at 10:00 the target is 20.0 and the next boundary is
10:15. Settings: ``detection.settle_s = 10`` (the Store's minimum), ``writes.coalesce_s =
0``; ``writes.spacing_ms`` is set to 0 after setup (the Store validates it as >= 100).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import Context, HomeAssistant

from custom_components.heatwise.engine.coordinator import HeatwiseCoordinator
from custom_components.heatwise.engine.events import ServiceUser
from custom_components.heatwise.models import Days
from tests.harness import SimHeating, SimZone, add_room, async_setup_heatwise, seed_data
from tests.harness.write_path import async_advance

__all__ = [
    "DEFAULT_TEST_DAYS",
    "START_UTC",
    "RunningEnv",
    "async_setup_running",
    "week_of",
]

TIME_ZONE = "Europe/Amsterdam"
START_UTC = "2026-11-23T09:00:00+00:00"  # Monday 10:00 local (CET, UTC+1)


def week_of(*blocks: tuple[str, float | str]) -> Days:
    """Return a week with the same ``(start, target)`` blocks on every day."""
    return {  # type: ignore[return-value]
        day: [{"start": s, "target": t} for s, t in blocks]
        for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    }


DEFAULT_TEST_DAYS: Days = week_of(
    ("00:00", 17.0), ("06:30", 20.0), ("10:15", 21.0), ("18:00", 18.0)
)


@dataclass
class RunningEnv:
    """A set-up integration around simulated zones (see the module docstring)."""

    hass: HomeAssistant
    entry: ConfigEntry
    sim: SimHeating
    freezer: Any
    hass_storage: dict[str, Any]
    admin: ServiceUser
    user: ServiceUser
    rooms: dict[str, str] = field(default_factory=dict)
    zones: dict[str, list[SimZone]] = field(default_factory=dict)

    @property
    def coordinator(self) -> HeatwiseCoordinator:
        """Return the coordinator."""
        return self.entry.runtime_data.coordinator

    @property
    def runtime(self) -> Any:
        """Return ``entry.runtime_data``."""
        return self.entry.runtime_data

    @property
    def data(self) -> Any:
        """Return the live Store data."""
        return self.entry.runtime_data.data

    @property
    def service(self) -> Any:
        """Return the service layer."""
        return self.coordinator.service

    @property
    def writer(self) -> Any:
        """Return the zone writer."""
        return self.coordinator.writer

    @property
    def overrides(self) -> Any:
        """Return the override manager."""
        return self.coordinator.overrides

    @property
    def reconciler(self) -> Any:
        """Return the reconciler."""
        return self.coordinator.reconciler

    def room_id(self, name: str = "Living room") -> str:
        """Return a seeded room's id."""
        return self.rooms[name]

    def zone(self, name: str = "Living room", index: int = 0) -> SimZone:
        """Return a seeded room's simulated zone."""
        return self.zones[name][index]

    async def advance(self, **delta: float) -> None:
        """Tick the frozen clock, fire due timers and let tasks run."""
        await async_advance(self.hass, self.freezer, **delta)

    async def settle(self) -> None:
        """Pass the settle window and wait until every room is reconciled."""
        await self.advance(seconds=11)
        await asyncio.wait_for(self.reconciler.async_wait_reconciled(), timeout=5)
        await self.advance(seconds=1)

    async def unload(self) -> bool:
        """Unload the entry."""
        result = await self.hass.config_entries.async_unload(self.entry.entry_id)
        await self.hass.async_block_till_done()
        return result

    def ctx(self, user: ServiceUser | None = None) -> Context:
        """Return a command context for ``user`` (default: the admin)."""
        return Context(user_id=(user or self.admin).id)

    async def restart(
        self, mutate: Callable[[dict[str, Any]], None] | None = None
    ) -> None:
        """Unload, optionally edit the stored data, and set the entry up again.

        ``writes.spacing_ms`` is put back to the Store minimum for the save (the Store
        validates it on load) and to 0 again after setup.
        """
        self.data["settings"]["writes"]["spacing_ms"] = 100
        assert await self.unload()
        if mutate is not None:
            mutate(self.hass_storage["heatwise"]["data"])
        assert await self.hass.config_entries.async_setup(self.entry.entry_id)
        await self.hass.async_block_till_done()
        self.data["settings"]["writes"]["spacing_ms"] = 0


async def async_setup_running(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    sim: SimHeating,
    freezer: Any,
    *,
    rooms: tuple[tuple[str, int], ...] = (("Living room", 1),),
    profile: str = "generic",
    days: Days | None = None,
    settings: Mapping[str, Mapping[str, Any]] | None = None,
    initial_target: float = 20.0,
    zone_options: Mapping[str, Any] | None = None,
    room_overrides: Mapping[str, Any] | None = None,
    settle: bool = True,
) -> RunningEnv:
    """Set up the integration with ``rooms`` = ``((name, zone_count), ...)``."""
    await hass.config.async_set_time_zone(TIME_ZONE)
    freezer.move_to(START_UTC)
    data = seed_data()
    data["settings"]["detection"]["settle_s"] = 10
    data["settings"]["writes"]["coalesce_s"] = 0
    for group, values in (settings or {}).items():
        data["settings"][group].update(values)  # type: ignore[typeddict-item]
    zones: dict[str, list[SimZone]] = {}
    room_ids: dict[str, str] = {}
    for name, count in rooms:
        created = await sim.async_add_zones(
            count,
            prefix=f"{name} TRV",
            initial_target=initial_target,
            **dict(zone_options or {}),
        )
        zones[name] = created
        room = add_room(
            data,
            name,
            [z.entity_id for z in created],
            profile=profile,
            days=days or DEFAULT_TEST_DAYS,
            **dict(room_overrides or {}),
        )
        room_ids[name] = room["id"]
    admin = await hass.auth.async_create_user("Admin", group_ids=[GROUP_ID_ADMIN])
    member = await hass.auth.async_create_user("Member", group_ids=[GROUP_ID_USER])
    entry = await async_setup_heatwise(hass, hass_storage=hass_storage, data=data)
    env = RunningEnv(
        hass=hass,
        entry=entry,
        sim=sim,
        freezer=freezer,
        hass_storage=hass_storage,
        admin=ServiceUser(admin.id, admin.name or "Admin", True, True),
        user=ServiceUser(member.id, member.name or "Member", False, True),
        rooms=room_ids,
        zones=zones,
    )
    env.data["settings"]["writes"]["spacing_ms"] = (
        0  # Store minimum is 100; tests need 0
    )
    if settle:
        await env.settle()
    return env
