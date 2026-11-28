import { Injectable } from '@angular/core';

export interface VersionInfo {
  integration_version: string;
  api_version: number;
  min_client_api_version: number;
}

// `kind: 'not-found'` is HA's 404 for an integration that is not installed (04 § API version endpoint).
export type VersionFetchResult = { kind: 'ok'; info: VersionInfo } | { kind: 'not-found' } | { kind: 'error' };

export function parseVersionInfo(body: unknown): VersionInfo | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const v = body as Record<string, unknown>;
  if (typeof v['integration_version'] !== 'string') {
    return null;
  }
  return {
    integration_version: v['integration_version'],
    api_version: typeof v['api_version'] === 'number' ? v['api_version'] : 0,
    min_client_api_version: typeof v['min_client_api_version'] === 'number' ? v['min_client_api_version'] : 0,
  };
}

// The only plain HTTP call of the UI: GET /api/heatwise/version (unauthenticated, no-store). The service worker
// never intercepts /api/* (SW-04, NFR-512). `api_version` is ignored here (11: it does not version WS commands).
@Injectable({ providedIn: 'root' })
export class VersionEndpointService {
  public async fetchAsync(): Promise<VersionFetchResult> {
    try {
      const response = await fetch('/api/heatwise/version', {
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      });
      if (response.status === 404) {
        return { kind: 'not-found' };
      }
      if (!response.ok) {
        return { kind: 'error' };
      }
      const info = parseVersionInfo(await response.json());
      return info === null ? { kind: 'error' } : { kind: 'ok', info };
    } catch {
      return { kind: 'error' };
    }
  }
}
