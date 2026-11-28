import { appBaseUrl, hasOAuthCallback, stripOAuthParams } from './oauth-url';

describe('FR-534 / NAV-04 OAuth callback parameters', () => {
  it('removes auth_callback, code and state and keeps the rest of the URL', () => {
    const cleaned = stripOAuthParams(
      'https://ha.example/heatwise/room/abc?auth_callback=1&code=xyz&state=s&day=mon#top',
    );
    expect(cleaned).toBe('/heatwise/room/abc?day=mon#top');
  });

  it('returns a bare path when only OAuth parameters were present', () => {
    expect(stripOAuthParams('https://ha.example/heatwise/?auth_callback=1&code=c&state=s')).toBe('/heatwise/');
  });

  it('returns null when there is nothing to remove', () => {
    expect(stripOAuthParams('https://ha.example/heatwise/settings')).toBeNull();
  });

  it('detects the callback by auth_callback', () => {
    expect(hasOAuthCallback('https://ha.example/heatwise/?auth_callback=1&code=c')).toBe(true);
    expect(hasOAuthCallback('https://ha.example/heatwise/')).toBe(false);
  });
});

describe('FR-504 client id', () => {
  it('uses <origin>/heatwise/ for clientId and redirectUrl', () => {
    expect(appBaseUrl('https://ha.example:8123')).toBe('https://ha.example:8123/heatwise/');
  });
});
