"""Simulated climate zones on Home Assistant's real ``climate`` platform.

Use through ``tests.harness`` (``SimHeating``, ``SimZone``, ``ZoneCall``, ``Apply``);
this module is the implementation. The simulated entities behave like a Tado
HomeKit valve as far as the Heatwise engine can observe it:

* ``climate.set_hvac_mode`` / ``climate.set_temperature`` go through HA's real
  service layer (range validation included) and reach the entity with the caller's
  ``Context`` (``entity._context``), so state changes written by the entity carry
  *our* context exactly like HomeKit Controller's optimistic echo.
* Every call is recorded with its context (:class:`ZoneCall`).
* Writes are applied immediately, after a delay, or never (:class:`Apply`).
* External changes (dial, Tado app, another HA user) can be simulated with an
  arbitrary context.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import enum
from typing import Any

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfTemperature
from homeassistant.core import CALLBACK_TYPE, Context, HomeAssistant, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import MockConfigEntry

from .const import DOMAIN


class Apply(enum.StrEnum):
    """How a zone applies a received write to its state."""

    IMMEDIATE = "immediate"  # state written inside the service call (HomeKit-like echo)
    DELAYED = "delayed"  # state written ``apply_delay`` seconds later, same context
    NEVER = "never"  # call recorded, state never changes (verification failure)


@dataclass(frozen=True, slots=True)
class ZoneCall:
    """One service call received by a simulated zone."""

    entity_id: str
    service: str  # "set_temperature" | "set_hvac_mode"
    data: dict[str, Any]  # e.g. {"temperature": 21.0} or {"hvac_mode": "heat"}
    context: Context | None
    at: datetime


class SimClimateEntity(ClimateEntity):
    """The climate entity backing a :class:`SimZone`."""

    _attr_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_should_poll = False
    _attr_has_entity_name = False

    def __init__(self, zone: SimZone) -> None:
        self.zone = zone
        self._attr_name = zone.name
        self._attr_unique_id = zone.unique_id
        self._attr_hvac_modes = list(zone.hvac_modes)
        self._attr_min_temp = zone.min_temp
        self._attr_max_temp = zone.max_temp
        self._attr_target_temperature_step = zone.target_temp_step
        self._attr_supported_features = (
            ClimateEntityFeature.TARGET_TEMPERATURE
            | ClimateEntityFeature.TURN_OFF
            | ClimateEntityFeature.TURN_ON
        )
        self._attr_hvac_mode = zone.initial_hvac_mode
        self._attr_target_temperature = zone.initial_target
        self._attr_current_temperature = zone.initial_current_temperature
        self._attr_available = True
        if zone.with_device:
            self._attr_device_info = DeviceInfo(
                identifiers={(DOMAIN, zone.unique_id)},
                name=zone.name,
                manufacturer=zone.manufacturer,
                model=zone.model,
            )
        self._cancels: list[CALLBACK_TYPE] = []
        self._refresh_action()

    # -- helpers used by SimZone -------------------------------------------------------

    def _refresh_action(self) -> None:
        if self._attr_hvac_mode == HVACMode.OFF:
            self._attr_hvac_action = HVACAction.OFF
        elif (
            self._attr_current_temperature is not None
            and self._attr_target_temperature is not None
            and self._attr_current_temperature < self._attr_target_temperature
        ):
            self._attr_hvac_action = HVACAction.HEATING
        else:
            self._attr_hvac_action = HVACAction.IDLE

    def apply_changes(
        self,
        *,
        hvac_mode: HVACMode | None = None,
        target: float | None = None,
        current_temperature: float | None = None,
        context: Context | None = None,
    ) -> None:
        """Mutate the attributes and write the state with ``context``."""
        if hvac_mode is not None:
            self._attr_hvac_mode = hvac_mode
        if target is not None:
            self._attr_target_temperature = target
        if current_temperature is not None:
            self._attr_current_temperature = current_temperature
        self._refresh_action()
        if context is not None:
            self.async_set_context(context)
        self.async_write_ha_state()

    def track(self, cancel: CALLBACK_TYPE) -> None:
        """Remember a timer cancel callback (cancelled on removal)."""
        self._cancels.append(cancel)

    def set_available(self, available: bool) -> None:
        """Mark the entity (un)available and write the state."""
        self._attr_available = available
        self.async_write_ha_state()

    async def async_will_remove_from_hass(self) -> None:
        """Cancel pending simulated-apply timers (no lingering timers in tests)."""
        for cancel in self._cancels:
            cancel()
        self._cancels.clear()

    # -- service handlers (HA entity service layer) ------------------------------------

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Handle ``climate.set_hvac_mode``."""
        self.zone._on_call(
            "set_hvac_mode", {"hvac_mode": str(hvac_mode)}, self._context
        )
        self.zone._apply_write(hvac_mode=HVACMode(hvac_mode), context=self._context)

    async def async_set_temperature(self, **kwargs: Any) -> None:
        """Handle ``climate.set_temperature`` (``temperature``, optional ``hvac_mode``)."""
        data = {k: v for k, v in kwargs.items() if k != "entity_id"}
        if "hvac_mode" in data:
            data["hvac_mode"] = str(data["hvac_mode"])
        self.zone._on_call("set_temperature", data, self._context)
        mode = kwargs.get("hvac_mode")
        self.zone._apply_write(
            hvac_mode=HVACMode(mode) if mode is not None else None,
            target=float(kwargs["temperature"]) if "temperature" in kwargs else None,
            context=self._context,
            is_setpoint=True,
        )


