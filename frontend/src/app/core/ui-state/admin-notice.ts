import { SnapshotNotice } from '../api/models/state';
import { APP_PATHS } from '../navigation/app-paths';

// Where each snapshot notice (04 `snapshot.notices[]`, Repairs issue ids) is dealt with, and which text names it.
export type AdminNoticeKind =
  'tado-settings' | 'store-problem' | 'zones-unavailable' | 'new-thermostat' | 'lease' | 'write-failing' | 'unknown';

export interface AdminNoticeTarget {
  kind: AdminNoticeKind;
  path: string;
}

export interface AdminNoticeSummary {
  kind: AdminNoticeKind;
  path: string;
  // Notices beyond the one named, for "and 2 more".
  more: number;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, error: 1, warning: 2 };

// `data_reset` has its own banner (and its own settings-dot condition), so it is not an admin notice here.
const DATA_RESET_ID = 'data_reset';

export function noticeTarget(id: string): AdminNoticeTarget {
  if (id === 'tado_settings')
    // No destination page: the banner opens the checklist sheet, from any page.
    return { kind: 'tado-settings', path: '' };

  if (id === 'store_migration_failed' || id === 'store_version_unsupported')
    return { kind: 'store-problem', path: APP_PATHS.backup };

  if (id === 'all_zones_unavailable' || id.startsWith('zone_missing_') || id.startsWith('zones_unavailable_'))
    return { kind: 'zones-unavailable', path: APP_PATHS.manageRooms };

  if (id.startsWith('new_climate_'))
    return { kind: 'new-thermostat', path: APP_PATHS.manageRooms };

  if (id === 'lease_config_invalid' || id.startsWith('lease_renewal_failing_'))
    return { kind: 'lease', path: APP_PATHS.lease };

  if (id.startsWith('write_failing_'))
    return { kind: 'write-failing', path: APP_PATHS.lease };

  return { kind: 'unknown', path: APP_PATHS.settings };
}

function rank(notice: SnapshotNotice): number {
  return SEVERITY_RANK[notice.severity] ?? 3;
}

function isOnPath(currentPath: string, path: string): boolean {
  if (path === '')
    return false;

  // Settings is the parent of every settings page, so only its own page counts as being there.
  return currentPath === path || (path !== APP_PATHS.settings && currentPath.startsWith(`${path}/`));
}

// The banner content for the notices that still need pointing at from `currentPath`: none on Home (the settings dot
// covers it) and none for notices whose destination is the page already open. The most severe notice is named.
export function summarizeAdminNotices(
  notices: readonly SnapshotNotice[],
  currentPath: string,
): AdminNoticeSummary | null {
  if (currentPath === APP_PATHS.home)
    return null;

  const open = notices
    .filter(notice => notice.id !== DATA_RESET_ID)
    .map(notice => ({ notice, target: noticeTarget(notice.id) }))
    .filter(entry => !isOnPath(currentPath, entry.target.path))
    .sort((a, b) => rank(a.notice) - rank(b.notice));
  const top = open[0];
  if (top === undefined)
    return null;

  return { kind: top.target.kind, path: top.target.path, more: open.length - 1 };
}
