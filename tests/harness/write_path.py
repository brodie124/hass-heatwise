"""Test environment for the write path (writer, lease, classifier, fallback, reconcile).

Import from ``tests.harness.write_path`` (additive harness module of package p5):

``HassClock``
    ``engine.types.Clock`` over HA's clock (``dt_util.utcnow()``), so it moves together
    with the ``freezer`` fixture and HA timers.
``async_advance(hass, freezer, **delta)``
    Tick the frozen clock, fire due HA timers and let tasks run.
``async_flush(hass)``
    Let queued tasks (the writer's background job) run without moving time.
``FakeTargetEngine`` / ``FakeOverrideApi`` / ``FakeScheduleLookup``
    Fakes of p4's Protocols (``TargetEngine``, ``OverrideApi``, ``ScheduleLookup``).
``WriteEnv`` / ``async_make_write_env``
    A room of simulated zones with the whole write path wired up and started.
    Settings default to ``writes.coalesce_s = 0`` and ``writes.spacing_ms = 0`` so tests
    are deterministic; override any setting with ``settings={"group": {"key": v}}``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta, tzinfo
from typing import Any

from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import Context, Event, HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed_exact

from custom_components.heatwise.const import (
    GlobalMode,
    HvacCmdMode,
    NoticeCode,
    OverridePolicyType,
    OverrideSource,
    Reason,
    ScheduleKind,
    WriteReason,
    ZoneProfile,
)
from custom_components.heatwise.engine.classifier import ExternalChangeClassifier
from custom_components.heatwise.engine.fallback import TadoFallbackRecognizer
from custom_components.heatwise.engine.lease import LeaseManager
from custom_components.heatwise.engine.reconcile import HeatwiseReconciler
from custom_components.heatwise.engine.types import (
    EffectiveTarget,
    OverrideRequest,
    ScheduledChange,
    TargetRule,
    ZoneCommand,
)
from custom_components.heatwise.engine.writer import HeatwiseZoneWriter
from custom_components.heatwise.models import Override, Room, StoreData, Target
from tests.harness import SimHeating, SimZone, add_room, seed_data
from tests.harness.heatwise import NOW_ISO, make_schedule

__all__ = [
    "FakeOverrideApi",
    "FakeScheduleLookup",
    "FakeTargetEngine",
    "HassClock",
    "WriteEnv",
    "async_advance",
    "async_flush",
    "async_make_write_env",
]


class HassClock:
    """``Clock`` over Home Assistant's (freezable) clock."""

    def now(self) -> datetime:
        """Return HA's current UTC instant."""
        return dt_util.utcnow()

    @property
    def time_zone(self) -> tzinfo:
        """Return HA's configured time zone."""
        return dt_util.get_default_time_zone()

    def to_local(self, instant: datetime) -> datetime:
        """Convert to HA-local wall-clock time."""
        return dt_util.as_local(instant)


async def async_flush(hass: HomeAssistant, rounds: int = 30) -> None:
    """Let ready tasks (including the writer's background job) run."""
    for _ in range(rounds):
        await asyncio.sleep(0)
    await hass.async_block_till_done()


async def async_advance(hass: HomeAssistant, freezer: Any, **delta: float) -> None:
    """Move frozen time forward, fire due HA timers and let tasks run."""
    freezer.tick(timedelta(**delta))
    async_fire_time_changed_exact(hass)
    await async_flush(hass)


class FakeTargetEngine:
    """Fake :class:`TargetEngine`: returns whatever the test set per room."""

    def __init__(self) -> None:
        """Create an engine without any room target (-> ``disabled``)."""
        self.targets: dict[str, EffectiveTarget] = {}
        self.e0: dict[str, EffectiveTarget] = {}
        self.calls: list[tuple[str, frozenset[TargetRule]]] = []

    def set(
        self,
        room_id: str,
        target: Target | None,
        reason: Reason = Reason.SCHEDULE,
        *,
        e0: Target | None = None,
    ) -> None:
        """Set *E* (and optionally *E0*, the value ignoring the window rule)."""
        self.targets[room_id] = EffectiveTarget(target, reason)
        if e0 is not None:
            self.e0[room_id] = EffectiveTarget(e0, reason)
        else:
            self.e0.pop(room_id, None)

    def effective_target(
        self,
        room_id: str,
        at: datetime | None = None,
        *,
        exclude_rules: Any = (),
    ) -> EffectiveTarget:
        """Return the configured target (E0 when the window rule is excluded)."""
        rules = frozenset(exclude_rules)
        self.calls.append((room_id, rules))
        if TargetRule.WINDOW in rules and room_id in self.e0:
            return self.e0[room_id]
        return self.targets.get(room_id, EffectiveTarget(None, Reason.DISABLED))


