"""Production :class:`~custom_components.heatwise.engine.types.Clock` over HA's clock."""

from __future__ import annotations

from datetime import datetime, tzinfo

from homeassistant.util import dt as dt_util

__all__ = ["HassClock"]


class HassClock:
    """``Clock`` over Home Assistant's clock (``dt_util``), so it follows the freezer."""

    def now(self) -> datetime:
        """Return the current instant as an aware UTC datetime."""
        return dt_util.utcnow()

    @property
    def time_zone(self) -> tzinfo:
        """Return HA's configured time zone."""
        return dt_util.get_default_time_zone()

    def to_local(self, instant: datetime) -> datetime:
        """Convert an aware instant to HA-local wall-clock time (DST aware)."""
        return dt_util.as_local(instant)
