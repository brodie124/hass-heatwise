"""Tests for ``http.py``: version endpoint, static UI paths, SPA shell, security headers.

Spec: docs/04 § API version endpoint, § Static UI serving and panel; docs/05 SW-01,
SW-04; docs/11 § UI cache updates. Requirements: FR-817, NFR-013, NFR-513.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
import pytest

from custom_components.heatwise.const import API_VERSION, MIN_CLIENT_API_VERSION
from custom_components.heatwise.http import (
    CONTENT_SECURITY_POLICY,
    async_register_http,
)

MANIFEST = Path(__file__).parent.parent / "custom_components/heatwise/manifest.json"
INDEX_HTML = "<!doctype html><html><body><app-root></app-root></body></html>"


@pytest.fixture
def www(tmp_path: Path) -> Path:
    """A built-UI fixture: index, sw, manifest, panel, hashed asset, icon."""
    root = tmp_path / "www"
    (root / "assets").mkdir(parents=True)
    (root / "icons").mkdir()
    (root / "index.html").write_text(INDEX_HTML)
    (root / "sw.js").write_text("self.addEventListener('install', () => {});")
    (root / "manifest.webmanifest").write_text('{"name": "Heatwise"}')
    (root / "panel.js").write_text("customElements.define('heatwise-panel', class {});")
    (root / "assets" / "main-ABC123.js").write_text("console.log(1);")
    (root / "icons" / "icon-192.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    return root


@pytest.fixture
async def client(hass: HomeAssistant, hass_client_no_auth: Any, www: Path) -> Any:
    """An unauthenticated client against HA's HTTP app with Heatwise registered."""
    assert await async_setup_component(hass, "http", {})
    await async_register_http(hass, www_dir=www)
    return await hass_client_no_auth()


async def test_version_body_headers_no_auth(client: Any) -> None:
    """FR-817, NFR-013: unauthenticated, exactly three fields, ``no-store``."""
    manifest_version = json.loads(MANIFEST.read_text())["version"]
    resp = await client.get("/api/heatwise/version")
    assert resp.status == 200
    assert resp.headers["Content-Type"].startswith("application/json")
    assert resp.headers["Cache-Control"] == "no-store"
    assert await resp.json() == {
        "integration_version": manifest_version,
        "api_version": API_VERSION,
        "min_client_api_version": MIN_CLIENT_API_VERSION,
    }


@pytest.mark.parametrize("query", ["?client_api_version=99", "?client_api_version=x"])
async def test_version_ignores_client_api_version(client: Any, query: str) -> None:
    """04: the response never depends on ``client_api_version``; bad values are ignored."""
    plain = await (await client.get("/api/heatwise/version")).json()
    resp = await client.get(f"/api/heatwise/version{query}")
    assert resp.status == 200
    assert await resp.json() == plain


async def test_version_has_no_cors(client: Any) -> None:
    """04: ``cors_allowed = False``: no CORS header for a foreign origin."""
    resp = await client.get(
        "/api/heatwise/version", headers={"Origin": "https://evil.example"}
    )
    assert "Access-Control-Allow-Origin" not in resp.headers


async def test_shell_root_serves_index_with_security_headers(client: Any) -> None:
    """04: ``/heatwise/`` is the shell, ``no-cache``, CSP + nosniff + referrer policy."""
    resp = await client.get("/heatwise/")
    assert resp.status == 200
    assert resp.headers["Content-Type"].startswith("text/html")
    assert resp.headers["Cache-Control"] == "no-cache"
    assert resp.headers["Content-Security-Policy"] == CONTENT_SECURITY_POLICY
    assert resp.headers["X-Content-Type-Options"] == "nosniff"
    # The view sets ``same-origin`` (04), but HA's own headers middleware overwrites the
    # header on every response with the stricter ``no-referrer`` (verified, HA 2026.11
    # components/http/headers.py), so the effective value is HA's.
    assert resp.headers["Referrer-Policy"] == "no-referrer"
    assert await resp.text() == INDEX_HTML


def test_csp_matches_04() -> None:
    """NFR-513: strict CSP, no inline scripts, connect-src as listed in 04."""
    assert "default-src 'self'" in CONTENT_SECURITY_POLICY
    assert "connect-src 'self' wss: https:" in CONTENT_SECURITY_POLICY
    script_src = next(
        d for d in CONTENT_SECURITY_POLICY.split("; ") if d.startswith("script-src")
    )
    assert script_src == "script-src 'self'"  # no 'unsafe-inline' for scripts


@pytest.mark.parametrize(
    "path",
    [
        "/heatwise/room/0a1b2c3d-1111-4222-8333-444455556666",
        "/heatwise/settings/general",
        "/heatwise/index.html",
        "/heatwise/some/deep/link",
    ],
)
async def test_spa_fallback_for_deep_links(client: Any, path: str) -> None:
    """04: every non-static path returns ``index.html`` (05 Navigation)."""
    resp = await client.get(path)
    assert resp.status == 200
    assert await resp.text() == INDEX_HTML
    assert resp.headers["Cache-Control"] == "no-cache"
    assert "Content-Security-Policy" in resp.headers


