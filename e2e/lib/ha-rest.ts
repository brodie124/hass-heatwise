/** Home Assistant REST client for tests and bootstrap (token-based; never logs the token). */

export class HaRestError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly body: string,
  ) {
    super(`${method} ${path} -> HTTP ${status}${body ? `: ${body.slice(0, 300)}` : ''}`);
  }
}

export interface EntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown> & {
    temperature?: number | null;
    current_temperature?: number | null;
    hvac_action?: string;
    friendly_name?: string;
  };
  last_changed: string;
  last_updated: string;
}

export class HaRest {
  /** `token` may be a function so that long-lived clients can refresh. */
  constructor(
    readonly origin: string,
    private readonly _token: string | (() => string),
  ) {}

  private get token(): string {
    return typeof this._token === 'function' ? this._token() : this._token;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new HaRestError(res.status, method, path, text);
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  /** GET /api/states/<entity_id>; null when the entity does not exist. */
  async state(entityId: string): Promise<EntityState | null> {
    try {
      return await this.request<EntityState>('GET', `/api/states/${entityId}`);
    } catch (e) {
      if (e instanceof HaRestError && e.status === 404) return null;
      throw e;
    }
  }

  async requireState(entityId: string): Promise<EntityState> {
    const s = await this.state(entityId);
    if (s === null) throw new Error(`entity ${entityId} does not exist`);
    return s;
  }

  states(): Promise<EntityState[]> {
    return this.request<EntityState[]>('GET', '/api/states');
  }

  /** POST /api/services/<domain>/<service>; returns the changed states. */
  callService(domain: string, service: string, data: Record<string, unknown> = {}): Promise<EntityState[]> {
    return this.request<EntityState[]>('POST', `/api/services/${domain}/${service}`, data);
  }

  /** Moves a simulated room temperature (input_number.<key>_temp, see the config template). */
  setInputNumber(entityId: string, value: number): Promise<EntityState[]> {
    return this.callService('input_number', 'set_value', { entity_id: entityId, value });
  }

  setInputBoolean(entityId: string, on: boolean): Promise<EntityState[]> {
    return this.callService('input_boolean', on ? 'turn_on' : 'turn_off', { entity_id: entityId });
  }

  /** Sets a zone's target like the thermostat's own UI would (an "on-device" style change). */
  setClimateTarget(entityId: string, temperature: number): Promise<EntityState[]> {
    return this.callService('climate', 'set_temperature', { entity_id: entityId, temperature });
  }

  /**
   * POST /api/states/<entity_id>: writes the state machine directly. Used to make an entity
   * "unavailable" for as long as the owning integration does not write it again (a generic_thermostat
   * rewrites its state on its next update; restoreEntity forces that).
   */
  async setEntityState(entityId: string, state: string, attributes?: Record<string, unknown>): Promise<void> {
    const current = await this.state(entityId);
    await this.request('POST', `/api/states/${entityId}`, {
      state,
      attributes: attributes ?? current?.attributes ?? {},
    });
  }

  /**
   * Marks an entity unavailable in the state machine and returns a function that puts its previous
   * state and attributes back (call it in a finally block, or run env:reset afterwards).
   */
  async makeUnavailable(entityId: string): Promise<() => Promise<void>> {
    const before = await this.requireState(entityId);
    await this.setEntityState(entityId, 'unavailable');
    return () => this.setEntityState(entityId, before.state, before.attributes);
  }

  config(): Promise<{ state: string; version: string; unit_system: Record<string, string>; time_zone: string }> {
    return this.request('GET', '/api/config');
  }
}
