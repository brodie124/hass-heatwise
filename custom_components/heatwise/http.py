"""HTTP surface: version endpoint, static UI paths and the SPA shell view.

Spec: ``docs/04-ha-integration.md`` § API version endpoint and § Static UI serving and
panel; ``docs/11-updates-and-versioning.md`` § API compatibility handshake and § UI cache
updates; ``docs/05-web-ui.md`` SW-01 (``sw.js``, ``index.html`` and the manifest are
served without long-lived caching) and SW-04 (``/api/*``, ``/auth/*``, ``/.well-known/*``
are never the UI's).

Entry point
-----------
``await async_register_http(hass)``: call it once from ``async_setup`` (04 Lifecycle,
``async_setup`` step 2). It is idempotent and safe to call again (for example after the
UI was built into ``www/`` while HA was already running; only the still-missing static
paths are then registered). HA has no API to remove views, routes or static paths
(04 Static paths and the SPA shell), so nothing is unregistered on unload and the shell
keeps serving the UI, which then shows its NotSetUp state.

What is registered
------------------
``GET /api/heatwise/version`` (:class:`HeatwiseVersionView`)
    ``requires_auth = False``, ``cors_allowed = False``; ``200`` with
    ``Cache-Control: no-store`` and exactly
    ``{"integration_version", "api_version", "min_client_api_version"}`` (FR-817,
    NFR-013). ``integration_version`` is the manifest version. The optional
    ``client_api_version`` query parameter is informational (logged at debug level when it
    is an integer) and never changes the response. Registered even when no entry is
    loaded, and independent of ``www/``.
``/heatwise/assets`` and ``/heatwise/icons``
    ``StaticPathConfig`` for ``www/assets`` (``cache_headers=True``: 31 days, the names are
    content-hashed) and ``www/icons`` (``cache_headers=False``). Registered only for
    directories that exist when called.
``/heatwise``, ``/heatwise/``, ``/heatwise/{path:.*}`` (:class:`HeatwiseShellView`)
    ``/heatwise`` redirects (301) to ``/heatwise/``. ``sw.js``, ``manifest.webmanifest`` and
    ``panel.js`` are served from ``www/`` with their content types and
    ``Cache-Control: no-cache``; every other path returns ``index.html`` (SPA deep
    links) with ``no-cache`` plus the security headers. Paths below ``assets/`` and
    ``icons/`` never return the shell: they are 404 (HA's static resources answer first
    when the directory existed at registration).

If ``www/`` (or ``index.html``) is missing, the shell answers ``503`` with a short HTML
placeholder (``no-store``) instead of crashing; the version endpoint keeps working.

HA APIs used (verified against HA 2026.11 core): ``HomeAssistantView`` and
``StaticPathConfig`` from ``homeassistant.components.http``,
``hass.http.register_view`` and ``hass.http.async_register_static_paths`` (a missing
directory registers nothing, so the existence check happens first).
"""

from __future__ import annotations

from http import HTTPStatus
import logging
from pathlib import Path
from typing import Any, Final

from aiohttp import web
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.core import HomeAssistant
from homeassistant.loader import async_get_integration

from .const import API_VERSION, DOMAIN, MIN_CLIENT_API_VERSION

_LOGGER = logging.getLogger(__name__)

# Paths (04 Static paths and the SPA shell).
URL_VERSION: Final = "/api/heatwise/version"
URL_BASE: Final = "/heatwise"
URL_BASE_SLASH: Final = "/heatwise/"
URL_ASSETS: Final = "/heatwise/assets"
URL_ICONS: Final = "/heatwise/icons"
PARAM_CLIENT_API_VERSION: Final = "client_api_version"

# ``hass.data`` guard keys (once per process).
DATA_HTTP_VIEWS: Final = f"{DOMAIN}_http_views"
DATA_HTTP_STATIC: Final = f"{DOMAIN}_http_static"

# 04: 31 days for hashed assets is HA's ``cache_headers=True`` value; documented here.
CACHE_NO_STORE: Final = "no-store"
CACHE_NO_CACHE: Final = "no-cache"

# The three files the shell view serves besides ``index.html``: published path ->
# content type (05 SW-01; ``.webmanifest`` is not in every mime table).
SPECIAL_FILES: Final[dict[str, str]] = {
    "sw.js": "text/javascript; charset=utf-8",
    "manifest.webmanifest": "application/manifest+json",
    "panel.js": "text/javascript; charset=utf-8",
}
INDEX_FILE: Final = "index.html"
INDEX_CONTENT_TYPE: Final = "text/html; charset=utf-8"

# 04 Static paths and the SPA shell, security headers for ``index.html``: strict CSP
# (no inline scripts), nosniff, same-origin referrer. ``connect-src`` is the HA origin
# plus ``wss:``/``https:`` as 04 lists it. Additions beyond 04's literal text, all
# needed by or tightening the Angular app: ``style-src 'unsafe-inline'`` (Angular
# component styles; 05 TC-05 / ADR-020 name this as the alternative to a nonce),
# ``img-src data:`` (inline SVG data URIs), ``object-src 'none'`` and ``base-uri``.
CONTENT_SECURITY_POLICY: Final = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "connect-src 'self' wss: https:; "
    "object-src 'none'; "
    "base-uri 'self'"
)
SECURITY_HEADERS: Final[dict[str, str]] = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
}

PLACEHOLDER_HTML: Final = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    "<title>Heatwise</title></head><body><h1>Heatwise</h1>"
    "<p>The Heatwise web app is not installed in this copy of the integration "
    "(the <code>www/</code> folder is missing). Reinstall the integration from a "
    "release, or build the UI with <code>node scripts/build-ui.mjs</code>.</p>"
    "</body></html>"
)


