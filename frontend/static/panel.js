/*
 * Heatwise sidebar panel: a link-only custom element (docs/04-ha-integration.md § Sidebar
 * panel, docs/05-web-ui.md § Sidebar panel (link-only), ADR-006, ADR-020, OQ-005).
 *
 * Registered by the integration with panel_custom (webcomponent_name "heatwise-panel",
 * module_url /heatwise/panel.js?v=<integration_version>). It shows one short explanation and
 * one "Open Heatwise" link that opens /heatwise/ in a new tab. It never embeds the app, never
 * touches `hass`, a WebSocket or a token, registers no service worker, stores nothing and uses
 * no Home Assistant components or theme variables (TC-01). Text only: no innerHTML.
 */
(() => {
  'use strict';

  const TAG = 'heatwise-panel';
  const DEFAULT_APP_BASE = '/heatwise/';

  const STYLES = `
    :host {
      --hw-bg: #F7F5F2;
      --hw-ink: #1F1B16;
      --hw-muted: #5E5850;
      --hw-accent: #C2410C;
      --hw-accent-ink: #FFFFFF;
      --hw-focus: #1F1B16;
      display: block;
      box-sizing: border-box;
      min-height: 100%;
      padding: 24px 16px;
      background: var(--hw-bg);
      color: var(--hw-ink);
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --hw-bg: #17140F;
        --hw-ink: #F4EFE8;
        --hw-muted: #B8B0A4;
        --hw-accent: #FB923C;
        --hw-accent-ink: #1A1208;
        --hw-focus: #F4EFE8;
      }
    }
    .wrap {
      box-sizing: border-box;
      max-width: 420px;
      margin: 8vh auto 0;
      padding: 32px 24px;
      border-radius: 28px;
      text-align: center;
    }
    .glyph {
      width: 72px;
      height: 72px;
      color: var(--hw-accent);
    }
    h1 {
      margin: 16px 0 8px;
      font-size: 1.75rem;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0 0 28px;
      font-size: 1rem;
      line-height: 1.5;
      color: var(--hw-muted);
    }
    a.open {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      min-width: 220px;
      min-height: 52px;
      padding: 0 28px;
      border-radius: 26px;
      background: var(--hw-accent);
      color: var(--hw-accent-ink);
      font-size: 1.0625rem;
      font-weight: 600;
      text-decoration: none;
      transition: transform 120ms ease;
    }
    a.open:hover { transform: translateY(-1px); }
    a.open:focus-visible { outline: 3px solid var(--hw-focus); outline-offset: 3px; }
    @media (prefers-reduced-motion: reduce) {
      a.open { transition: none; }
      a.open:hover { transform: none; }
    }
  `;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Same flame as icons/icon.svg (unit space 0..100).
  const FLAME_PATH =
    'M50 8C50 8 80 34 80 60C80 78 66 92 50 92C34 92 20 78 20 60C20 48 27 40 33 34' +
    'C35 42 40 46 44 46C44 30 46 18 50 8Z';
  const FLAME_INNER_PATH =
    'M50 52C58 62 64 68 64 76C64 84 58 88 50 88C42 88 36 84 36 76C36 68 44 62 50 52Z';

  /** Only same-origin paths under /heatwise/ are accepted from the panel config. */
  function resolveAppBase(config) {
    const candidate = config && typeof config.app_base === 'string' ? config.app_base : '';
    return /^\/heatwise\/[A-Za-z0-9._~\/-]*$/.test(candidate) ? candidate : DEFAULT_APP_BASE;
  }

  function createGlyph() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'glyph');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const outer = document.createElementNS(SVG_NS, 'path');
    outer.setAttribute('d', FLAME_PATH);
    outer.setAttribute('fill', 'currentColor');
    const inner = document.createElementNS(SVG_NS, 'path');
    inner.setAttribute('d', FLAME_INNER_PATH);
    inner.setAttribute('fill', 'var(--hw-bg)');
    svg.append(outer, inner);
    return svg;
  }

  class HeatwisePanel extends HTMLElement {
    constructor() {
      super();
      this._rendered = false;
      this._appBase = DEFAULT_APP_BASE;
    }

    /** Home Assistant sets `panel` (with the registration config); it is read for app_base only. */
    set panel(value) {
      this._appBase = resolveAppBase(value && value.config);
      if (this._link) this._link.setAttribute('href', this._appBase);
    }

    connectedCallback() {
      if (this._rendered) return;
      this._rendered = true;
      const root = this.attachShadow({ mode: 'open' });

      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in root) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(STYLES);
        root.adoptedStyleSheets = [sheet];
      } else {
        const style = document.createElement('style');
        style.textContent = STYLES;
        root.append(style);
      }

      const wrap = document.createElement('div');
      wrap.className = 'wrap';

      const heading = document.createElement('h1');
      heading.textContent = 'Heatwise';

      const text = document.createElement('p');
      text.textContent = 'Heatwise opens in its own tab.';

      const link = document.createElement('a');
      link.className = 'open';
      link.setAttribute('href', this._appBase);
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener');
      link.textContent = 'Open Heatwise';
      this._link = link;

      wrap.append(createGlyph(), heading, text, link);
      root.append(wrap);
    }
  }

  if (!customElements.get(TAG)) {
    customElements.define(TAG, HeatwisePanel);
  }
})();