@dataclass(eq=False)
class SimZone:
    """A simulated climate zone. Created by :meth:`SimHeating.async_add_zone`.

    Attributes you may read: ``entity_id``, ``unique_id``, ``name``, ``calls``
    (every service call, oldest first), ``state`` (HA state object),
    ``hvac_mode``, ``target``, ``current_temperature``, ``available``,
    ``last_call_context``. Behaviour switches: ``apply`` / ``apply_delay``,
    ``off_revert_delay`` and :meth:`fail_next_calls`.
    """

    hub: SimHeating
    name: str
    unique_id: str
    hvac_modes: tuple[HVACMode, ...] = (HVACMode.HEAT, HVACMode.OFF)
    min_temp: float = 5.0
    max_temp: float = 25.0
    target_temp_step: float | None = 0.5
    initial_hvac_mode: HVACMode = HVACMode.HEAT
    initial_target: float = 18.0
    initial_current_temperature: float | None = 19.0
    with_device: bool = True
    manufacturer: str = "tado°"
    model: str = "Smart Radiator Thermostat"
    apply: Apply = Apply.IMMEDIATE
    apply_delay: float = 0.0
    # Tado P12: a setpoint written while the zone is Off is reverted to Off about 7 s
    # later with a fresh context. ``None`` = no revert.
    off_revert_delay: float | None = None
    entity: SimClimateEntity | None = None
    calls: list[ZoneCall] = field(default_factory=list)
    _failures: list[Exception] = field(default_factory=list)

    # -- reading ---------------------------------------------------------------------

    @property
    def entity_id(self) -> str:
        """Return the zone's entity id (known once the entity was added)."""
        assert self.entity is not None and self.entity.entity_id is not None
        return self.entity.entity_id

    @property
    def state(self) -> Any:
        """Return the HA state object."""
        return self.hub.hass.states.get(self.entity_id)

    @property
    def hvac_mode(self) -> str:
        """Return the current ``hvac_mode`` as shown by the state (``unavailable`` ...)."""
        return self.state.state

    @property
    def target(self) -> float | None:
        """Return the ``temperature`` attribute of the state."""
        return self.state.attributes.get("temperature")

    @property
    def current_temperature(self) -> float | None:
        """Return the ``current_temperature`` attribute of the state."""
        return self.state.attributes.get("current_temperature")

    @property
    def available(self) -> bool:
        """Return True while the state is not ``unavailable``."""
        return self.state.state != "unavailable"

    @property
    def last_call_context(self) -> Context | None:
        """Return the context of the most recent call, or None."""
        return self.calls[-1].context if self.calls else None

    def calls_of(self, service: str) -> list[ZoneCall]:
        """Return the calls of one service (``set_temperature`` / ``set_hvac_mode``)."""
        return [c for c in self.calls if c.service == service]

    # -- behaviour switches -------------------------------------------------------------

    def set_apply(self, apply: Apply, delay: float = 0.0) -> None:
        """Change how writes are applied (``Apply.DELAYED`` needs ``delay`` > 0)."""
        self.apply = apply
        self.apply_delay = delay

    def fail_next_calls(self, count: int = 1, exc: Exception | None = None) -> None:
        """Make the next ``count`` service calls raise (default ``HomeAssistantError``).

        The failing call is still recorded in ``calls`` and changes no state.
        """
        from homeassistant.exceptions import HomeAssistantError

        self._failures.extend(
            exc or HomeAssistantError("simulated failure") for _ in range(count)
        )

    # -- simulating the outside world ---------------------------------------------------

    def external_change(
        self,
        *,
        hvac_mode: HVACMode | str | None = None,
        target: float | None = None,
        current_temperature: float | None = None,
        context: Context | None = None,
        user_id: str | None = None,
        parent_id: str | None = None,
    ) -> Context:
        """Change the zone as if someone else did, and return the context used.

        * ``context=None`` and no ``user_id``/``parent_id``: a device-originated
          change with a *fresh, user-less* context (dial turn, Tado app).
        * ``user_id`` / ``parent_id``: another HA user / automation.
        * ``context=<ctx>``: use exactly that context (for example
          ``zone.last_call_context`` to model a device change landing inside HA's
          5-second context window after our own call).
        """
        ctx = context or Context(user_id=user_id, parent_id=parent_id)
        assert self.entity is not None
        self.entity.apply_changes(
            hvac_mode=HVACMode(hvac_mode) if hvac_mode is not None else None,
            target=target,
            current_temperature=current_temperature,
            context=ctx,
        )
        return ctx

    def set_current_temperature(self, value: float) -> None:
        """Update only the reading (no classification-relevant change)."""
        assert self.entity is not None
        self.entity.apply_changes(current_temperature=value, context=Context())

    def set_available(self, available: bool) -> None:
        """Make the zone unavailable / available again."""
        assert self.entity is not None
        self.entity.set_available(available)

    # -- internals used by SimClimateEntity -----------------------------------------------

    def _on_call(
        self, service: str, data: dict[str, Any], context: Context | None
    ) -> None:
        call = ZoneCall(self.entity_id, service, data, context, dt_util.utcnow())
        self.calls.append(call)
        self.hub.calls.append(call)
        if self._failures:
            raise self._failures.pop(0)

    def _apply_write(
        self,
        *,
        hvac_mode: HVACMode | None = None,
        target: float | None = None,
        context: Context | None,
        is_setpoint: bool = False,
    ) -> None:
        assert self.entity is not None
        entity = self.entity
        was_off = entity.hvac_mode == HVACMode.OFF

        revert_after_apply = (
            is_setpoint
            and was_off
            and hvac_mode is None
            and self.off_revert_delay is not None
        )

        @callback
        def apply(_now: datetime | None = None) -> None:
            # Tado P12 model: a setpoint received while Off is accepted (the zone shows
            # heat with that setpoint) and reverted to Off after ``off_revert_delay``.
            entity.apply_changes(
                hvac_mode=HVACMode.HEAT if revert_after_apply else hvac_mode,
                target=target,
                context=context,
            )
            if revert_after_apply and self.off_revert_delay is not None:
                entity.track(
                    async_call_later(self.hub.hass, self.off_revert_delay, revert)
                )

        @callback
        def revert(_now: datetime) -> None:
            entity.apply_changes(hvac_mode=HVACMode.OFF, context=Context())

        if self.apply is Apply.IMMEDIATE:
            apply()
        elif self.apply is Apply.DELAYED:
            entity.track(async_call_later(self.hub.hass, self.apply_delay, apply))
        # Apply.NEVER: nothing changes.


