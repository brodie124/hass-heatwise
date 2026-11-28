"""Typed errors of the service layer; every error carries a 04 error code.

Wave 4's WebSocket handlers catch :class:`ServiceError` and answer
``connection.send_error(msg["id"], err.code, err.message, err.data)`` (04
§ Conventions). p4's :class:`~custom_components.heatwise.engine.overrides.OverrideError`
subclasses are converted to :class:`ServiceError` by the service layer, so a handler only
needs one ``except``.
"""

from __future__ import annotations

from typing import Any

from ..const import (
    ERR_ENTITY_NOT_ELIGIBLE,
    ERR_INVALID_FORMAT,
    ERR_INVALID_SCHEDULE,
    ERR_INVALID_SETTING,
    ERR_INVALID_TARGET,
    ERR_NAME_CONFLICT,
    ERR_NOT_LOADED,
    ERR_PHASE_DISABLED,
    ERR_REVISION_CONFLICT,
    ERR_ROOM_DISABLED,
    ERR_ROOM_NOT_FOUND,
    ERR_SCHEDULE_NOT_FOUND,
    ERR_ZONE_IN_USE,
)

__all__ = [
    "EntityNotEligibleError",
    "InvalidFormatError",
    "InvalidScheduleError",
    "InvalidSettingError",
    "InvalidTargetServiceError",
    "NameConflictError",
    "NotLoadedError",
    "PhaseDisabledError",
    "RevisionConflictError",
    "RoomDisabledServiceError",
    "RoomNotFoundServiceError",
    "ScheduleNotFoundError",
    "ServiceError",
    "ZoneInUseError",
]


class ServiceError(Exception):
    """Base class: ``code`` is the 04 error code, ``data`` the optional ``data`` object."""

    code: str = ERR_INVALID_FORMAT

    def __init__(
        self, message: str = "", *, data: dict[str, Any] | None = None
    ) -> None:
        """Create the error; ``message`` defaults to the code."""
        super().__init__(message or self.code)
        self.message = message or self.code
        self.data = data


class NotLoadedError(ServiceError):
    """The integration entry is not loaded (``not_loaded``)."""

    code = ERR_NOT_LOADED


class InvalidFormatError(ServiceError):
    """Structurally invalid input (``invalid_format``)."""

    code = ERR_INVALID_FORMAT


class RoomNotFoundServiceError(ServiceError):
    """Unknown or archived room where an active one is required (``room_not_found``)."""

    code = ERR_ROOM_NOT_FOUND


class ScheduleNotFoundError(ServiceError):
    """Unknown schedule (``schedule_not_found``)."""

    code = ERR_SCHEDULE_NOT_FOUND


class InvalidScheduleError(ServiceError):
    """SCH-1..SCH-7 violated (``invalid_schedule``; ``data.violations[]``)."""

    code = ERR_INVALID_SCHEDULE

    def __init__(self, violations: list[Any], message: str = "") -> None:
        """Create the error with ``{day, index, rule}`` violations."""
        super().__init__(message, data={"violations": violations})
        self.violations = violations


class InvalidSettingError(ServiceError):
    """A setting failed validation (``invalid_setting``; ``data.violations[]``)."""

    code = ERR_INVALID_SETTING

    def __init__(self, violations: list[Any], message: str = "") -> None:
        """Create the error with ``{key, rule[, detail]}`` violations."""
        super().__init__(message, data={"violations": violations})
        self.violations = violations


class InvalidTargetServiceError(ServiceError):
    """Target outside the room range or off the step (``invalid_target``)."""

    code = ERR_INVALID_TARGET


class RoomDisabledServiceError(ServiceError):
    """Control on a disabled room (``room_disabled``)."""

    code = ERR_ROOM_DISABLED


class ZoneInUseError(ServiceError):
    """Entity already a zone of another active room (``zone_in_use``)."""

    code = ERR_ZONE_IN_USE


class EntityNotEligibleError(ServiceError):
    """Entity missing, wrong domain, disabled or owned by heatwise."""

    code = ERR_ENTITY_NOT_ELIGIBLE


class NameConflictError(ServiceError):
    """Room name already used (``name_conflict``)."""

    code = ERR_NAME_CONFLICT


class RevisionConflictError(ServiceError):
    """``expected_revision`` mismatch (``revision_conflict``; ``data.current``)."""

    code = ERR_REVISION_CONFLICT

    def __init__(self, current: Any, message: str = "") -> None:
        """Create the error carrying the current object."""
        super().__init__(message, data={"current": current})
        self.current = current


class PhaseDisabledError(ServiceError):
    """Feature not available in this build (``phase_disabled``)."""

    code = ERR_PHASE_DISABLED
