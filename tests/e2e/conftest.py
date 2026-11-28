"""End-to-end fixtures: the real integration behind HA's real WebSocket API.

``start(**setup_kwargs)`` sets up ``http`` + ``websocket_api`` and the integration around
simulated zones (``tests.harness.coordinator.async_setup_running``: Monday 2026-11-23 10:00
Europe/Amsterdam, schedule ``00:00 17 | 06:30 20 | 10:15 21 | 18:00 18``, 10 s settle and
debounce, no write spacing) and returns an :class:`E2E` with an admin and a regular-user
WebSocket client. Time moves only through ``E2E.env.advance`` (frozen clock, no sleeps).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import contextlib
from dataclasses import dataclass, field
from typing import Any

from aiohttp.client_exceptions import ClientConnectionResetError
from homeassistant.setup import async_setup_component
import pytest

from tests.harness import SimHeating
from tests.harness.coordinator import RunningEnv, async_setup_running

CLIENT_ID = "https://example.com/app"


class Client:
    """A WebSocket client with sequential calls; pushed events are collected."""

    def __init__(self, ws: Any, connect: Callable[[], Awaitable[Any]]) -> None:
        """Wrap a ``hass_ws_client`` connection; ``connect`` opens a new one.

        Jumping the frozen clock by hours outlives the server's WebSocket heartbeat, so a
        closed connection is re-opened transparently (journeys that need a live
        subscription keep the time steps short).
        """
        self.ws = ws
        self.connect = connect
        self.events: list[dict[str, Any]] = []

    async def call(self, command: str, **params: Any) -> dict[str, Any]:
        """Send one command and return its result message (events are buffered)."""
        try:
            if self.ws.closed:
                raise ClientConnectionResetError
            await self.ws.send_json_auto_id({"type": command, **params})
        except ClientConnectionResetError:
            with contextlib.suppress(Exception):
                await self.ws.close()
            self.ws = await self.connect()
            await self.ws.send_json_auto_id({"type": command, **params})
        while True:
            message = await self.ws.receive_json()
            if message["type"] == "event":
                self.events.append(message["event"])
            else:
                return message

    async def ok(self, command: str, **params: Any) -> Any:
        """Return ``result`` of a command that must succeed."""
        response = await self.call(command, **params)
        assert response["success"], response
        return response["result"]

    async def err(self, command: str, **params: Any) -> dict[str, Any]:
        """Return ``error`` of a command that must fail."""
        response = await self.call(command, **params)
        assert not response["success"], response
        return response["error"]

    async def sync(self) -> list[dict[str, Any]]:
        """Round-trip once and return (and clear) the events received so far."""
        await self.ok("heatwise/info")
        events, self.events = self.events, []
        return events


@dataclass
class E2E:
    """A running integration plus its WebSocket clients."""

    env: RunningEnv
    admin: Client
    user: Client
    hass: Any
    extra: list[Client] = field(default_factory=list)

    async def state(self) -> dict[str, Any]:
        """Return the snapshot (``heatwise/state/get``)."""
        return await self.admin.ok("heatwise/state/get")

    async def room(self, name: str = "Living room") -> dict[str, Any]:
        """Return a room's ``RoomState`` from the snapshot."""
        return next(r for r in (await self.state())["rooms"] if r["name"] == name)

    async def settings(self, *, error: bool = False, **groups: Any) -> Any:
        """Call ``heatwise/settings/set``; the harness's 0 ms write spacing is outside the
        Store's valid range, so it is set to the minimum around the (whole-object)
        validation and back to 0 afterwards."""
        writes = self.env.data["settings"]["writes"]
        writes["spacing_ms"] = 100
        try:
            if error:
                return await self.admin.err("heatwise/settings/set", **groups)
            return await self.admin.ok("heatwise/settings/set", **groups)
        finally:
            writes["spacing_ms"] = 0

    def rid(self, name: str = "Living room") -> str:
        """Return a seeded room's id."""
        return self.env.room_id(name)


async def _client(hass: Any, hass_ws_client: Any, user_id: str) -> Client:
    user = await hass.auth.async_get_user(user_id)
    refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)

    async def connect() -> Any:
        # a fresh token each time: the frozen clock may have moved past the old one
        return await hass_ws_client(hass, hass.auth.async_create_access_token(refresh))

    return Client(await connect(), connect)


@pytest.fixture
def start(
    hass: Any, hass_storage: Any, sim: SimHeating, freezer: Any, hass_ws_client: Any
) -> Callable[..., Awaitable[E2E]]:
    """Return ``await start(**kwargs)`` (kwargs go to ``async_setup_running``)."""

    async def _start(**kwargs: Any) -> E2E:
        assert await async_setup_component(hass, "http", {})
        assert await async_setup_component(hass, "websocket_api", {})
        env = await async_setup_running(hass, hass_storage, sim, freezer, **kwargs)
        await env.advance(seconds=5)
        return E2E(
            env=env,
            admin=await _client(hass, hass_ws_client, env.admin.id),
            user=await _client(hass, hass_ws_client, env.user.id),
            hass=hass,
        )

    return _start
