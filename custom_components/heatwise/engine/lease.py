"""Lease renewal scheduler (09 § Lease pattern, ADR-012).

Spec: ``docs/09-control-logic.md`` § Lease pattern (modes, renewal schedule, renewal
failure), § Hardware profiles; ``docs/04-ha-integration.md`` § Repairs
(``lease_renewal_failing_<entity_id>``, ``lease_config_invalid``); ADR-012.

What it does
------------
* Only zones with profile ``tado_homekit`` are renewed, and only in ``renew_same`` and
  ``renew_nudge`` mode. ``aligned`` (no renewals; the writer delays transition writes by
  ``lease.aligned_write_delay_s``) and ``disabled`` arm nothing.
* One cancellable HA timer per zone fires at ``lease_due_at = last_write_ok_at +
  lease.interval_min - jitter(zone)`` (jitter from a hash of the ``entity_id``, see
  :func:`~custom_components.heatwise.engine.values.lease_jitter`). Any successful write
  restarts it (the writer sets ``lease_due_at``; this manager re-arms on every
  ``WRITE_OK`` event).
* A renewal is a normal write request (``WriteReason.LEASE`` / ``LEASE_NUDGE``) through
  the writer's single queue; the writer re-sends *E* in the zone's effective Off
  representation, so renewal continues in Off blocks, global Off, etc.
* Failure handling: after the writer gave up (its own 5 s / 30 s service retries and the
  verification retry), the renewal is retried after 30 s, 2 min, 5 min, then every
  10 min until ``last_write_ok_at + lease.timer_min`` (the lease would have lapsed). From
  ``lease.failure_issue_after`` failures in a row the Repairs issue
  ``lease_renewal_failing_<entity_id>`` and a ``lease_failing`` notice are raised; the
  issue is cleared by the next verified write. A renewal skipped because the zone is
  unavailable marks it ``dirty`` (the writer does that) and is **not** retried: the
  reconnect comparison re-arms the zone (:meth:`LeaseManager.arm_zone`).
* ``lease_config_invalid`` (ERROR) is raised while ``lease.mode`` renews and
  ``interval_min > timer_min - 20`` (:meth:`check_config`).

Coordinator wiring (wave 3)
---------------------------
1. ``lease = LeaseManager(hass, clock, runtime.data, writer, config_entry_id=...,
   notice=...)`` after the writer exists.
2. ``await lease.async_start()``: checks the config, subscribes to the writer's events
   and arms every zone that is *not* ``reconcile_pending``. Zones still pending are
   armed by the reconciler (it calls :meth:`arm_zone` after comparing them, 09 Startup
   procedure: "R reconciled -> R's timers start").
3. After a settings change call :meth:`reschedule_all` (and it re-runs the config check).
4. ``await lease.async_stop()`` on unload.

Hardware assumptions: Tado applies the room Timer to HomeKit writes (HV-02), a same-value
re-send renews it (HV-03, ``renew_same``), a different value renews it (HV-04,
``renew_nudge``). None of this is verified; the manager only implements the schedule.
"""

from __future__ import annotations

from datetime import datetime, timedelta
import logging

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_track_point_in_utc_time

from ..const import (
    DOMAIN,
    ISSUE_LEASE_CONFIG_INVALID,
    ISSUE_LEASE_RENEWAL_FAILING_PREFIX,
    LeaseMode,
    NoticeCode,
    WriteReason,
)
from ..models import StoreData
from .types import Clock
from .values import NoticeSink, compute_lease_due, lease_renews
from .writer import WriterEvent, WriterEventKind, ZoneWriterControl

_LOGGER = logging.getLogger(__name__)

__all__ = ["RETRY_DELAYS_S", "LeaseManager"]

# 09 Renewal failure: retry after 30 s, 2 min, 5 min, then every 10 min.
RETRY_DELAYS_S: tuple[float, ...] = (30.0, 120.0, 300.0, 600.0)
# 04 Repairs / 09 Constraint: interval_min <= timer_min - 20 for renewing modes.
_INTERVAL_MARGIN_MIN = 20


