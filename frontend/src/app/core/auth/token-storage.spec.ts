import { AuthData } from 'home-assistant-js-websocket';
import { TOKEN_STORAGE_KEY, TokenStorage, isAuthData, isCrossTabSignOut } from './token-storage';

const TOKENS: AuthData = {
  hassUrl: 'https://ha.example',
  clientId: 'https://ha.example/heatwise/',
  expires: 1_700_000_000_000,
  refresh_token: 'refresh',
  access_token: 'access',
  expires_in: 1800,
};

describe('FR-504 token storage', () => {
  beforeEach(() => localStorage.clear());

  it('stores tokens only under heatwise.tokens and never touches hassTokens', () => {
    localStorage.setItem('hassTokens', 'ha-frontend-value');
    const storage = new TokenStorage();

    storage.save(TOKENS);

    expect(TOKEN_STORAGE_KEY).toBe('heatwise.tokens');
    expect(JSON.parse(localStorage.getItem('heatwise.tokens') ?? 'null')).toEqual(TOKENS);
    expect(localStorage.getItem('hassTokens')).toBe('ha-frontend-value');

    storage.save(null);
    expect(localStorage.getItem('hassTokens')).toBe('ha-frontend-value');
  });

  it('round-trips saved tokens', () => {
    const storage = new TokenStorage();
    storage.save(TOKENS);
    expect(storage.load()).toEqual(TOKENS);
  });

  it('removes the tokens when saving null (sign-out)', () => {
    const storage = new TokenStorage();
    storage.save(TOKENS);
    storage.save(null);
    expect(storage.load()).toBeNull();
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('ignores corrupt or foreign data under the key', () => {
    const storage = new TokenStorage();
    localStorage.setItem(TOKEN_STORAGE_KEY, '{not json');
    expect(storage.load()).toBeNull();
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify({ access_token: 1 }));
    expect(storage.load()).toBeNull();
  });

  it('validates the AuthData shape', () => {
    expect(isAuthData(TOKENS)).toBe(true);
    expect(isAuthData({ ...TOKENS, expires: 'soon' })).toBe(false);
    expect(isAuthData(null)).toBe(false);
  });
});

describe('FR-508 / AUTH-06 cross-tab sign-out', () => {
  it('recognises removal of the token key as a sign-out in another tab', () => {
    expect(isCrossTabSignOut({ key: 'heatwise.tokens', newValue: null })).toBe(true);
  });

  it('ignores token refreshes, other keys and HA tokens', () => {
    expect(isCrossTabSignOut({ key: 'heatwise.tokens', newValue: '{}' })).toBe(false);
    expect(isCrossTabSignOut({ key: 'hassTokens', newValue: null })).toBe(false);
    expect(isCrossTabSignOut({ key: 'heatwise.theme', newValue: null })).toBe(false);
  });
});
