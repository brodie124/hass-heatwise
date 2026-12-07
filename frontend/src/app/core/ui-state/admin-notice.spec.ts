import { noticeTarget, summarizeAdminNotices } from './admin-notice';

describe('FR-535 admin notice routing', () => {
  it('maps each known notice id to the page where it is dealt with', () => {
    expect(noticeTarget('tado_settings')).toEqual({ kind: 'tado-settings', path: '' });
    expect(noticeTarget('store_migration_failed').path).toBe('/settings/backup');
    expect(noticeTarget('all_zones_unavailable').path).toBe('/settings/rooms');
    expect(noticeTarget('zone_missing_r1').path).toBe('/settings/rooms');
    expect(noticeTarget('new_climate_s1').path).toBe('/settings/rooms');
    expect(noticeTarget('lease_renewal_failing_climate.x').path).toBe('/settings/lease');
    expect(noticeTarget('write_failing_climate.x').path).toBe('/settings/lease');
  });

  it('falls back to a generic notice linking to Settings for an unknown id', () => {
    expect(noticeTarget('something_new')).toEqual({ kind: 'unknown', path: '/settings' });
  });

  it('shows nothing on Home, where the settings dot already signals it', () => {
    expect(summarizeAdminNotices([
      { id: 'tado_settings', severity: 'warning' },
    ], '/')).toBeNull();
  });

  it('shows nothing on the notice destination page', () => {
    expect(summarizeAdminNotices([
      { id: 'new_climate_s1', severity: 'warning' },
    ], '/settings/rooms')).toBeNull();
    expect(summarizeAdminNotices([
      { id: 'new_climate_s1', severity: 'warning' },
    ], '/settings/rooms/abc')).toBeNull();
  });

  it('names the most severe notice and counts the rest', () => {
    const summary = summarizeAdminNotices(
      [
        { id: 'new_climate_s1', severity: 'warning' },
        { id: 'store_migration_failed', severity: 'error' },
        { id: 'tado_settings', severity: 'warning' },
      ],
      '/settings',
    );
    expect(summary).toEqual({ kind: 'store-problem', path: '/settings/backup', more: 2 });
  });

  it('FR-013 keeps the tado reminder on every page except Home, including Settings', () => {
    const notices = [
      { id: 'tado_settings', severity: 'warning' },
    ];
    expect(summarizeAdminNotices(notices, '/settings')?.kind).toBe('tado-settings');
    expect(summarizeAdminNotices(notices, '/settings/lease')?.kind).toBe('tado-settings');
    expect(summarizeAdminNotices(notices, '/')).toBeNull();
  });

  it('does not count data_reset, which has its own banner', () => {
    expect(summarizeAdminNotices([
      { id: 'data_reset', severity: 'critical' },
    ], '/settings')).toBeNull();
  });
});
