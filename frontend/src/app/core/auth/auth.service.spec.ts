import { TestBed } from '@angular/core/testing';
import { Auth, AuthData, ERR_CANNOT_CONNECT, ERR_INVALID_AUTH, getAuthOptions } from 'home-assistant-js-websocket';
import { GET_AUTH } from '../platform/ha-websocket';
import { AuthService, IS_FRAMED, NO_AUTO_LOGIN_KEY } from './auth.service';
import { TOKEN_STORAGE_KEY } from './token-storage';

const TOKENS: AuthData = {
  hassUrl: 'http://localhost:3000',
  clientId: 'http://localhost:3000/heatwise/',
  expires: Date.now() + 100_000,
  refresh_token: 'r',
  access_token: 'a',
  expires_in: 1800,
};

function authStub(): Auth {
  return { revoke: vi.fn().mockResolvedValue(undefined), data: TOKENS } as unknown as Auth;
}

function setup(getAuth: (options?: getAuthOptions) => Promise<Auth>): AuthService {
  TestBed.configureTestingModule({ providers: [
    { provide: GET_AUTH, useValue: getAuth },
  ] });
  return TestBed.inject(AuthService);
}

describe('FR-504 / FR-505 / FR-506 / FR-508 auth service', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('FR-504: logs in with <origin>/heatwise/ as clientId and redirectUrl, limitHassInstance and own token key', async () => {
    const getAuth = vi.fn<(options?: getAuthOptions) => Promise<Auth>>(() => new Promise<Auth>(() => undefined));
    const service = setup(getAuth);

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'signed-out', reason: 'first-launch' });
    const options = getAuth.mock.calls[0]?.[0];
    expect(options?.hassUrl).toBe(location.origin);
    expect(options?.clientId).toBe(`${location.origin}/heatwise/`);
    expect(options?.redirectUrl).toBe(`${location.origin}/heatwise/`);
    expect(options?.limitHassInstance).toBe(true);
    options?.saveTokens?.(TOKENS);
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toContain('"refresh_token":"r"');
    expect(localStorage.getItem('hassTokens')).toBeNull();
  });

  it('FR-505 / 05 SignedOut: after an auth error there is no automatic redirect, only the signed-out screen', async () => {
    sessionStorage.setItem(NO_AUTO_LOGIN_KEY, '1');
    const getAuth = vi.fn();
    const service = setup(getAuth);

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'signed-out', reason: 'auth-error' });
    expect(getAuth).not.toHaveBeenCalled();
  });

  it('is ready with the library auth when tokens are saved', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const auth = authStub();
    const service = setup(vi.fn().mockResolvedValue(auth));

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'ready', auth });
  });

  it('FR-506 / ST-01: ERR_INVALID_AUTH signs out and clears the tokens', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const service = setup(vi.fn().mockRejectedValue(ERR_INVALID_AUTH));

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'signed-out', reason: 'auth-error' });
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('FR-506 / ST-01: a connection error is Unreachable and never clears the tokens', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const service = setup(vi.fn().mockRejectedValue(ERR_CANNOT_CONNECT));

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'unreachable' });
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).not.toBeNull();
  });

  it('FR-508 / AUTH-05: sign-out revokes the refresh token and removes the saved tokens', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const auth = authStub();
    const service = setup(vi.fn().mockResolvedValue(auth));
    await service.initAsync();

    await service.signOutAsync();

    expect(auth.revoke).toHaveBeenCalled();
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(NO_AUTO_LOGIN_KEY)).toBe('1');
  });

  it('FR-508 / AUTH-06: another tab removing the tokens is noticed without revoking again', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const auth = authStub();
    const service = setup(vi.fn().mockResolvedValue(auth));
    await service.initAsync();
    const noticed = vi.fn();
    service.signedOutInAnotherTab$.subscribe(noticed);

    window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_STORAGE_KEY, newValue: null }));

    expect(noticed).toHaveBeenCalledTimes(1);
    expect(auth.revoke).not.toHaveBeenCalled();
  });
});

describe('FR-534 / NAV-04 OAuth callback parameters are removed once the code is exchanged', () => {
  const START_URL = '/heatwise/';

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    history.replaceState(null, '', START_URL);
  });

  it('replaces the URL without auth_callback, code and state, keeps other parameters, and adds no history entry', async () => {
    history.replaceState({ marker: 1 }, '', '/heatwise/room/r1?auth_callback=1&code=abc&state=xyz&day=mon#top');
    const entries = history.length;
    const service = setup(vi.fn().mockResolvedValue(authStub()));

    const result = await service.initAsync();

    expect(result.kind).toBe('ready');
    expect(location.pathname + location.search + location.hash).toBe('/heatwise/room/r1?day=mon#top');
    expect(location.search).not.toMatch(/auth_callback|code=|state=/);
    expect(history.length).toBe(entries);
    expect(history.state).toEqual({ marker: 1 });
  });

  it('leaves a URL without callback parameters alone', async () => {
    history.replaceState(null, '', '/heatwise/settings?x=1');
    const replace = vi.spyOn(history, 'replaceState');
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));
    const service = setup(vi.fn().mockResolvedValue(authStub()));

    await service.initAsync();

    expect(replace).not.toHaveBeenCalled();
    replace.mockRestore();
  });

  it('also removes the single-use code when the exchange is refused, so a reload cannot replay it', async () => {
    history.replaceState(null, '', '/heatwise/?auth_callback=1&code=old&state=s');
    const service = setup(vi.fn().mockRejectedValue(ERR_INVALID_AUTH));

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'signed-out', reason: 'auth-error' });
    expect(location.search).toBe('');
  });

  it('keeps the parameters when the exchange failed on the network, so a reload can retry (ST-01: not an auth verdict)', async () => {
    history.replaceState(null, '', '/heatwise/?auth_callback=1&code=keep&state=s');
    const service = setup(vi.fn().mockRejectedValue(ERR_CANNOT_CONNECT));

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'unreachable' });
    expect(location.search).toContain('code=keep');
  });
});

describe('FR-505 / AUTH-01 login is a top-level navigation and never runs in a frame', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  function setupFramed(getAuth: (options?: getAuthOptions) => Promise<Auth>): AuthService {
    TestBed.configureTestingModule({
      providers: [
        { provide: GET_AUTH, useValue: getAuth },
        { provide: IS_FRAMED, useValue: true },
      ],
    });
    return TestBed.inject(AuthService);
  }

  it('does not start the login redirect on first launch when the page is framed', async () => {
    const getAuth = vi.fn();
    const service = setupFramed(getAuth);

    const result = await service.initAsync();

    expect(result).toEqual({ kind: 'signed-out', reason: 'auth-error' });
    expect(getAuth).not.toHaveBeenCalled();
  });

  it('Sign in from a frame opens /heatwise/ in a new top-level window and does not call the library', async () => {
    const getAuth = vi.fn();
    const service = setupFramed(getAuth);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    await service.signInAsync();

    expect(open).toHaveBeenCalledWith(`${location.origin}/heatwise/`, '_blank', 'noopener');
    expect(getAuth).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('starts the login in the page itself when it is the top-level window', async () => {
    const getAuth = vi.fn<(options?: getAuthOptions) => Promise<Auth>>(() => new Promise<Auth>(() => undefined));
    const service = setup(getAuth);

    await service.initAsync();

    expect(getAuth).toHaveBeenCalledTimes(1);
  });
});
