"""The room climate entity: a proxy for the room, never a zone (FR-120).

Spec: ``docs/04-ha-integration.md`` § Room climate entity (proxy semantics), ADR-019,
09 § Override semantics.

Every service call becomes a service-layer command with the caller's ``Context`` (NFR-012):

=================================  ====================================================
``climate.set_temperature``        entity override (``source = entity``) that ends as the
                                   room's policy says (no per-change end, OQ-025)
``set_hvac_mode: auto``            resume the schedule
``set_hvac_mode: heat``            override at the scheduled (or next numeric) target when
                                   the effective target is Off, otherwise a no-op
``set_hvac_mode: off``/``turn_off`` entity override with target Off
``set_preset_mode: boost``         start boost
``set_preset_mode: none``          resume, only while a boost runs
=================================  ====================================================

State: ``hvac_mode`` is ``off`` while an Off override is active, ``heat`` while a numeric
override (including boost) is active, else ``auto`` (schedule, away, preheat, window,
global Off). ``hvac_action`` is ``heating`` if any zone heats, ``idle`` otherwise and
``off`` when the effective target is Off. The extra attributes stay small because they
are recorded (NFR-701).
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.climate import (
    ATTR_TEMPERATURE,
    PRESET_BOOST,
    PRESET_NONE,
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import OFF, OverrideSource, Reason
from .engine.errors import ServiceError
from .entity import (
    HeatwiseRoomEntity,
    async_setup_room_platform,
    raise_for_service_error,
)
from .models import Room, RoomState
from .runtime import HeatwiseConfigEntry

PARALLEL_UPDATES = 0

_TARGET_STEP = 0.5


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HeatwiseConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the room climate entities and follow runtime room changes (FR-109)."""
    async_setup_room_platform(
        entry,
        Platform.CLIMATE.value,
        async_add_entities,
        lambda coordinator, room: [HeatwiseRoomClimate(coordinator, room)],
    )


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


class HeatwiseRoomClimate(HeatwiseRoomEntity, ClimateEntity):
    """Proxy climate entity of one room (``unique_id`` = the room UUID)."""

    # ``name=None`` makes the entity the device's main entity, shown as the room name; the
    # translation key only carries the preset-mode state translations.
    _attr_name = None
    _attr_translation_key = "room"
    _attr_hvac_modes = [HVACMode.AUTO, HVACMode.HEAT, HVACMode.OFF]
    _attr_preset_modes = [PRESET_NONE, PRESET_BOOST]
    _attr_target_temperature_step = _TARGET_STEP
    _attr_supported_features = (
        ClimateEntityFeature.TARGET_TEMPERATURE
        | ClimateEntityFeature.PRESET_MODE
        | ClimateEntityFeature.TURN_ON
        | ClimateEntityFeature.TURN_OFF
    )

    def __init__(self, coordinator: Any, room: Room) -> None:
        """Create the room's climate entity."""
        super().__init__(coordinator, room)
        self._attr_native_temperature_unit = coordinator.builder.units.unit
        self._attr_hvac_mode = HVACMode.AUTO
        self._attr_preset_mode = PRESET_NONE

    def _apply(self, state: RoomState) -> None:
        """Derive the 04 attributes from the room state."""
        self._attr_native_temperature_unit = self.coordinator.builder.units.unit
        effective = state["effective_target"]
        override = state["override"]
        numeric = _is_number(effective)

        if override is not None and override["target"] == OFF:
            self._attr_hvac_mode = HVACMode.OFF
        elif override is not None:
            self._attr_hvac_mode = HVACMode.HEAT
        else:
            self._attr_hvac_mode = HVACMode.AUTO
        self._attr_preset_mode = (
            PRESET_BOOST
            if override is not None and override["source"] == OverrideSource.BOOST
            else PRESET_NONE
        )

        if effective == OFF:
            self._attr_hvac_action = HVACAction.OFF
        else:
            self._attr_hvac_action = (
                HVACAction.HEATING if state["heating"] else HVACAction.IDLE
            )
        self._attr_native_current_temperature = state["current_temperature"]
        self._attr_native_target_temperature = effective if numeric else None
        self._attr_min_temp = state["min_target"]
        self._attr_max_temp = state["max_target"]

        change = state["next_change"]
        self._attr_extra_state_attributes = {
            "reason": state["reason"],
            "override_source": override["source"] if override else None,
            "override_ends_at": override["ends_at"] if override else None,
            "scheduled_target": state["scheduled_target"],
            "next_change_at": change["at"] if change else None,
            "next_change_target": change["target"] if change else None,
        }

    # --- service calls (proxy semantics: every call is a service-layer command) --------

    @property
    def _service(self) -> Any:
        return self.coordinator.service

    def _override(self, target: float | str) -> None:
        """Create an entity override (ends per the room's policy) for the caller."""
        try:
            self._service.set_override(
                self.room_id,
                target,
                None,
                context=self._context,
                source=OverrideSource.ENTITY,
            )
        except ServiceError as err:
            raise_for_service_error(err)

    def _resume(self) -> None:
        try:
            self._service.resume(self.room_id, self._context)
        except ServiceError as err:
            raise_for_service_error(err)

    async def async_set_temperature(self, **kwargs: Any) -> None:
        """``climate.set_temperature`` -> entity override at the requested target."""
        if (temperature := kwargs.get(ATTR_TEMPERATURE)) is not None:
            self._override(float(temperature))
        elif kwargs.get("hvac_mode") is not None:
            await self.async_set_hvac_mode(HVACMode(kwargs["hvac_mode"]))

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """``auto`` resumes, ``off`` overrides with Off, ``heat`` leaves Off (04)."""
        if hvac_mode == HVACMode.AUTO:
            self._resume()
        elif hvac_mode == HVACMode.OFF:
            self._override(OFF)
        elif hvac_mode == HVACMode.HEAT:
            self._heat()
        else:  # pragma: no cover - hvac_modes limits the service to the three above
            raise ServiceValidationError(f"unsupported mode {hvac_mode}")

    def _heat(self) -> None:
        """Override at the scheduled (or next numeric) target if the target is Off."""
        state = self.coordinator.builder.room_state(self.room_id)
        if state is None or state["effective_target"] != OFF:
            return  # already heating (numeric target): no-op (04)
        if state["reason"] == Reason.GLOBAL_OFF:
            raise ServiceValidationError(
                "Heatwise is switched off: set the Heatwise mode to Home first"
            )
        target: Any = state["scheduled_target"]
        if not _is_number(target):
            change = state["next_change"]
            target = change["target"] if change else None
        if not _is_number(target):
            raise ServiceValidationError(
                "The schedule has no temperature to heat to: set a temperature instead"
            )
        self._override(float(target))

    async def async_turn_on(self) -> None:
        """``climate.turn_on`` equals ``heat`` (04: ``hvac_modes`` is auto/heat/off)."""
        await self.async_set_hvac_mode(HVACMode.HEAT)

    async def async_turn_off(self) -> None:
        """``climate.turn_off`` equals ``off`` (04)."""
        await self.async_set_hvac_mode(HVACMode.OFF)

    async def async_set_preset_mode(self, preset_mode: str) -> None:
        """``boost`` starts a boost; ``none`` resumes only while a boost is running."""
        try:
            if preset_mode == PRESET_BOOST:
                self._service.start_boost(self.room_id, self._context)
            elif self._attr_preset_mode == PRESET_BOOST:
                self._service.resume(self.room_id, self._context)
        except ServiceError as err:
            raise_for_service_error(err)
