export const OAUTH_CALLBACK_PARAMS: readonly string[] = [
  'auth_callback',
  'code',
  'state',
];

// NAV-04: the library does not remove the OAuth callback parameters; the UI removes them with replaceState.
// Returns the cleaned relative URL (path + remaining query + hash), or null when nothing needs removing.
export function stripOAuthParams(href: string): string | null {
  const url = new URL(href);
  let changed = false;
  for (const name of OAUTH_CALLBACK_PARAMS) {
    if (url.searchParams.has(name)) {
      url.searchParams.delete(name);
      changed = true;
    }
  }
  return changed ? `${url.pathname}${url.search}${url.hash}` : null;
}

export function hasOAuthCallback(href: string): boolean {
  return new URL(href).searchParams.has('auth_callback');
}

// FR-504: clientId and redirectUrl are `<origin>/heatwise/`.
export function appBaseUrl(origin: string): string {
  return `${origin}/heatwise/`;
}
