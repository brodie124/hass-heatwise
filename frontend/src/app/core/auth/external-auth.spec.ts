import {
  EXTERNAL_AUTH_BRIDGE_GLOBAL,
  ExternalAuth,
  ExternalAuthBridge,
  detectExternalAuthBridge,
} from './external-auth';

function bridge(overrides: Partial<ExternalAuthBridge> = {}): ExternalAuthBridge {
  return {
    getExternalAuthAsync: vi.fn().mockResolvedValue({ signed_in: true, access_token: 'fresh', expires_in: 1800 }),
    revokeExternalAuthAsync: vi.fn().mockResolvedValue(undefined),
    startLoginAsync: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('05 WA-1 external-auth seam', () => {
  it('detects the bridge by feature, not by user agent', () => {
    const present = bridge();
    expect(detectExternalAuthBridge({ [EXTERNAL_AUTH_BRIDGE_GLOBAL]: present })).toBe(present);
    expect(detectExternalAuthBridge({})).toBeNull();
    expect(detectExternalAuthBridge({ [EXTERNAL_AUTH_BRIDGE_GLOBAL]: { getExternalAuthAsync: 1 } })).toBeNull();
  });

  it('keeps tokens in memory only and never writes storage', async () => {
    localStorage.clear();
    const host = bridge();
    const auth = new ExternalAuth('https://ha.example', { signed_in: true, access_token: 'a', expires_in: 60 }, host);

    await auth.refreshAccessToken();

    expect(auth.accessToken).toBe('fresh');
    expect(localStorage.length).toBe(0);
    expect(host.getExternalAuthAsync).toHaveBeenCalledWith(true);
  });

  it('fails refresh with a signed-out error when the bridge answers signed_in:false (WA-2)', async () => {
    const host = bridge({ getExternalAuthAsync: vi.fn().mockResolvedValue({ signed_in: false }) });
    const auth = new ExternalAuth('https://ha.example', { signed_in: true, access_token: 'a', expires_in: 60 }, host);

    await expect(auth.refreshAccessToken()).rejects.toThrow('signed_in: false');
  });

  it('revokes through the bridge on sign-out', async () => {
    const host = bridge();
    const auth = new ExternalAuth('https://ha.example', { signed_in: true, access_token: 'a', expires_in: 60 }, host);

    await auth.revoke();

    expect(host.revokeExternalAuthAsync).toHaveBeenCalled();
  });
});
