"""A controllable clock implementing ``engine.types.Clock``."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, tzinfo
from zoneinfo import ZoneInfo


class FakeClock:
    """Injectable clock for engine tests (implements ``engine.types.Clock``).

    ``now()`` returns an aware UTC instant that only moves when the test calls
    :meth:`advance` or :meth:`set`. The default time zone is ``Europe/Amsterdam``
    (a zone with DST); pass ``time_zone`` to test DST behaviour elsewhere.
    """

    def __init__(
        self,
        start: datetime | None = None,
        time_zone: str | tzinfo = "Europe/Amsterdam",
    ) -> None:
        self._now = (start or datetime(2026, 11, 22, 12, 0, tzinfo=UTC)).astimezone(UTC)
        self._tz = ZoneInfo(time_zone) if isinstance(time_zone, str) else time_zone

    def now(self) -> datetime:
        """Return the current fake instant (aware, UTC)."""
        return self._now

    @property
    def time_zone(self) -> tzinfo:
        """Return the fake HA time zone."""
        return self._tz

    def to_local(self, instant: datetime) -> datetime:
        """Convert an aware instant to local wall-clock time."""
        return instant.astimezone(self._tz)

    def advance(self, **kwargs: float) -> datetime:
        """Move the clock forward (``seconds=``, ``minutes=``, ... as ``timedelta``)."""
        self._now += timedelta(**kwargs)
        return self._now

    def set(self, instant: datetime) -> datetime:
        """Jump to an absolute instant."""
        self._now = instant.astimezone(UTC)
        return self._now
