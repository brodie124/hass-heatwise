# ADR-020: Angular for the web UI

- **Status:** Accepted (2026-11-22)
- **Design constraint:** [DC-3](../design-constraints.md#dc-3)
- **Related documents:** [05 – Technical constraints](../05-web-ui.md#technical-constraints) · [05 – Service worker](../05-web-ui.md#service-worker) · [05 – URL routes](../05-web-ui.md#url-routes) · [04 – Repository layout](../04-ha-integration.md#packaging) · [04 – Static paths and the SPA shell](../04-ha-integration.md#static-paths-and-the-spa-shell) · [11 – CI validation](../11-updates-and-versioning.md#ci-validation) · [ADR-006](ADR-006-bundled-pwa-and-panel.md)

## Context

[05 – Technical constraints](../05-web-ui.md#technical-constraints) left the front-end framework open until implementation, as long as it met TC-01 to TC-07. One of those constraints was a 150 KB compressed limit on the first download (TC-02, NFR-508), which favoured very small libraries. Angular was chosen on 2026-11-22, and the 150 KB limit was judged not important.

## Decision

- The bundled web UI (everything the build places in `custom_components/heatwise/www/` except `panel.js` and `sw.js`) **must** be an Angular application built with the Angular CLI. It targets the current Angular major version when implementation starts. At the time of writing that is v22: the top row of Angular's "Actively supported versions" table is `22.x.x`. Verified ([source](https://angular.dev/reference/versions), accessed 2026-11-22).
- **TC-02 is relaxed.** There is no fixed size limit. NFR-508 is retired. The production build is still optimised (`ng build` optimises, bundles and minifies its output; Verified, [source](https://angular.dev/tools/cli/build), accessed 2026-11-22), and the offline start time target (SW-11, NFR-510) still applies.
- **Static, client-side output only (TC-04).** The UI uses client-side rendering; server-side rendering is not used. Angular documents client-side output as a `browser/` directory you copy to any web server. Verified ([source](https://angular.dev/tools/cli/deployment), accessed 2026-11-22). CI copies that output into `www/`.
- **Base path.** The app is served under `/heatwise/`, so `index.html` carries `<base href="/heatwise/">`. Angular's router requires a `<base href>` element. Verified ([source](https://angular.dev/guide/routing/router-reference), accessed 2026-11-22). The page shows only `/` as an example, so a sub-path value is an inference. Deep links such as `/heatwise/room/<uuid>` must return `index.html`, which Angular's deployment guide also requires. Verified ([source](https://angular.dev/tools/cli/deployment), accessed 2026-11-22). The integration's SPA shell view already does this ([04 – Static paths and the SPA shell](../04-ha-integration.md#static-paths-and-the-spa-shell)).
- **No lazy-loaded routes.** SW-03 requires a complete shell with no code chunks loaded at runtime, so routes are loaded eagerly (no `loadComponent` / `loadChildren`). *Inference:* this follows from SW-03, not from an Angular constraint.
- **Service worker stays hand-written.** `sw.js` follows SW-01 to SW-12 (cache naming, skip-waiting without claiming clients, kill switch), and `@angular/service-worker` is not used (**Design proposal**). Angular does ship a service worker, but its overview calls it a basic caching utility, and the package takes no new features other than security fixes. Verified ([source](https://angular.dev/ecosystem/service-workers), accessed 2026-11-22).
- **Safe rendering (TC-05).** Names from users or HA are bound only by interpolation or text bindings, never through `[innerHTML]` or a `bypassSecurityTrust…` call. Angular treats all values as untrusted by default and always escapes interpolated content. Verified ([source](https://angular.dev/best-practices/security), accessed 2026-11-22).
- **Content Security Policy (TC-05).** If 04 sends a CSP for the shell, the policy must fit Angular's documented options. The `security.autoCsp` build option hashes inline scripts in `index.html` but covers scripts only. For styles, Angular needs a nonce (`ngCspNonce` attribute or `CSP_NONCE` token, unique per request) or `'unsafe-inline'` in `style-src`. Angular recommends Trusted Types. Verified ([source](https://angular.dev/best-practices/security), accessed 2026-11-22). *Inference:* the shell is served by an integration view, not a static path, so a per-request nonce may be possible. Whether that view can set the header is part of the TC-05 Unverified item.
- **`home-assistant-js-websocket` stays the only HA runtime dependency (TC-01).** It is wrapped in an Angular service. The Android external-auth bridge (WA-1, WA-2) plugs in at the same place.
- **The link-only sidebar panel is not Angular.** `panel.js` stays a small hand-written custom element, separate from the app bundle (TC-07). *Inference:* bundling Angular into a single "Open Heatwise" button adds weight and nothing else.
- **Component library: not decided.** Any UI component library must meet TC-01 (no HA styles), TC-03 (fonts and icons bundled, never from a CDN) and [05 – Visual direction](../05-web-ui.md#visual-direction). The choice is recorded when implementation starts.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Leave the framework open until implementation (the previous position in 05) | Decided (2026-11-22): Angular is chosen now. |
| A very small library chosen to meet the 150 KB limit (e.g. Lit, Preact, Svelte) | Decided (2026-11-22): the size limit is not important, and Angular is preferred. The other constraints (TC-01, TC-03 to TC-07) do not rule Angular out. |

## Consequences

**Positive**
- Escaping by default supports the same-origin trust boundary ([ADR-006](ADR-006-bundled-pwa-and-panel.md), [07 – Threat model](../07-auth-and-networking.md#threat-model)).
- Angular defines browser support by the Baseline "widely available" set (v22 Baseline date 2026-05-07). Verified ([source](https://angular.dev/reference/versions), accessed 2026-11-22). *Inference:* that matches TC-06, which supports only current evergreen browsers and the Android WebView. Angular does not name the Android WebView itself (Unverified).

**Negative**
- The bundle is larger than a small-library build would be, and the whole shell is precached on install (SW-03). The exact size is not measured yet.
- The UI build needs Node and the Angular CLI in CI. This is build-time only; nothing changes on the HA host (TC-04).
- A hand-written service worker means the precache list (hashed file names from the Angular build) must be generated in CI, because `@angular/service-worker` is not used (**Design proposal**).