def default_www_dir() -> Path:
    """Return ``custom_components/heatwise/www`` (the built UI, never committed)."""
    return Path(__file__).parent / "www"


class HeatwiseVersionView(HomeAssistantView):
    """``GET /api/heatwise/version`` (04 API version endpoint; FR-817, NFR-013)."""

    url = URL_VERSION
    name = "api:heatwise:version"
    requires_auth = False
    cors_allowed = False

    def __init__(self, integration_version: str) -> None:
        """Create the view; ``integration_version`` comes from the manifest."""
        self._body: dict[str, Any] = {
            "integration_version": integration_version,
            "api_version": API_VERSION,
            "min_client_api_version": MIN_CLIENT_API_VERSION,
        }

    async def get(self, request: web.Request) -> web.Response:
        """Return the version numbers; the response never depends on the query."""
        raw = request.query.get(PARAM_CLIENT_API_VERSION)
        if raw is not None:
            try:
                _LOGGER.debug("Version check from client API version %d", int(raw))
            except ValueError:
                pass  # invalid values are ignored (04)
        return self.json(self._body, headers={"Cache-Control": CACHE_NO_STORE})


class HeatwiseShellView(HomeAssistantView):
    """The SPA shell and the three no-cache files (04 Static paths and the SPA shell)."""

    url = URL_BASE
    extra_urls = [f"{URL_BASE}/{{path:.*}}"]
    name = "heatwise:shell"
    requires_auth = False  # static UI bundle, no secrets (04)
    cors_allowed = False

    def __init__(self, hass: HomeAssistant, www_dir: Path) -> None:
        """Create the view serving files from ``www_dir``."""
        self._hass = hass
        self._www = www_dir

    async def get(self, request: web.Request, path: str = "") -> web.StreamResponse:
        """Serve ``sw.js``/manifest/``panel.js``, 404 for assets, else ``index.html``."""
        if request.path == URL_BASE:
            location = URL_BASE_SLASH
            if request.query_string:
                location = f"{location}?{request.query_string}"
            return web.HTTPMovedPermanently(
                location=location, headers={"Cache-Control": CACHE_NO_CACHE}
            )

        # Stray requests below the static directories are never the shell (04); HA's
        # static resources answer these first when the directory existed at startup.
        first = path.split("/", 1)[0]
        if first in ("assets", "icons"):
            return web.Response(
                status=HTTPStatus.NOT_FOUND,
                headers={"Cache-Control": CACHE_NO_CACHE},
            )

        if path in SPECIAL_FILES:
            return await self._file_response(
                request,
                path,
                SPECIAL_FILES[path],
                {"X-Content-Type-Options": "nosniff"},
            )
        return await self._file_response(
            request, INDEX_FILE, INDEX_CONTENT_TYPE, SECURITY_HEADERS
        )

    async def _file_response(
        self,
        request: web.Request,
        name: str,
        content_type: str,
        extra_headers: dict[str, str],
    ) -> web.StreamResponse:
        """Return ``www/<name>`` with ``no-cache``, or a 503 / 404 if it is missing."""
        file_path = self._www / name
        exists = await self._hass.async_add_executor_job(file_path.is_file)
        if not exists:
            if name == INDEX_FILE:
                _LOGGER.warning("Heatwise UI file %s is missing", file_path)
                return web.Response(
                    status=HTTPStatus.SERVICE_UNAVAILABLE,
                    text=PLACEHOLDER_HTML,
                    content_type="text/html",
                    charset="utf-8",
                    headers={
                        "Cache-Control": CACHE_NO_STORE,
                        **SECURITY_HEADERS,
                    },
                )
            return web.Response(
                status=HTTPStatus.NOT_FOUND,
                headers={"Cache-Control": CACHE_NO_STORE},
            )
        response = web.FileResponse(
            file_path,
            headers={"Cache-Control": CACHE_NO_CACHE, **extra_headers},
        )
        response.headers["Content-Type"] = content_type
        return response


async def async_register_http(
    hass: HomeAssistant, *, www_dir: Path | None = None
) -> None:
    """Register the version view, the static paths and the shell view (idempotent).

    Call from ``async_setup``. ``www_dir`` defaults to the integration's ``www/``
    folder; tests pass a fixture directory. A second call registers only what is
    still missing (static paths whose directory did not exist before).
    """
    www = www_dir or default_www_dir()

    views: set[str] = hass.data.setdefault(DATA_HTTP_VIEWS, set())
    if "version" not in views:
        integration = await async_get_integration(hass, DOMAIN)
        hass.http.register_view(HeatwiseVersionView(str(integration.version)))
        views.add("version")
    if "shell" not in views:
        hass.http.register_view(HeatwiseShellView(hass, www))
        views.add("shell")

    registered: set[str] = hass.data.setdefault(DATA_HTTP_STATIC, set())
    wanted = (
        (URL_ASSETS, www / "assets", True),  # content-hashed: 31 days (04)
        (URL_ICONS, www / "icons", False),
    )
    configs: list[StaticPathConfig] = []
    for url_path, directory, cache_headers in wanted:
        if url_path in registered:
            continue
        if await hass.async_add_executor_job(directory.is_dir):
            configs.append(StaticPathConfig(url_path, str(directory), cache_headers))
            registered.add(url_path)
        else:
            _LOGGER.debug(
                "Static directory %s does not exist; not registered", directory
            )
    if configs:
        await hass.http.async_register_static_paths(configs)