class SimHeating:
    """Creates and tracks simulated zones. Use via the ``sim`` fixture.

    ``calls`` holds every call of every zone in arrival order.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.zones: dict[str, SimZone] = {}
        self.calls: list[ZoneCall] = []
        self.entry: ConfigEntry | None = None
        self.async_add_entities: AddConfigEntryEntitiesCallback | None = None
        self._counter = 0

    async def async_setup(self) -> SimHeating:
        """Create the config entry of the simulation integration and set it up."""
        self.hass.data[DOMAIN] = self
        self.entry = MockConfigEntry(domain=DOMAIN, title="Simulated heating")
        self.entry.add_to_hass(self.hass)
        assert await self.hass.config_entries.async_setup(self.entry.entry_id)
        await self.hass.async_block_till_done()
        assert self.async_add_entities is not None
        return self

    async def async_create_area(self, name: str) -> str:
        """Create an area and return its ``area_id``."""
        return ar.async_get(self.hass).async_create(name).id

    async def async_add_zone(
        self,
        name: str | None = None,
        *,
        area_id: str | None = None,
        with_device: bool = True,
        area_on: str = "device",
        **options: Any,
    ) -> SimZone:
        """Add one zone and return it.

        ``area_id``: put the zone in this area (create it with
        :meth:`async_create_area`); ``None`` = no area at all. ``with_device`` False
        creates an entity without a device. ``area_on`` is ``"device"`` (the entity
        inherits the area, the usual HomeKit case) or ``"entity"`` (area set on the
        entity itself; needs no device).

        ``options`` are :class:`SimZone` fields: ``hvac_modes``, ``min_temp``,
        ``max_temp``, ``target_temp_step`` (None = HomeKit Tado reports no step),
        ``initial_hvac_mode``, ``initial_target``, ``initial_current_temperature``,
        ``manufacturer``, ``model``, ``apply``, ``apply_delay``, ``off_revert_delay``,
        ``unique_id``. Defaults are Tado-HomeKit-like: heat/off, 5-25 °C, 0.5 °C step.
        """
        assert self.async_add_entities is not None, "call async_setup() first"
        self._counter += 1
        zone = SimZone(
            hub=self,
            name=name or f"Sim Zone {self._counter}",
            unique_id=options.pop("unique_id", f"sim-zone-{self._counter}"),
            with_device=with_device,
            **options,
        )
        entity = SimClimateEntity(zone)
        zone.entity = entity
        self.async_add_entities([entity])
        await self.hass.async_block_till_done()
        self.zones[zone.entity_id] = zone
        if area_id is not None:
            registry = er.async_get(self.hass)
            entry = registry.async_get(zone.entity_id)
            assert entry is not None
            if area_on == "device":
                assert entry.device_id is not None, "area_on='device' needs a device"
                dr.async_get(self.hass).async_update_device(
                    entry.device_id, area_id=area_id
                )
            else:
                registry.async_update_entity(zone.entity_id, area_id=area_id)
            await self.hass.async_block_till_done()
        return zone

    async def async_add_zones(
        self, count: int, *, prefix: str = "Sim Zone", **kwargs: Any
    ) -> list[SimZone]:
        """Add ``count`` zones named ``"<prefix> 1"`` ... (same options for all)."""
        return [
            await self.async_add_zone(f"{prefix} {i + 1}", **kwargs)
            for i in range(count)
        ]

    def clear_calls(self) -> None:
        """Forget all recorded calls (hub and zones)."""
        self.calls.clear()
        for zone in self.zones.values():
            zone.calls.clear()

    def zone(self, entity_id: str) -> SimZone:
        """Return a zone by entity id."""
        return self.zones[entity_id]
