import { ERR_CANNOT_CONNECT, ERR_CONNECTION_LOST, ERR_INVALID_AUTH } from 'home-assistant-js-websocket';
import { Violation, WEEKDAYS, Weekday } from './models/common';
import { Room, Schedule, ScheduleViolation } from './models/config';

// Standard HA codes plus the domain codes of 04 § Conventions. Anything else is carried as a string.
export const STANDARD_ERROR_CODES = [
  'unauthorized',
  'invalid_format',
  'not_found',
  'home_assistant_error',
  'unknown_error',
  'timeout',
  'unknown_command',
] as const;

export const DOMAIN_ERROR_CODES = [
  'not_loaded',
  'room_not_found',
  'schedule_not_found',
  'device_not_found',
  'suggestion_not_found',
  'invalid_schedule',
  'invalid_target',
  'invalid_setting',
  'zone_in_use',
  'entity_not_eligible',
  'name_conflict',
  'revision_conflict',
  'room_disabled',
  'phase_disabled',
  'pairing_expired',
  'pairing_not_pending',
  'invalid_owner',
  'import_invalid',
  'import_unsupported_version',
  'ui_version_mismatch',
] as const;

// Client-side codes produced here, never sent by the server.
export const CLIENT_ERROR_CODES = [
  'not_connected',
  'not_live',
  'connection_lost',
  'command_timeout',
  'auth_invalid',
  'cannot_connect',
  // A queued command replaced by a newer one for the same room (IR-07); screens show nothing for it.
  'superseded',
] as const;

export type ApiErrorCode =
  (typeof STANDARD_ERROR_CODES)[number] | (typeof DOMAIN_ERROR_CODES)[number] | (typeof CLIENT_ERROR_CODES)[number];

export interface ApiError {
  // Known codes are typed; an unknown server code is kept as a plain string.
  code: ApiErrorCode | (string & {});
  message: string;
  data: Record<string, unknown> | null;
}

export type ApiResult<T> = { ok: true; value: T } | { ok: false; error: ApiError };

export function success<T>(value: T): ApiResult<T> {
  return { ok: true, value };
}

export function failure<T = never>(
  code: ApiError['code'],
  message = code,
  data: Record<string, unknown> | null = null,
): ApiResult<T> {
  return { ok: false, error: { code, message, data } };
}

interface WireError {
  code?: unknown;
  message?: unknown;
  data?: unknown;
  error?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Maps whatever home-assistant-js-websocket rejects with into an ApiError.
//  - HA error result: { code: 'invalid_schedule', message, data? }
//  - Library constants: ERR_CONNECTION_LOST (3), ERR_INVALID_AUTH (2), ERR_CANNOT_CONNECT (1), also wrapped as { error: { code } }
//  - Anything else (Error, string): unknown_error.
export function mapRejection(rejection: unknown): ApiError {
  if (rejection === ERR_CONNECTION_LOST)
    return { code: 'connection_lost', message: 'Connection lost', data: null };

  if (rejection === ERR_INVALID_AUTH)
    return { code: 'auth_invalid', message: 'Invalid authentication', data: null };

  if (rejection === ERR_CANNOT_CONNECT)
    return { code: 'cannot_connect', message: 'Cannot connect', data: null };

  if (isRecord(rejection)) {
    const wire = rejection as WireError;
    // The library wraps result errors; unwrap `{ error: { code, message } }` once.
    if (isRecord(wire.error) && wire.code === undefined)
      return mapRejection(wire.error);

    if (wire.code === ERR_CONNECTION_LOST)
      return { code: 'connection_lost', message: 'Connection lost', data: null };

    if (typeof wire.code === 'string') {
      return {
        code: wire.code,
        message: typeof wire.message === 'string' ? wire.message : wire.code,
        data: isRecord(wire.data) ? wire.data : null,
      };
    }
  }

  const message = rejection instanceof Error ? rejection.message : 'Unknown error';
  return { code: 'unknown_error', message, data: null };
}

export const isRevisionConflict = (error: ApiError): boolean => error.code === 'revision_conflict';
export const isUnauthorized = (error: ApiError): boolean => error.code === 'unauthorized';
export const isInvalidSchedule = (error: ApiError): boolean => error.code === 'invalid_schedule';

// True for errors that mean "the integration is absent or not loaded" (NotSetUp, S-08).
export const isNotSetUp = (error: ApiError): boolean => error.code === 'not_loaded' || error.code === 'unknown_command';

// True when the command was never applied or its fate is unknown: connection-level failures.
export const isConnectionFailure = (error: ApiError): boolean =>
  error.code === 'connection_lost'
  || error.code === 'not_connected'
  || error.code === 'not_live'
  || error.code === 'cannot_connect'
  || error.code === 'command_timeout';

// `revision_conflict` carries the current object in `data.current` (Room or Schedule).
export function conflictCurrent<T extends Room | Schedule>(error: ApiError): T | null {
  if (!isRevisionConflict(error) || !isRecord(error.data?.['current']))
    return null;

  return error.data['current'] as unknown as T;
}

function readViolations(error: ApiError): Violation[] {
  const raw = error.data?.['violations'];
  if (!Array.isArray(raw))
    return [];

  return raw.filter(isRecord).map(item => item as unknown as Violation);
}

// `invalid_schedule` data.violations[] = { day, index, rule } (04 § Conventions). The server's `index` is the 0-based
// block index; it is `null` for a day-level problem (for example a missing day, SCH-1), which is shown against the day's
// first block. A violation without a real weekday (`"*"`, the week itself was malformed) cannot be placed and is dropped.
export function scheduleViolations(error: ApiError): ScheduleViolation[] {
  if (!isInvalidSchedule(error))
    return [];

  return readViolations(error)
    .filter(v => WEEKDAYS.includes(v.day as Weekday))
    .map(v => ({ ...v, day: v.day as Weekday, index: typeof v.index === 'number' ? v.index : 0 }));
}

// `invalid_setting` data.violations[].
export function settingViolations(error: ApiError): Violation[] {
  return error.code === 'invalid_setting' ? readViolations(error) : [];
}
