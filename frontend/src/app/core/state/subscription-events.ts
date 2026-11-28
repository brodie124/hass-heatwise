import { SubscriptionEvent } from '../api/models/state';

const EVENT_TYPES: readonly SubscriptionEvent['type'][] = [
  'snapshot',
  'room_state',
  'global_state',
  'config',
  'suggestions',
  'notice',
  'device',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 04 § Subscription events lists event names and payloads but not the envelope. The integration (websocket_api.py)
// sends the HA event message's `event` field as `{ type: <name>, data: <payload> }`; this is the single place that
// knows that wire shape. The parser also accepts `event` as the name key and the payload spread next to the name, so a
// third-party or older server shape still parses. Unknown event names are ignored (forward compatible).
export function parseSubscriptionEvent(raw: unknown): SubscriptionEvent | null {
  if (!isRecord(raw)) {
    return null;
  }
  const name = raw['type'] ?? raw['event'];
  if (typeof name !== 'string' || !EVENT_TYPES.includes(name as SubscriptionEvent['type'])) {
    return null;
  }
  let payload: unknown = raw['data'];
  if (!isRecord(payload)) {
    payload = Object.fromEntries(Object.entries(raw).filter(([
      key,
    ]) => key !== 'type' && key !== 'event'));
  }
  return { type: name, data: payload } as SubscriptionEvent;
}
