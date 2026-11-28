"""Config flow: ``user`` intro step, optional ``import_areas`` step, single entry.

Spec: ``docs/04-ha-integration.md`` § Config flow (Principles, Steps, Candidate
discovery, What is stored where) and the design decision "Area handling" (2026-11-22).
Requirements: FR-005 (``single_instance_allowed``: the manifest's ``single_config_entry``
makes HA abort a second flow), FR-006 (at most two steps), FR-007 (one suggested room per
area, all pre-selected), FR-008 (pre-filled zones and sensors, effective area), FR-016
(prerequisite, device-name labels and hint), FR-011 / NFR-003 (no options flow, no data
other than the one-time ``import_area_ids`` in ``entry.data``), NFR-002 (config flow only).

Steps
-----
``user``
    Always shown. Describes Heatwise, the "one HA area per heating room" prerequisite and
    links the Tado settings checklist (translation placeholder ``tado_checklist_url``).
    On Submit the candidate areas are discovered (``discovery.async_discover``, effective
    area ids): with at least one candidate area the flow continues to ``import_areas``,
    otherwise the entry is created with ``data = {}``.
``import_areas``
    A multi-select with one option per candidate area, **all pre-selected**; each option
    label is the area name, the device names of its thermostats and the sensor counts
    (``AreaCandidate.label``). Deselecting everything is allowed. Eligible climate
    entities without an area are not offered here; the step says how many exist and that
    the app offers them as new rooms after setup (FR-124). Submit creates the entry with
    ``data = {"import_area_ids": [...]}`` (the key is present, possibly empty, exactly
    when this step was shown: ``async_setup_entry`` uses it to tell "deselected" from
    "never offered").

The flow never writes the Store (it cannot safely, the entry does not exist yet): the
import happens in ``async_setup_entry`` (``__init__.py``) using the registry state at that
time, then ``import_area_ids`` is cleared. There is no reconfigure, reauth or options
step (OQ-020).
"""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.helpers import config_validation as cv
import probatio

from . import discovery
from .const import (
    CONF_IMPORT_AREA_IDS,
    DOMAIN,
    ENTRY_MINOR_VERSION,
    ENTRY_VERSION,
    NAME,
    TADO_CHECKLIST_URL,
)

STEP_USER = "user"
STEP_IMPORT_AREAS = "import_areas"


class HeatwiseConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the Heatwise config flow."""

    VERSION = ENTRY_VERSION
    MINOR_VERSION = ENTRY_MINOR_VERSION

    def __init__(self) -> None:
        """Create the flow (the candidates are discovered when ``user`` is submitted)."""
        self._areas: list[discovery.AreaCandidate] = []
        self._no_area_count = 0

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Show the intro; on submit go to ``import_areas`` or create the entry.

        The description (04 Steps, ``user``) carries the one-area-per-room prerequisite
        and the Tado settings checklist link (translations).
        """
        if user_input is None:
            return self.async_show_form(
                step_id=STEP_USER,
                description_placeholders={"tado_checklist_url": TADO_CHECKLIST_URL},
            )
        found = discovery.async_discover(self.hass, {})
        self._areas = found.areas
        self._no_area_count = len(found.no_area)
        if self._areas:
            return await self.async_step_import_areas()
        return self._async_finish(import_area_ids=None)

    async def async_step_import_areas(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Offer one suggested room per candidate area, all pre-selected (FR-007)."""
        if user_input is not None:
            return self._async_finish(
                import_area_ids=list(user_input[CONF_IMPORT_AREA_IDS])
            )
        labels = {area.area_id: area.label for area in self._areas}
        schema = probatio.Schema(
            {
                probatio.Required(
                    CONF_IMPORT_AREA_IDS, default=list(labels)
                ): cv.multi_select(labels)
            }
        )
        return self.async_show_form(
            step_id=STEP_IMPORT_AREAS,
            data_schema=schema,
            description_placeholders={"no_area_note": self._no_area_note()},
        )

    def _no_area_note(self) -> str:
        """Return the "N thermostats have no area" sentence, or ``""`` when there are none."""
        count = self._no_area_count
        if count == 0:
            return ""
        subject = "thermostat has" if count == 1 else "thermostats have"
        return (
            f"\n\n{count} {subject} no area. The Heatwise app will offer "
            f"{'it' if count == 1 else 'them'} as new rooms after setup."
        )

    @staticmethod
    def _async_finish_data(import_area_ids: list[str] | None) -> dict[str, Any]:
        """Return the entry ``data``: the transient import key only when it was offered."""
        if import_area_ids is None:
            return {}
        return {CONF_IMPORT_AREA_IDS: import_area_ids}

    def _async_finish(self, import_area_ids: list[str] | None) -> ConfigFlowResult:
        """Create the entry (``entry.title`` "Heatwise", ``options`` always ``{}``)."""
        return self.async_create_entry(
            title=NAME, data=self._async_finish_data(import_area_ids)
        )