async def test_heatwise_redirects_to_slash(client: Any) -> None:
    """04: ``/heatwise`` redirects (301) to ``/heatwise/``, keeping the query."""
    resp = await client.get("/heatwise", allow_redirects=False)
    assert resp.status == 301
    assert resp.headers["Location"] == "/heatwise/"
    resp = await client.get("/heatwise?x=1", allow_redirects=False)
    assert resp.headers["Location"] == "/heatwise/?x=1"


@pytest.mark.parametrize(
    ("path", "content_type", "body"),
    [
        ("/heatwise/sw.js", "text/javascript", "self.addEventListener"),
        ("/heatwise/manifest.webmanifest", "application/manifest+json", "Heatwise"),
        ("/heatwise/panel.js", "text/javascript", "heatwise-panel"),
    ],
)
async def test_special_files_no_cache(
    client: Any, path: str, content_type: str, body: str
) -> None:
    """SW-01, 04: sw.js, manifest and panel.js are served with ``no-cache``."""
    resp = await client.get(path)
    assert resp.status == 200
    assert resp.headers["Content-Type"].startswith(content_type)
    assert resp.headers["Cache-Control"] == "no-cache"
    assert resp.headers["X-Content-Type-Options"] == "nosniff"
    assert body in await resp.text()


async def test_assets_are_cached_long(client: Any) -> None:
    """04: hashed assets get ``public, max-age=2678400`` (31 days) from HA's static path."""
    resp = await client.get("/heatwise/assets/main-ABC123.js")
    assert resp.status == 200
    assert resp.headers["Cache-Control"] == "public, max-age=2678400"
    assert "javascript" in resp.headers["Content-Type"]


async def test_icons_have_no_cache_control(client: Any) -> None:
    """04: icons have no ``Cache-Control`` (aiohttp still sends validators)."""
    resp = await client.get("/heatwise/icons/icon-192.png")
    assert resp.status == 200
    assert "Cache-Control" not in resp.headers
    assert resp.headers["Content-Type"] == "image/png"
    assert "ETag" in resp.headers or "Last-Modified" in resp.headers


@pytest.mark.parametrize(
    "path", ["/heatwise/assets/missing.js", "/heatwise/icons/missing.png"]
)
async def test_missing_static_files_are_404_not_the_shell(
    client: Any, path: str
) -> None:
    """04: a missing file below assets/ or icons/ is 404, never ``index.html``."""
    resp = await client.get(path)
    assert resp.status == 404
    assert INDEX_HTML not in await resp.text()


async def test_register_is_idempotent(hass: HomeAssistant, www: Path) -> None:
    """04 Lifecycle: registering twice does not raise and registers nothing twice."""
    assert await async_setup_component(hass, "http", {})
    await async_register_http(hass, www_dir=www)
    routes = len(hass.http.app.router.resources())
    await async_register_http(hass, www_dir=www)
    assert len(hass.http.app.router.resources()) == routes


async def test_missing_www_does_not_crash(
    hass: HomeAssistant, hass_client_no_auth: Any, tmp_path: Path
) -> None:
    """The shell answers 503 (placeholder), files 404; the version endpoint still works."""
    assert await async_setup_component(hass, "http", {})
    await async_register_http(hass, www_dir=tmp_path / "does-not-exist")
    client = await hass_client_no_auth()

    resp = await client.get("/heatwise/")
    assert resp.status == 503
    assert resp.headers["Cache-Control"] == "no-store"
    assert "not installed" in await resp.text()

    deep = await client.get("/heatwise/room/abc")
    assert deep.status == 503
    assert (await client.get("/heatwise/sw.js")).status == 404
    assert (await client.get("/heatwise/assets/main.js")).status == 404
    assert (await client.get("/api/heatwise/version")).status == 200


async def test_static_paths_registered_later(
    hass: HomeAssistant, hass_client_no_auth: Any, www: Path, tmp_path: Path
) -> None:
    """A second call registers static directories that appeared after the first."""
    root = tmp_path / "late"
    root.mkdir()
    (root / "index.html").write_text(INDEX_HTML)
    assert await async_setup_component(hass, "http", {})
    await async_register_http(hass, www_dir=root)
    client = await hass_client_no_auth()
    assert (await client.get("/heatwise/assets/late.js")).status == 404

    (root / "assets").mkdir()
    (root / "assets" / "late.js").write_text("1")
    await async_register_http(hass, www_dir=root)
    resp = await client.get("/heatwise/assets/late.js")
    assert resp.status == 200
    assert resp.headers["Cache-Control"] == "public, max-age=2678400"
