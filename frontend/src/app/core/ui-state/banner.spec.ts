import { BANNER_PRIORITY, BannerInputs, applicableBanners, selectBanner } from './banner';

const BASE: BannerInputs = {
  state: 'connected',
  signedOutReason: 'auth-error',
  versionMismatch: 'updating',
  reconnectBannerDue: false,
  lastUpdatedAt: null,
  dataReset: false,
  hasAdminNotice: false,
};

describe('ST-02 banner priority', () => {
  it('orders SignedOut > VersionMismatch > Unreachable > NotSetUp > Reconnecting > Stale > data reset', () => {
    expect(BANNER_PRIORITY.slice(0, 7)).toEqual([
      'signed-out',
      'version-mismatch',
      'unreachable',
      'not-set-up',
      'reconnecting',
      'stale',
      'data-reset',
    ]);
  });

  it('shows no banner when connected and nothing is pending', () => {
    expect(selectBanner(BASE)).toBeNull();
  });

  it('shows only the highest banner: Unreachable beats the data-reset banner', () => {
    const banner = selectBanner({ ...BASE, state: 'unreachable', dataReset: true });
    expect(banner?.kind).toBe('unreachable');
    expect(applicableBanners({ ...BASE, state: 'unreachable', dataReset: true })).toEqual([
      'unreachable',
      'data-reset',
    ]);
  });

  it('shows the data-reset banner only when it is the highest that applies', () => {
    expect(selectBanner({ ...BASE, dataReset: true })?.kind).toBe('data-reset');
    expect(selectBanner({ ...BASE, dataReset: true })?.action).toBe('open-backup');
  });

  it('keeps Reconnecting silent for the first 3 s', () => {
    expect(selectBanner({ ...BASE, state: 'reconnecting', reconnectBannerDue: false })).toBeNull();
    expect(selectBanner({ ...BASE, state: 'reconnecting', reconnectBannerDue: true })?.kind).toBe('reconnecting');
  });

  it('IR-21: the unreachable banner is assertive with a Retry action, everything else is polite', () => {
    const unreachable = selectBanner({ ...BASE, state: 'unreachable', lastUpdatedAt: 1000 });
    expect(unreachable?.live).toBe('assertive');
    expect(unreachable?.action).toBe('retry');
    expect(unreachable?.lastUpdatedAt).toBe(1000);
    expect(selectBanner({ ...BASE, state: 'stale' })?.live).toBe('polite');
  });

  it('FR-814: VersionMismatch carries its sub-case and offers Reload only when the update could not be fetched', () => {
    expect(selectBanner({ ...BASE, state: 'version-mismatch', versionMismatch: 'updating' })?.action).toBeNull();
    expect(selectBanner({ ...BASE, state: 'version-mismatch', versionMismatch: 'restart-pending' })?.action).toBeNull();
    const reload = selectBanner({ ...BASE, state: 'version-mismatch', versionMismatch: 'reload-to-update' });
    expect(reload?.action).toBe('reload');
    expect(reload?.detail).toBe('reload-to-update');
  });

  it('SignedOut outranks everything', () => {
    expect(selectBanner({ ...BASE, state: 'signed-out', dataReset: true, hasAdminNotice: true })?.kind).toBe(
      'signed-out',
    );
  });
});
