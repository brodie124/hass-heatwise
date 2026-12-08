import { InjectionToken } from '@angular/core';

// The committed placeholder: scripts/build-ui.mjs replaces it in the built bundle with the integration version
// stamped into manifest.json (docs/11 § Computed version), so the UI and the integration report the same string.
export const UI_VERSION = '0.0.0-dev';

// UI_VERSION for injection, so tests can compare a release-like UI version with older and newer integrations.
export const UI_BUILD_VERSION = new InjectionToken<string>('UI_BUILD_VERSION', {
  providedIn: 'root',
  factory: () => UI_VERSION,
});
