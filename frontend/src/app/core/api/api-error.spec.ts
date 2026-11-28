import { ERR_CANNOT_CONNECT, ERR_CONNECTION_LOST, ERR_INVALID_AUTH } from 'home-assistant-js-websocket';
import {
  DOMAIN_ERROR_CODES,
  conflictCurrent,
  isConnectionFailure,
  isNotSetUp,
  isRevisionConflict,
  isUnauthorized,
  mapRejection,
  scheduleViolations,
  settingViolations,
} from './api-error';

describe('FR-520 / FR-529 API error mapping', () => {
  it('maps the library connection constants to client codes', () => {
    expect(mapRejection(ERR_CONNECTION_LOST).code).toBe('connection_lost');
    expect(mapRejection(ERR_INVALID_AUTH).code).toBe('auth_invalid');
    expect(mapRejection(ERR_CANNOT_CONNECT).code).toBe('cannot_connect');
  });

  it('unwraps an error result with code, message and data', () => {
    const error = mapRejection({ code: 'invalid_target', message: 'out of range', data: { min: 5 } });
    expect(error).toEqual({ code: 'invalid_target', message: 'out of range', data: { min: 5 } });
  });

  it('unwraps { error: { code } } and recognises a wrapped connection loss', () => {
    expect(mapRejection({ error: { code: 'room_not_found', message: 'x' } }).code).toBe('room_not_found');
    expect(mapRejection({ error: { code: ERR_CONNECTION_LOST } }).code).toBe('connection_lost');
  });

  it('keeps unknown server codes as strings and falls back to unknown_error for anything else', () => {
    expect(mapRejection({ code: 'something_new', message: 'm' }).code).toBe('something_new');
    expect(mapRejection(new Error('boom'))).toEqual({ code: 'unknown_error', message: 'boom', data: null });
    expect(mapRejection('weird').code).toBe('unknown_error');
  });

  it('knows every domain error code of 04 § Conventions', () => {
    for (const code of [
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
    ]) {
      expect(DOMAIN_ERROR_CODES).toContain(code);
    }
  });

  it('FR-520: exposes revision_conflict with the current object from data.current', () => {
    const error = mapRejection({
      code: 'revision_conflict',
      message: 'conflict',
      data: { current: { id: 's1', revision: 7 } },
    });

    expect(isRevisionConflict(error)).toBe(true);
    expect(conflictCurrent<never>(error)).toEqual({ id: 's1', revision: 7 });
    expect(conflictCurrent<never>(mapRejection({ code: 'invalid_target', message: '' }))).toBeNull();
  });

  it('FR-520: exposes invalid_schedule violations {day, index, rule}', () => {
    const error = mapRejection({
      code: 'invalid_schedule',
      message: 'bad',
      data: { violations: [
        { day: 'tue', index: 2, rule: 'min_block_length' },
        { rule: 'malformed' },
      ] },
    });

    expect(scheduleViolations(error)).toEqual([
      { day: 'tue', index: 2, rule: 'min_block_length' },
    ]);
    expect(scheduleViolations(mapRejection({ code: 'invalid_target', message: '' }))).toEqual([]);
  });

  it('FR-202: places a day-level violation (index null) on the first block and drops a malformed-week one', () => {
    const error = mapRejection({
      code: 'invalid_schedule',
      message: 'bad',
      data: { violations: [
        { day: 'thu', index: null, rule: 'SCH-1' },
        { day: 'mon', index: 0, rule: 'SCH-2' },
        { day: '*', index: null, rule: 'SCH-1' },
      ] },
    });

    expect(scheduleViolations(error)).toEqual([
      { day: 'thu', index: 0, rule: 'SCH-1' },
      { day: 'mon', index: 0, rule: 'SCH-2' },
    ]);
  });

  it('exposes invalid_setting violations', () => {
    const error = mapRejection({ code: 'invalid_setting', message: '', data: { violations: [
      { rule: 'range' },
    ] } });
    expect(settingViolations(error)).toEqual([
      { rule: 'range' },
    ]);
  });

  it('FR-529: recognises unauthorized, not-set-up and connection failures', () => {
    expect(isUnauthorized(mapRejection({ code: 'unauthorized', message: '' }))).toBe(true);
    expect(isNotSetUp(mapRejection({ code: 'not_loaded', message: '' }))).toBe(true);
    expect(isNotSetUp(mapRejection({ code: 'unknown_command', message: '' }))).toBe(true);
    expect(isConnectionFailure(mapRejection(ERR_CONNECTION_LOST))).toBe(true);
    expect(isConnectionFailure(mapRejection({ code: 'invalid_target', message: '' }))).toBe(false);
  });
});
