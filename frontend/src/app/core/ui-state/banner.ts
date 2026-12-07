import { SignedOutReason, UiStateName, VersionMismatchKind } from './ui-state.service';

// ST-02: only the highest banner is shown, in this order.
export type BannerKind =
  | 'signed-out'
  | 'version-mismatch'
  | 'unreachable'
  | 'not-set-up'
  | 'reconnecting'
  | 'stale'
  | 'data-reset'
  | 'admin-notice';

export const BANNER_PRIORITY: readonly BannerKind[] = [
  'signed-out',
  'version-mismatch',
  'unreachable',
  'not-set-up',
  'reconnecting',
  'stale',
  'data-reset',
  'admin-notice',
];

export type BannerActionId = 'retry' | 'reload' | 'sign-in' | 'open-backup' | 'open-notice' | 'open-tado-checklist';

export interface BannerModel {
  kind: BannerKind;
  tone: 'info' | 'warning' | 'error';
  // `assertive` is used once for the unreachable banner (IR-21); everything else is polite.
  live: 'polite' | 'assertive';
  action: BannerActionId | null;
  // Only for version-mismatch and signed-out, so the strings can pick the right wording.
  detail: VersionMismatchKind | SignedOutReason | null;
  // ST-03: shown with the unreachable/stale banners.
  lastUpdatedAt: number | null;
}

export interface BannerInputs {
  state: UiStateName;
  signedOutReason: SignedOutReason;
  versionMismatch: VersionMismatchKind;
  reconnectBannerDue: boolean;
  lastUpdatedAt: number | null;
  dataReset: boolean;
  hasAdminNotice: boolean;
}

// All banners that currently apply, in priority order (highest first).
export function applicableBanners(input: BannerInputs): BannerKind[] {
  const kinds = new Set<BannerKind>();
  switch (input.state) {
    case 'signed-out':
      kinds.add('signed-out');
      break;
    case 'version-mismatch':
      kinds.add('version-mismatch');
      break;
    case 'unreachable':
      kinds.add('unreachable');
      break;
    case 'not-set-up':
      kinds.add('not-set-up');
      break;
    case 'reconnecting':
      if (input.reconnectBannerDue) {
        kinds.add('reconnecting');
      }
      break;
    case 'stale':
      kinds.add('stale');
      break;
    default:
      break;
  }
  if (input.dataReset) {
    kinds.add('data-reset');
  }
  if (input.hasAdminNotice) {
    kinds.add('admin-notice');
  }
  return BANNER_PRIORITY.filter(kind => kinds.has(kind));
}

export function selectBanner(input: BannerInputs): BannerModel | null {
  const kind = applicableBanners(input)[0];
  if (kind === undefined) {
    return null;
  }
  const base: BannerModel = {
    kind,
    tone: 'info',
    live: 'polite',
    action: null,
    detail: null,
    lastUpdatedAt: input.lastUpdatedAt,
  };
  switch (kind) {
    case 'signed-out':
      return { ...base, tone: 'error', action: 'sign-in', detail: input.signedOutReason };
    case 'version-mismatch':
      return {
        ...base,
        tone: 'warning',
        action: input.versionMismatch === 'reload-to-update' ? 'reload' : null,
        detail: input.versionMismatch,
      };
    case 'unreachable':
      return { ...base, tone: 'error', live: 'assertive', action: 'retry' };
    case 'not-set-up':
      return { ...base, tone: 'warning' };
    case 'reconnecting':
      return { ...base, tone: 'warning' };
    case 'stale':
      return { ...base, tone: 'info' };
    case 'data-reset':
      return { ...base, tone: 'warning', action: 'open-backup' };
    case 'admin-notice':
      return { ...base, tone: 'warning', action: 'open-notice' };
  }
}
