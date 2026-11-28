"""Shared fixtures for the Heatwise tests (see ``tests/harness`` for the API)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockConfigEntry

from tests.harness import (
    FakeClock,
    SimHeating,
    async_setup_heatwise,
    stub_heatwise_dependencies,
)


@pytest.fixture
def hass_config_dir(hass_tmp_config_dir: str) -> str:
    """Use a per-test temporary config directory (real ``.storage`` file tests)."""
    return hass_tmp_config_dir


@pytest.fixture
def clock() -> FakeClock:
    """Return a :class:`FakeClock` (Europe/Amsterdam, 2026-11-22 12:00 UTC)."""
    return FakeClock()


@pytest.fixture
async def sim(hass: HomeAssistant) -> SimHeating:
    """Return the simulated-heating hub with its integration set up."""
    return await SimHeating(hass).async_setup()


@pytest.fixture
def setup_heatwise(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> Callable[..., Awaitable[MockConfigEntry]]:
    """Return ``await setup_heatwise(data=None, entry=None)`` bound to this test."""
    stub_heatwise_dependencies(hass)

    async def _setup(
        *, data: Any = None, entry: MockConfigEntry | None = None
    ) -> MockConfigEntry:
        return await async_setup_heatwise(
            hass, hass_storage=hass_storage, data=data, entry=entry
        )

    return _setup


@pytest.fixture
async def heatwise_entry(
    setup_heatwise: Callable[..., Awaitable[MockConfigEntry]],
) -> MockConfigEntry:
    """Return a set-up Heatwise entry with a freshly seeded Store."""
    return await setup_heatwise()
