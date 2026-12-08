import { compareVersions, decideVersionAction } from './version-guard';
import { parseVersionInfo } from './version-endpoint.service';

describe('FR-814 version guard decisions', () => {
  it('continues when the UI build and integration versions are equal', () => {
    expect(
      decideVersionAction({
        uiVersion: '1.0.0',
        integrationVersion: '1.0.0',
        updateAttempted: false,
        hasUnsavedChanges: false,
      }),
    ).toEqual({ kind: 'continue' });
  });

  it('asks the service worker to update first when the versions differ, in either direction', () => {
    expect(
      decideVersionAction({
        uiVersion: '1.0.0',
        integrationVersion: '1.1.0',
        updateAttempted: false,
        hasUnsavedChanges: false,
      }),
    ).toEqual({ kind: 'force-update', relation: 'ui-older' });
    expect(
      decideVersionAction({
        uiVersion: '1.2.0',
        integrationVersion: '1.1.0',
        updateAttempted: false,
        hasUnsavedChanges: false,
      }),
    ).toEqual({ kind: 'force-update', relation: 'ui-newer' });
  });

  it('shows "Restart Home Assistant" when the UI is still newer after the update attempt', () => {
    expect(
      decideVersionAction({
        uiVersion: '1.2.0',
        integrationVersion: '1.1.0',
        updateAttempted: true,
        hasUnsavedChanges: false,
      }),
    ).toEqual({ kind: 'banner', banner: 'restart-pending' });
  });

  it('shows "Reload to update" when the UI is still older after the update attempt', () => {
    expect(
      decideVersionAction({
        uiVersion: '1.0.0',
        integrationVersion: '1.1.0',
        updateAttempted: true,
        hasUnsavedChanges: false,
      }),
    ).toEqual({ kind: 'banner', banner: 'reload-to-update' });
  });

  it('never reloads automatically while the user has unsaved changes (11 rule 5)', () => {
    expect(
      decideVersionAction({
        uiVersion: '1.0.0',
        integrationVersion: '1.1.0',
        updateAttempted: false,
        hasUnsavedChanges: true,
      }),
    ).toEqual({ kind: 'banner', banner: 'reload-to-update' });
  });

  it('compares versions numerically per segment, not as strings', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBe('ui-newer');
    expect(compareVersions('1.9.0', '1.10.0')).toBe('ui-older');
    expect(compareVersions('1.0', '1.0.0')).toBe('ui-older');
    expect(compareVersions('2.0.0', '2.0.0')).toBe('equal');
  });

  it('ignores pre-release and build metadata when ordering (docs/11 § Computed version)', () => {
    expect(compareVersions('1.1.0+g1a2b3c4', '1.0.0')).toBe('ui-newer');
    expect(compareVersions('1.0.0-beta.9+g1a2b3c4', '1.1.0-beta.1')).toBe('ui-older');
    expect(compareVersions('1.0.0-beta.9+g1a2b3c4', '1.0.0-beta.9+g1a2b3c4')).toBe('equal');
  });

  it('treats an unparseable version as UI older so an update is attempted', () => {
    expect(compareVersions('1.0.0', 'dev')).toBe('ui-older');
  });
});

describe('FR-817 version endpoint body', () => {
  it('reads integration_version and ignores unknown fields', () => {
    expect(
      parseVersionInfo({ integration_version: '1.4.0', api_version: 3, min_client_api_version: 2, extra: true }),
    ).toEqual({ integration_version: '1.4.0', api_version: 3, min_client_api_version: 2 });
  });

  it('rejects a body without integration_version', () => {
    expect(parseVersionInfo({ api_version: 3 })).toBeNull();
    expect(parseVersionInfo('oops')).toBeNull();
  });
});
