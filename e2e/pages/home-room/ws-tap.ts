/**
 * A passthrough tap on the app's Home Assistant WebSocket (`/api/websocket`) for the journeys that need to *see* or
 * *slow* commands: it records every Heatwise command the page sends and can hold the results of chosen command types
 * (delaying frames) or drop chosen commands before they leave the browser (a lost frame). Nothing is mocked: every
 * frame goes through untouched. While the result of a watched command is held, ALL later frames from Home Assistant
 * are queued behind it in order (a stalled network, so the screen cannot learn the outcome from a pushed event
 * first) and are delivered unchanged on release; Home Assistant and Heatwise really execute the command meanwhile.
 *
 * Install it BEFORE the first navigation (the socket is opened at app start), then `await tap.ready` is not needed:
 * the route is registered when `installWsTap` resolves.
 */
import { expect, type Page, type WebSocketRoute } from '@playwright/test';

export interface SentCommand {
  id: number;
  type: string;
  params: Record<string, unknown>;
  /** Browser time (ms) the frame left the page. */
  at: number;
}

export interface WsTapOptions {
  /** Command types whose results are held until `release()` (e.g. `heatwise/rooms/override/set`). */
  hold?: readonly string[];
  /** Command types that are never forwarded to Home Assistant (the frame is lost). */
  drop?: readonly string[];
}

export class WsTap {
  private readonly _sent: SentCommand[] = [];
  private readonly _queue: string[] = [];
  private _route: WebSocketRoute | null = null;
  private _stalled = false;
  private readonly _routes = new Set<WebSocketRoute>();
  private _blocked = false;
  private _holding: boolean;
  private _hold: Set<string>;
  private _drop: Set<string>;

  constructor(options: WsTapOptions) {
    this._hold = new Set(options.hold ?? []);
    this._drop = new Set(options.drop ?? []);
    this._holding = this._hold.size > 0;
  }

  /** Every Heatwise command the page sent so far, in order. */
  get sent(): readonly SentCommand[] {
    return this._sent;
  }

  /** Commands of one type. */
  sentOf(type: string): SentCommand[] {
    return this._sent.filter((c) => c.type === type);
  }

  /** Asserts that exactly `count` commands of the type stay sent for `forMs` (a negative proof without sleeping). */
  async expectStays(type: string, count: number, forMs = 1_500): Promise<void> {
    // A negative proof has to observe for the whole period: sample every 100 ms (no Playwright wait API fits).
    const until = Date.now() + forMs;
    do {
      expect(this.sentOf(type), `${type} commands sent`).toHaveLength(count);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < until);
  }

  /** Number of server frames currently queued behind a held result (0 = nothing held). */
  get heldCount(): number {
    return this._queue.length;
  }

  /** Delivers every held result (and lets later ones through). */
  release(): void {
    this._holding = false;
    this._stalled = false;
    const route = this._route;
    for (const frame of this._queue.splice(0)) route?.send(frame);
  }

  /**
   * Cuts the connection like a lost network does: the open socket is closed and every reconnect attempt is
   * refused until {@link restoreConnection}. The app goes to "Reconnecting" and disables its controls (IR-08).
   */
  async dropConnection(): Promise<void> {
    this._blocked = true;
    for (const route of this._routes) await route.close({ code: 1006, reason: 'network lost' });
    this._routes.clear();
  }

  /** Lets the app connect again. */
  restoreConnection(): void {
    this._blocked = false;
  }

  /** Starts holding results again (after a release). */
  holdAgain(): void {
    this._holding = true;
  }

  attach(route: WebSocketRoute): void {
    if (this._blocked) {
      void route.close({ code: 1006, reason: 'network lost' });
      return;
    }
    this._routes.add(route);
    this._route = route;
    const server = route.connectToServer();
    const watched = new Map<number, string>();

    route.onMessage((message) => {
      const text = typeof message === 'string' ? message : message.toString();
      let parsed: { id?: number; type?: string } | null = null;
      try {
        parsed = JSON.parse(text) as { id?: number; type?: string };
      } catch {
        parsed = null;
      }
      if (parsed?.type?.startsWith('heatwise/') && typeof parsed.id === 'number') {
        const { id, type, ...params } = parsed as { id: number; type: string } & Record<string, unknown>;
        this._sent.push({ id, type, params, at: Date.now() });
        if (this._drop.has(type)) return;
        if (this._hold.has(type)) {
          watched.set(id, type);
          if (this._holding) this._stalled = true;
        }
      }
      server.send(message);
    });

    // Frames from Home Assistant: queued (in order) while a watched command is stalled, else passed through.
    server.onMessage((message) => {
      if (this._holding && this._stalled) {
        this._queue.push(typeof message === 'string' ? message : message.toString());
        return;
      }
      route.send(message);
    });
  }
}

/** Installs the tap on a page (before its first navigation). */
export async function installWsTap(page: Page, options: WsTapOptions = {}): Promise<WsTap> {
  const tap = new WsTap(options);
  await page.routeWebSocket(/\/api\/websocket$/, (route) => tap.attach(route));
  return tap;
}
