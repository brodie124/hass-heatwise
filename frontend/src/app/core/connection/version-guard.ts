// 11 § UI cache updates (rules 5-7), § UI/integration skew before restart; 05 SW-10; 04 § UI version guard.
export type VersionRelation = 'equal' | 'ui-older' | 'ui-newer';

function parts(version: string): number[] | null {
  // MAJOR.MINOR.PATCH only: drop a pre-release (-beta.9) and build metadata (+g1a2b3c4).
  const numeric = version.trim().split(/[-+]/)[0]?.split('.') ?? [];
  const result = numeric.map(piece => (/^\d+$/.test(piece) ? Number(piece) : Number.NaN));
  return result.length > 0 && result.every(n => !Number.isNaN(n)) ? result : null;
}

// Compares the UI build version with the integration version. Equality is plain string equality (04: "string
// comparison"); ordering is numeric per dot segment, with unparseable versions treated as "UI older" so that
// the UI asks for an update rather than staying read-only without a way out.
export function compareVersions(uiVersion: string, integrationVersion: string): VersionRelation {
  if (uiVersion === integrationVersion) {
    return 'equal';
  }
  const ui = parts(uiVersion);
  const integration = parts(integrationVersion);
  if (ui === null || integration === null) {
    return 'ui-older';
  }
  const length = Math.max(ui.length, integration.length);
  for (let i = 0; i < length; i++) {
    const a = ui[i] ?? 0;
    const b = integration[i] ?? 0;
    if (a !== b) {
      return a > b ? 'ui-newer' : 'ui-older';
    }
  }
  return 'ui-older';
}

export interface VersionDecisionInput {
  uiVersion: string;
  integrationVersion: string;
  // True once the service-worker update + reload was already tried for this integration version (SW-10 guard).
  updateAttempted: boolean;
  hasUnsavedChanges: boolean;
}

export type VersionDecision =
  | { kind: 'continue' }
  // Ask the service worker to update, then reload once; the UI shows "Updating Heatwise…" meanwhile.
  | { kind: 'force-update'; relation: Exclude<VersionRelation, 'equal'> }
  // Updating did not resolve it: read-only banner (11 rules 5, 6).
  | { kind: 'banner'; banner: 'restart-pending' | 'reload-to-update' };

export function decideVersionAction(input: VersionDecisionInput): VersionDecision {
  const relation = compareVersions(input.uiVersion, input.integrationVersion);
  if (relation === 'equal') {
    return { kind: 'continue' };
  }
  // Never reload while the user is editing; offer the manual reload instead (11 rule 5).
  if (!input.updateAttempted && !input.hasUnsavedChanges) {
    return { kind: 'force-update', relation };
  }
  return { kind: 'banner', banner: relation === 'ui-newer' ? 'restart-pending' : 'reload-to-update' };
}
