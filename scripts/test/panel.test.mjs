// panel.js tests (docs/04 § Sidebar panel, docs/05 § Sidebar panel (link-only), OQ-005, TC-01, AUTH-07).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

import { STATIC_DIR } from './helpers.mjs';

const SOURCE = readFileSync(join(STATIC_DIR, 'panel.js'), 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');

class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.attributes = {};
    this.children = [];
    this.textContent = '';
    this.className = '';
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
}

function loadPanel() {
  const registry = new Map();
  class FakeHTMLElement {
    attachShadow() {
      this.shadowRoot = new FakeNode('#shadow');
      this.shadowRoot.mode = 'open';
      return this.shadowRoot;
    }
  }
  const sandbox = {
    HTMLElement: FakeHTMLElement,
    customElements: {
      get: (name) => registry.get(name),
      define: (name, ctor) => registry.set(name, ctor),
    },
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (_ns, tag) => new FakeNode(tag),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'panel.js' });
  return { registry, sandbox };
}

const find = (node, predicate) => {
  if (predicate(node)) return node;
  for (const child of node.children) {
    const hit = find(child, predicate);
    if (hit) return hit;
  }
  return null;
};

describe('panel.js', () => {
  it('registers the heatwise-panel element exactly once', () => {
    const { registry, sandbox } = loadPanel();
    assert.ok(registry.get('heatwise-panel'));
    // Loading the module again (HA re-imports on update) must not throw.
    vm.runInContext(SOURCE, sandbox);
    assert.equal(registry.size, 1);
  });

  it('renders one explanation and an Open Heatwise link to /heatwise/ in a new tab with rel=noopener', () => {
    const { registry } = loadPanel();
    const Panel = registry.get('heatwise-panel');
    const el = new Panel();
    el.connectedCallback();
    const root = el.shadowRoot;
    const link = find(root, (n) => n.tag === 'a');
    assert.ok(link, 'link present');
    assert.equal(link.textContent, 'Open Heatwise');
    assert.equal(link.attributes.href, '/heatwise/');
    assert.equal(link.attributes.target, '_blank');
    assert.equal(link.attributes.rel, 'noopener');
    const paragraphs = [];
    const collect = (n) => {
      if (n.tag === 'p') paragraphs.push(n);
      n.children.forEach(collect);
    };
    collect(root);
    assert.equal(paragraphs.length, 1);
    assert.equal(paragraphs[0].textContent, 'Heatwise opens in its own tab.');
    assert.equal(find(root, (n) => n.tag === 'button'), null, 'plain link, no script-driven button');
  });

  it('renders once even if connected twice', () => {
    const { registry } = loadPanel();
    const el = new (registry.get('heatwise-panel'))();
    el.connectedCallback();
    const first = el.shadowRoot;
    el.connectedCallback();
    assert.equal(el.shadowRoot, first);
  });

  it('uses panel.config.app_base only when it is a /heatwise/ path', () => {
    const { registry } = loadPanel();
    const Panel = registry.get('heatwise-panel');
    for (const [config, expected] of [
      [{ app_base: '/heatwise/' }, '/heatwise/'],
      [{ app_base: '/heatwise/room/1' }, '/heatwise/room/1'],
      [{ app_base: 'https://evil.example/' }, '/heatwise/'],
      [{ app_base: '//evil.example/heatwise/' }, '/heatwise/'],
      [{ app_base: 'javascript:alert(1)' }, '/heatwise/'],
      [{ app_base: '/heatwise/"onmouseover="x' }, '/heatwise/'],
      [{}, '/heatwise/'],
      [undefined, '/heatwise/'],
    ]) {
      const el = new Panel();
      el.panel = { config };
      el.connectedCallback();
      assert.equal(find(el.shadowRoot, (n) => n.tag === 'a').attributes.href, expected, JSON.stringify(config));
    }
  });

  it('updates the link when HA sets panel after the element connected', () => {
    const { registry } = loadPanel();
    const el = new (registry.get('heatwise-panel'))();
    el.connectedCallback();
    el.panel = { config: { app_base: '/heatwise/' } };
    assert.equal(find(el.shadowRoot, (n) => n.tag === 'a').attributes.href, '/heatwise/');
  });

  describe('static hygiene (ADR-020, TC-01, AUTH-07, 05 § Sidebar panel)', () => {
    it('writes text only: no innerHTML, outerHTML, insertAdjacentHTML or document.write', () => {
      assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(CODE), false);
    });
    it('never uses hass, WebSocket, tokens, storage, fetch or a service worker', () => {
      for (const forbidden of [
        /\bhass\b/,
        /\bconnection\b/,
        /WebSocket/,
        /\btoken/i,
        /localStorage|sessionStorage|indexedDB/,
        /\bfetch\s*\(/,
        /XMLHttpRequest/,
        /serviceWorker/,
        /\bimport\s*\(|^\s*import\s/m,
      ]) {
        assert.equal(forbidden.test(CODE), false, String(forbidden));
      }
    });
    it('uses no Home Assistant components, theme variables or third-party URLs', () => {
      assert.equal(/ha-[a-z-]+|--primary-color|--ha-|mwc-|paper-/.test(CODE), false);
      assert.equal(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(CODE), false);
    });
    it('honours prefers-reduced-motion and dark mode inside the shadow DOM styles', () => {
      assert.match(SOURCE, /prefers-reduced-motion: reduce/);
      assert.match(SOURCE, /prefers-color-scheme: dark/);
      assert.match(SOURCE, /focus-visible/);
    });
  });
});