class LeaseManager:
    """Schedules and retries lease renewals (see the module docstring)."""

    def __init__(
        self,
        hass: HomeAssistant,
        clock: Clock,
        data: StoreData,
        writer: ZoneWriterControl,
        *,
        config_entry_id: str | None = None,
        notice: NoticeSink | None = None,
    ) -> None:
        """Store the collaborators; nothing runs until :meth:`async_start`."""
        self._hass = hass
        self._clock = clock
        self._data = data
        self._writer = writer
        self._config_entry_id = config_entry_id
        self._notice = notice
        self._timers: dict[str, CALLBACK_TYPE] = {}
        self._renewing: set[str] = set()
        self._retry_index: dict[str, int] = {}
        self._unsub: CALLBACK_TYPE | None = None

    # --- lifecycle ---------------------------------------------------------------------

    async def async_start(self) -> None:
        """Check the config, listen to the writer and arm non-pending zones."""
        self.check_config()
        if self._unsub is None:
            self._unsub = self._writer.add_listener(self._on_writer_event)
        self.reschedule_all()

    async def async_stop(self) -> None:
        """Cancel every timer and the writer subscription."""
        if self._unsub is not None:
            self._unsub()
            self._unsub = None
        for cancel in list(self._timers.values()):
            cancel()
        self._timers.clear()
        self._renewing.clear()
        self._retry_index.clear()

    # --- configuration -----------------------------------------------------------------

    def check_config(self) -> None:
        """Raise/clear ``lease_config_invalid`` (04 Repairs)."""
        lease = self._data["settings"]["lease"]
        invalid = (
            lease["mode"]
            in (
                LeaseMode.RENEW_SAME,
                LeaseMode.RENEW_NUDGE,
            )
            and lease["interval_min"] > lease["timer_min"] - _INTERVAL_MARGIN_MIN
        )
        if invalid:
            ir.async_create_issue(
                self._hass,
                DOMAIN,
                ISSUE_LEASE_CONFIG_INVALID,
                is_fixable=False,
                severity=ir.IssueSeverity.ERROR,
                translation_key=ISSUE_LEASE_CONFIG_INVALID,
                translation_placeholders={
                    "interval_min": str(lease["interval_min"]),
                    "timer_min": str(lease["timer_min"]),
                },
                config_entry_id=self._config_entry_id,
            )
        else:
            ir.async_delete_issue(self._hass, DOMAIN, ISSUE_LEASE_CONFIG_INVALID)

    def reschedule_all(self) -> None:
        """Re-arm every zone (after start or a settings change)."""
        self.check_config()
        for entity_id in list(self._timers):
            self._cancel(entity_id)
        for room in self._data["rooms"].values():
            if room["deleted_at"] is not None:
                continue
            for zone in room["zones"]:
                self.arm_zone(zone["entity_id"])

    # --- arming ------------------------------------------------------------------------

    def _cancel(self, entity_id: str) -> None:
        cancel = self._timers.pop(entity_id, None)
        if cancel is not None:
            cancel()

    def next_due(self, entity_id: str) -> datetime | None:
        """Return the zone's armed due time (None when not armed). For tests/UI."""
        zs = self._writer.zone_state(entity_id)
        if zs is None or entity_id not in self._timers:
            return None
        return zs.lease_due_at

    def arm_zone(self, entity_id: str, *, defer_overdue: bool = False) -> None:
        """(Re)arm the renewal timer of one zone; call after a zone was reconciled.

        ``defer_overdue`` (reconciler, after it created a ``reconciled`` override: 09
        "NO writes to R's zones") treats an unknown or overdue lease as fresh and arms
        the next renewal one full interval (minus jitter) from now instead of renewing
        at once.

        Unknown ``last_write_ok_at`` or an already past due time renews immediately
        (09 Startup procedure: a same-value renewal is allowed after the comparison).
        Pending (uncompared) zones and zones that are not renewed in the current mode
        are left alone (their timer, if any, is cancelled).
        """
        self._cancel(entity_id)
        zs = self._writer.zone_state(entity_id)
        settings = self._data["settings"]
        if zs is None or zs.reconcile_pending or not lease_renews(settings, zs.profile):
            return
        now = self._clock.now()
        due = compute_lease_due(zs.last_write_ok_at, settings, entity_id)
        if due is None or (defer_overdue and due <= now):
            due = (
                now
                if not defer_overdue
                else compute_lease_due(now, settings, entity_id)
            )
        if due is None:
            due = now
        zs.lease_due_at = due
        self._arm_at(entity_id, due, now)

    def _arm_at(self, entity_id: str, due: datetime, now: datetime) -> None:
        self._cancel(entity_id)

        @callback
        def _fire(_now: datetime) -> None:
            self._timers.pop(entity_id, None)
            self._renew(entity_id)

        if due <= now:
            handle = self._hass.loop.call_soon(_fire, now)
            self._timers[entity_id] = handle.cancel
        else:
            self._timers[entity_id] = async_track_point_in_utc_time(
                self._hass, _fire, due
            )

    def _renew(self, entity_id: str) -> None:
        zs = self._writer.zone_state(entity_id)
        settings = self._data["settings"]
        if zs is None or not lease_renews(settings, zs.profile):
            return
        reason = (
            WriteReason.LEASE_NUDGE
            if settings["lease"]["mode"] == LeaseMode.RENEW_NUDGE
            else WriteReason.LEASE
        )
        self._renewing.add(entity_id)
        self._writer.request_write(zs.room_id, reason, zone_entity_ids=[entity_id])

    # --- writer events -----------------------------------------------------------------

    def _on_writer_event(self, event: WriterEvent) -> None:
        entity_id = event.entity_id
        if event.kind == WriterEventKind.WRITE_OK:
            self._retry_index.pop(entity_id, None)
            self.arm_zone(entity_id)
        elif event.kind == WriterEventKind.VERIFIED:
            self._renewing.discard(entity_id)
            self._retry_index.pop(entity_id, None)
            ir.async_delete_issue(
                self._hass, DOMAIN, f"{ISSUE_LEASE_RENEWAL_FAILING_PREFIX}{entity_id}"
            )
        elif event.kind == WriterEventKind.SKIPPED_UNAVAILABLE:
            # The zone is dirty now; the reconnect comparison re-arms it. No retry loop.
            self._cancel(entity_id)
            self._renewing.discard(entity_id)
        elif event.kind == WriterEventKind.WRITE_FAILED and (
            entity_id in self._renewing
            or event.reason in (WriteReason.LEASE, WriteReason.LEASE_NUDGE)
        ):
            self._renewal_failed(event)

    def _renewal_failed(self, event: WriterEvent) -> None:
        entity_id = event.entity_id
        self._renewing.add(entity_id)
        lease = self._data["settings"]["lease"]
        if event.consecutive_failures >= int(lease["failure_issue_after"]):
            ir.async_create_issue(
                self._hass,
                DOMAIN,
                f"{ISSUE_LEASE_RENEWAL_FAILING_PREFIX}{entity_id}",
                is_fixable=False,
                severity=ir.IssueSeverity.ERROR,
                translation_key=ISSUE_LEASE_RENEWAL_FAILING_PREFIX.rstrip("_"),
                translation_placeholders={"entity_id": entity_id},
                config_entry_id=self._config_entry_id,
            )
            if self._notice is not None:
                self._notice(
                    NoticeCode.LEASE_FAILING,
                    {
                        "entity_id": entity_id,
                        "room_id": event.room_id,
                        "consecutive_failures": event.consecutive_failures,
                    },
                )
        zs = self._writer.zone_state(entity_id)
        now = self._clock.now()
        index = self._retry_index.get(entity_id, 0)
        self._retry_index[entity_id] = index + 1
        delay = RETRY_DELAYS_S[min(index, len(RETRY_DELAYS_S) - 1)]
        retry_at = now + timedelta(seconds=delay)
        if zs is not None and zs.last_write_ok_at is not None:
            lapse = zs.last_write_ok_at + timedelta(minutes=int(lease["timer_min"]))
            if retry_at > lapse:
                _LOGGER.warning(
                    "Lease of %s may have lapsed (last ok write %s); no more retries",
                    entity_id,
                    zs.last_write_ok_at,
                )
                self._cancel(entity_id)
                return
        self._arm_at(entity_id, retry_at, now)
