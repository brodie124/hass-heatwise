/**
 * Observes the WebSocket frames the app sends to Home Assistant, so a journey can assert that a rejected
 * form sent nothing (the UI validates first, 05 IR / FR-012). It only listens: it never answers or mocks.
 */
import { type Page } from '@playwright/test';

export interface CommandLog {
  /** Parsed command messages sent by the page so far, optionally of one `type`. */
  sent(type?: string): Record<string, unknown>[];
}

/** Call BEFORE the first navigation of the page. */
export function trackCommands(page: Page): CommandLog {
  const frames: Record<string, unknown>[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', (event) => {
      const raw = typeof event.payload === 'string' ? event.payload : event.payload.toString('utf8');
      try {
        const parsed: unknown = JSON.parse(raw);
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (message && typeof message === 'object') frames.push(message as Record<string, unknown>);
        }
      } catch {
        // not JSON: ignore
      }
    });
  });
  return {
    sent: (type) => (type === undefined ? frames : frames.filter((f) => f['type'] === type)),
  };
}
