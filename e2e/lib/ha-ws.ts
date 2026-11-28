/**
 * Minimal Home Assistant WebSocket client (Node's global WebSocket). Used for admin plumbing
 * (users, areas, entity registry, Repairs) and for Heatwise commands from docs/04 § WebSocket commands.
 * Protocol: HA docs "WebSocket API": auth_required -> {type:auth, access_token} -> auth_ok, then
 * {id, type, ...} -> {id, type:"result", success, result|error:{code,message}}.
 */

export class HaWsError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${code}: ${message}`);
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

type EventHandler = (event: unknown) => void;

export class HaWs {
  private _ws!: WebSocket;
  private _nextId = 1;
  private readonly _pending = new Map<number, Pending>();
  private readonly _handlers = new Map<number, EventHandler>();

  private constructor(readonly origin: string) {}

  static async connect(origin: string, accessToken: string): Promise<HaWs> {
    const client = new HaWs(origin);
    await client.open(accessToken);
    return client;
  }

  private open(accessToken: string): Promise<void> {
    const url = `${this.origin.replace(/^http/, 'ws')}/api/websocket`;
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      this._ws = ws;
      ws.addEventListener('error', () => reject(new Error(`WebSocket to ${url} failed`)));
      ws.addEventListener('close', () => {
        for (const p of this._pending.values()) p.reject(new Error('WebSocket closed'));
        this._pending.clear();
      });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        switch (msg['type']) {
          case 'auth_required':
            ws.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
            return;
          case 'auth_ok':
            resolve();
            return;
          case 'auth_invalid':
            reject(new Error('Home Assistant rejected the access token'));
            return;
          case 'result': {
            const pending = this._pending.get(msg['id'] as number);
            if (!pending) return;
            this._pending.delete(msg['id'] as number);
            if (msg['success']) {
              pending.resolve(msg['result']);
            } else {
              const err = (msg['error'] ?? {}) as { code?: string; message?: string; data?: unknown };
              pending.reject(new HaWsError(err.code ?? 'unknown_error', err.message ?? '', err.data));
            }
            return;
          }
          case 'event':
            this._handlers.get(msg['id'] as number)?.(msg['event']);
            return;
          default:
        }
      });
    });
  }

  /** Sends one command and resolves with its result (rejects with HaWsError on `success: false`). */
  send<T = unknown>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    const id = this._nextId++;
    return new Promise<T>((resolve, reject) => {
      this._pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this._ws.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  /** Starts a subscription; the returned function unsubscribes. */
  async subscribe(
    type: string,
    payload: Record<string, unknown>,
    onEvent: EventHandler,
  ): Promise<() => Promise<void>> {
    const id = this._nextId++;
    this._handlers.set(id, onEvent);
    await new Promise<void>((resolve, reject) => {
      this._pending.set(id, { resolve: () => resolve(), reject });
      this._ws.send(JSON.stringify({ id, type, ...payload }));
    });
    return async () => {
      this._handlers.delete(id);
      await this.send('unsubscribe_events', { subscription: id });
    };
  }

  close(): void {
    this._ws.close();
  }

  // ---- Home Assistant admin helpers (verified against HA 2026.11 core) ----

  /** config/auth/create; non-admin users get group `system-users`, read-only `system-read-only`. */
  async createUser(name: string, groupId: 'system-admin' | 'system-users' | 'system-read-only'): Promise<string> {
    const res = await this.send<{ user: { id: string } }>('config/auth/create', { name, group_ids: [groupId] });
    return res.user.id;
  }

  /** config/auth_provider/homeassistant/create: gives the user a username/password login. */
  async setUserPassword(userId: string, username: string, password: string): Promise<void> {
    await this.send('config/auth_provider/homeassistant/create', { user_id: userId, username, password });
  }

  /** config/area_registry/create -> area_id. */
  async createArea(name: string): Promise<string> {
    const res = await this.send<{ area_id: string }>('config/area_registry/create', { name });
    return res.area_id;
  }

  /** config/entity_registry/update with area_id (null clears it). */
  async assignArea(entityId: string, areaId: string | null): Promise<void> {
    await this.send('config/entity_registry/update', { entity_id: entityId, area_id: areaId });
  }

  /** repairs/list_issues -> issues (the Repairs panel's source). */
  async repairsIssues(): Promise<RepairsIssue[]> {
    const res = await this.send<{ issues: RepairsIssue[] }>('repairs/list_issues');
    return res.issues;
  }

  async heatwise<T = unknown>(command: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.send<T>(command.startsWith('heatwise/') ? command : `heatwise/${command}`, params);
  }
}

export interface RepairsIssue {
  issue_id: string;
  domain: string;
  severity: string;
  is_fixable: boolean;
  ignored: boolean;
  translation_key?: string;
  breaks_in_ha_version?: string | null;
}
