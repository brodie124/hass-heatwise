"""The link-only sidebar panel (``heatwise-panel``).

Spec: ``docs/04-ha-integration.md`` § Static UI serving and panel, Sidebar panel;
``docs/adr/ADR-006-bundled-pwa-and-panel.md``; design decision OQ-005 (link-only panel
is the only panel mode); ``docs/05-web-ui.md`` § Sidebar panel.

The panel is a minimal ``panel_custom`` element whose only job is an "Open Heatwise"
button linking to ``/heatwise/`` in a new tab. ``panel.js`` itself is a separate file
under ``www/`` served by ``http.py`` with ``no-cache``; it uses no ``hass`` object and
opens no connection.

Entry points
------------
``await async_register_panel(hass)``
    Call from ``async_setup_entry`` after the Store is loaded (04 Lifecycle). Registers
    ``panel_custom`` with ``frontend_url_path = "heatwise-panel"`` (never ``heatwise``:
    HA's ``IndexView`` would then hijack ``/heatwise/...``), title ``Heatwise``, icon
    ``mdi:radiator``, ``module_url = /heatwise/panel.js?v=<integration_version>`` (the
    query busts HA's and the browser's caches after an update), ``require_admin`` false
    and ``config = {"app_base": "/heatwise/"}``. Calling it twice re-registers (HA raises
    for an existing ``url_path`` otherwise), so a repeat call is harmless.
``async_remove_panel(hass)``
    Call from ``async_unload_entry`` (step 4). Safe when the panel is not registered.

HA APIs (verified against HA 2026.11 core): ``panel_custom.async_register_panel``
(coroutine), ``frontend.async_remove_panel(hass, url_path, *, warn_if_unknown=True)``
and ``frontend.async_panel_exists``.
"""

from __future__ import annotations

from typing import Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import HomeAssistant
from homeassistant.loader import async_get_integration

from .const import DOMAIN

PANEL_URL_PATH: Final = "heatwise-panel"
PANEL_WEBCOMPONENT: Final = "heatwise-panel"
PANEL_TITLE: Final = "Heatwise"
PANEL_ICON: Final = "mdi:radiator"
PANEL_MODULE_PATH: Final = "/heatwise/panel.js"
APP_BASE: Final = "/heatwise/"


async def async_register_panel(hass: HomeAssistant) -> None:
    """Register the link-only sidebar panel (04 Sidebar panel)."""
    integration = await async_get_integration(hass, DOMAIN)
    version = str(integration.version)
    # Re-registering an existing url_path raises; replace it so the ?v= stays current.
    if frontend.async_panel_exists(hass, PANEL_URL_PATH):
        frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_WEBCOMPONENT,
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=f"{PANEL_MODULE_PATH}?v={version}",
        require_admin=False,
        config={"app_base": APP_BASE},
    )


def async_remove_panel(hass: HomeAssistant) -> None:
    """Remove the sidebar panel; no-op if it is not registered."""
    frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
