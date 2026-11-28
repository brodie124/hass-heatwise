"""Tests for ``panel.py``: the link-only sidebar panel.

Spec: docs/04 § Sidebar panel, ADR-006, OQ-005. Requirements: FR-509 (link-only panel at
`heatwise-panel`), NFR-511, OOS-23 (no embedded mode). The contract is
04's parameter table.
"""

from __future__ import annotations

import json
from pathlib import Path

from homeassistant.components import frontend
from homeassistant.core import HomeAssistant

from custom_components.heatwise.panel import (
    PANEL_URL_PATH,
    async_register_panel,
    async_remove_panel,
)

MANIFEST = Path(__file__).parent.parent / "custom_components/heatwise/manifest.json"


async def test_register_panel_matches_04_table(hass: HomeAssistant) -> None:
    """04 Sidebar panel: url_path, title, icon, module_url with ?v=, config."""
    await async_register_panel(hass)
    assert frontend.async_panel_exists(hass, "heatwise-panel")
    assert PANEL_URL_PATH == "heatwise-panel"  # never ``heatwise`` (IndexView hijack)

    panel = hass.data[frontend.DATA_PANELS]["heatwise-panel"]
    version = json.loads(MANIFEST.read_text())["version"]
    assert panel.component_name == "custom"
    assert panel.sidebar_title == "Heatwise"
    assert panel.sidebar_icon == "mdi:radiator"
    assert panel.require_admin is False
    assert panel.config["app_base"] == "/heatwise/"
    custom = panel.config["_panel_custom"]
    assert custom["name"] == "heatwise-panel"
    assert custom["module_url"] == f"/heatwise/panel.js?v={version}"
    assert custom["embed_iframe"] is False  # link-only: never framed (ADR-006)


async def test_remove_panel(hass: HomeAssistant) -> None:
    """04 Lifecycle: removed on unload; removing twice is harmless."""
    await async_register_panel(hass)
    async_remove_panel(hass)
    assert not frontend.async_panel_exists(hass, "heatwise-panel")
    async_remove_panel(hass)  # not registered: no error


async def test_register_twice_replaces(hass: HomeAssistant) -> None:
    """HA raises on a duplicate url_path; ours re-registers instead."""
    await async_register_panel(hass)
    await async_register_panel(hass)
    assert frontend.async_panel_exists(hass, "heatwise-panel")