class FakeScheduleLookup:
    """Fake :class:`ScheduleLookup`; only the fallback schedule is configurable."""

    def __init__(self) -> None:
        """Create a lookup without any schedules."""
        self.fallback_targets: dict[str, float | Callable[[datetime], float]] = {}
        self.fallback_boundaries: dict[str, list[datetime]] = {}

    def scheduled_target(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> Target | None:
        """Return the fallback target of the room (``None`` for unset/room kind)."""
        if kind != ScheduleKind.FALLBACK:
            return None
        value = self.fallback_targets.get(room_id)
        return value(at) if callable(value) else value

    def respects_presence(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> bool:
        """Every block respects presence."""
        return True

    def next_target_change(
        self, room_id: str, at: datetime, kind: ScheduleKind = ScheduleKind.ROOM
    ) -> ScheduledChange | None:
        """Not needed by p5: no changes."""
        return None

    def boundary_within(
        self,
        room_id: str,
        at: datetime,
        tolerance_s: float,
        kind: ScheduleKind = ScheduleKind.ROOM,
    ) -> bool:
        """Return True when a configured fallback boundary lies within the tolerance."""
        if kind != ScheduleKind.FALLBACK:
            return False
        return any(
            abs((b - at).total_seconds()) <= tolerance_s
            for b in self.fallback_boundaries.get(room_id, [])
        )


class FakeOverrideApi:
    """Fake :class:`OverrideApi` that records creations and feeds the fake engine."""

    def __init__(self, engine: FakeTargetEngine) -> None:
        """Bind the fake target engine that a created override should steer."""
        self.engine = engine
        self.writer: HeatwiseZoneWriter | None = None
        self.created: list[OverrideRequest] = []
        self.active: dict[str, Override] = {}
        self.request_writes = True

    def get_active(self, room_id: str, at: datetime | None = None) -> Override | None:
        """Return the active override of a room."""
        return self.active.get(room_id)

    def create(self, request: OverrideRequest) -> Override:
        """Record the request, make it the room's *E* and request the usual write."""
        self.created.append(request)
        override: Override = {
            "room_id": request.room_id,
            "source": request.source.value,  # type: ignore[typeddict-item]
            "sub_source": request.sub_source.value if request.sub_source else None,  # type: ignore[typeddict-item]
            "target": request.target,
            "end": {
                "type": (
                    request.end.type
                    if request.end
                    else OverridePolicyType.UNTIL_NEXT_BLOCK
                ).value,  # type: ignore[typeddict-item]
                "ends_at": None,
            },
            "created_at": NOW_ISO,
            "created_by_user_id": request.created_by_user_id,
            "context_id": request.context_id,
            "origin_zone": request.origin_zone,
            "suppresses_window_episode": False,
        }
        self.active[request.room_id] = override
        self.engine.set(request.room_id, request.target, Reason.OVERRIDE)
        if self.request_writes and self.writer is not None:
            reason = (
                WriteReason.OVERRIDE_PROPAGATE
                if request.source
                in (OverrideSource.EXTERNAL, OverrideSource.RECONCILED)
                else WriteReason.OVERRIDE
            )
            self.writer.request_write(request.room_id, reason)
        return override

    def resume(self, room_id: str) -> bool:
        """Drop the override (the test sets *E* itself)."""
        return self.active.pop(room_id, None) is not None

    def resume_all(self) -> list[str]:
        """Drop every override."""
        rooms = list(self.active)
        self.active.clear()
        return rooms

    def clear_for_mode_change(self, old: GlobalMode, new: GlobalMode) -> list[str]:
        """Not needed by p5."""
        return []

    def recompute_ends(self, room_id: str) -> Override | None:
        """Not needed by p5."""
        return None

    def restore_persisted(self) -> list[str]:
        """Not needed by p5."""
        return []


@dataclass
class WriteEnv:
    """A room of simulated zones with the whole write path wired up."""

    hass: HomeAssistant
    clock: HassClock
    data: StoreData
    sim: SimHeating
    room: Room
    zones: list[SimZone]
    engine: FakeTargetEngine
    overrides: FakeOverrideApi
    schedules: FakeScheduleLookup
    writer: HeatwiseZoneWriter
    lease: LeaseManager
    fallback: TadoFallbackRecognizer
    classifier: ExternalChangeClassifier
    reconciler: HeatwiseReconciler
    notices: list[tuple[NoticeCode, Mapping[str, Any]]] = field(default_factory=list)
    saves: list[int] = field(default_factory=list)

    @property
    def room_id(self) -> str:
        """Return the room id."""
        return self.room["id"]

    @property
    def zone(self) -> SimZone:
        """Return the first zone."""
        return self.zones[0]

    def zs(self, zone: SimZone | None = None) -> Any:
        """Return the writer's runtime state of a zone (default: the first)."""
        state = self.writer.zone_state((zone or self.zone).entity_id)
        assert state is not None
        return state

    def request(
        self,
        reason: WriteReason = WriteReason.TRANSITION,
        *,
        context: Context | None = None,
        user_initiated: bool = False,
        zones: list[SimZone] | None = None,
    ) -> None:
        """Shortcut for ``writer.request_write`` on the room."""
        self.writer.request_write(
            self.room_id,
            reason,
            zone_entity_ids=[z.entity_id for z in zones] if zones else None,
            context=context,
            user_initiated=user_initiated,
        )

    def notice_codes(self) -> list[NoticeCode]:
        """Return the emitted notice codes in order."""
        return [code for code, _data in self.notices]

    async def async_stop(self) -> None:
        """Stop every component (call at the end of tests that start timers)."""
        await self.reconciler.async_stop()
        await self.classifier.async_stop()
        await self.lease.async_stop()
        await self.writer.async_stop()


_DEFAULT_SETTINGS: dict[str, dict[str, Any]] = {
    "writes": {"coalesce_s": 0, "spacing_ms": 0},
}


async def async_make_write_env(
    hass: HomeAssistant,
    sim: SimHeating,
    *,
    zones: int = 1,
    profile: str = ZoneProfile.TADO_HOMEKIT.value,
    settings: Mapping[str, Mapping[str, Any]] | None = None,
    target: Target | None = 20.0,
    reconciled: bool = True,
    start: bool = True,
    zone_options: Mapping[str, Any] | None = None,
    room_overrides: Mapping[str, Any] | None = None,
) -> WriteEnv:
    """Build and start the write path around ``zones`` simulated zones.

    ``reconciled`` clears ``reconcile_pending`` and sets ``accepted`` for every zone
    (what the reconciler does after its comparison), so writer/classifier/lease tests
    can start from a steady state. ``target`` is the fake room *E* (``None`` = none).
    """
    created = await sim.async_add_zones(
        zones, prefix="Write TRV", **dict(zone_options or {})
    )
    data = seed_data()
    for group, values in {**_DEFAULT_SETTINGS, **(settings or {})}.items():
        data["settings"][group].update(  # type: ignore[typeddict-item]
            {**_DEFAULT_SETTINGS.get(group, {}), **values}
        )
    room = add_room(
        data,
        "Living room",
        [z.entity_id for z in created],
        profile=profile,
        **dict(room_overrides or {}),
    )
    fallback_schedule = make_schedule(room["id"], kind=ScheduleKind.FALLBACK.value)
    data["schedules"][fallback_schedule["id"]] = fallback_schedule
    clock = HassClock()
    engine = FakeTargetEngine()
    engine.set(room["id"], target)
    schedules = FakeScheduleLookup()
    overrides = FakeOverrideApi(engine)
    notices: list[tuple[NoticeCode, Mapping[str, Any]]] = []
    saves: list[int] = []

    def notice(code: NoticeCode, payload: Mapping[str, Any]) -> None:
        notices.append((code, dict(payload)))

    writer = HeatwiseZoneWriter(
        hass,
        clock,
        data,
        engine,
        save=lambda: saves.append(1),
        notice=notice,
    )
    overrides.writer = writer
    fallback = TadoFallbackRecognizer(clock, data, schedules)
    lease = LeaseManager(hass, clock, data, writer, notice=notice)
    classifier = ExternalChangeClassifier(
        hass,
        clock,
        data,
        writer,
        engine,
        overrides=overrides,
        fallback=fallback,
        notice=notice,
    )
    reconciler = HeatwiseReconciler(
        hass,
        clock,
        data,
        writer,
        engine,
        overrides=overrides,
        fallback=fallback,
        lease=lease,
        classifier=classifier,
        notice=notice,
    )
    env = WriteEnv(
        hass,
        clock,
        data,
        sim,
        room,
        created,
        engine,
        overrides,
        schedules,
        writer,
        lease,
        fallback,
        classifier,
        reconciler,
        notices,
        saves,
    )

    async def _stop_on_shutdown(_event: Event) -> None:
        await env.async_stop()

    hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, _stop_on_shutdown)
    if start:
        await writer.async_start()
        if reconciled:
            for zone in created:
                state = env.zs(zone)
                state.reconcile_pending = False
                state.available = True
                reading = hass.states.get(zone.entity_id)
                assert reading is not None
                mode = HvacCmdMode(reading.state)
                state.accepted = ZoneCommand(
                    mode,
                    reading.attributes.get("temperature")
                    if mode == HvacCmdMode.HEAT
                    else None,
                )
    return env
