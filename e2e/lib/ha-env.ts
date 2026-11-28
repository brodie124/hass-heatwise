/**
 * The running test instance as seen from Node (tests and scripts): sessions, readiness, container control.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { ContainerControl } from './docker';
import { loginWithPassword, type AuthData } from './ha-auth';
import { HaRest } from './ha-rest';
import { HaWs } from './ha-ws';
import { loadCredentials, resolveInstance, type Credentials, type Instance, type Role } from './instance';
import { SEED_SETTLE_S } from './sim-data';
import { setTimeout as sleepMs } from 'node:timers/promises';

/** A REST + WebSocket pair authenticated as one HA user. Close it when done. */
export class HaSession {
  constructor(
    readonly role: Role,
    readonly auth: AuthData,
    readonly rest: HaRest,
    readonly ws: HaWs,
  ) {}

  close(): void {
    this.ws.close();
  }
}

export async function waitUntil<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 120_000,
  intervalMs = 500,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}${lastError ? ` (last error: ${String(lastError)})` : ''}`);
}

export class HaEnv {
  readonly container: ContainerControl;

  constructor(readonly inst: Instance = resolveInstance()) {
    this.container = new ContainerControl(inst);
  }

  /** Credentials from the git-ignored instance.env. Never log them. */
  credentials(role: Role): Credentials {
    return loadCredentials(this.inst)[role];
  }

  /** Fresh sign-in through HA's login flow for the app's client id (a new refresh token each time). */
  login(role: Role): Promise<AuthData> {
    return loginWithPassword(this.inst.origin, this.inst.clientId, this.credentials(role));
  }

  async session(role: Role = 'admin'): Promise<HaSession> {
    const auth = await this.login(role);
    const rest = new HaRest(this.inst.origin, auth.access_token);
    const ws = await HaWs.connect(this.inst.origin, auth.access_token);
    return new HaSession(role, auth, rest, ws);
  }

  /**
   * HTTP server answers (any status): GET /api/onboarding is 200 while onboarding is open and 404 after
   * (HA stops registering the view once onboarded), so only a connection error means "not up".
   */
  async isHttpUp(): Promise<boolean> {
    try {
      const res = await fetch(`${this.inst.origin}/api/onboarding`, { signal: AbortSignal.timeout(3000) });
      return res.status < 500;
    } catch {
      return false;
    }
  }

  async waitForHttp(timeoutMs = 180_000): Promise<void> {
    await waitUntil('Home Assistant HTTP', () => this.isHttpUp(), timeoutMs, 1000);
  }

  /**
   * HA core RUNNING, Heatwise loaded (`heatwise/info` answers) and the rooms past their post-start settle
   * window, so that control commands are applied at once instead of being queued (FR-233, SEED_SETTLE_S).
   * Needs credentials, so it is only usable after bootstrap onboarded the instance.
   */
  async waitReady(timeoutMs = 240_000): Promise<void> {
    await this.waitForHttp(timeoutMs);
    const runningSeenAt = await this.waitLoaded(timeoutMs);
    const startedAt = (await this.container.startedAt())?.getTime() ?? runningSeenAt;
    // Zones are available shortly before RUNNING; the settle window starts there.
    const settledAt = Math.min(startedAt + 25_000, runningSeenAt) + (SEED_SETTLE_S + 3) * 1000;
    const remaining = settledAt - Date.now();
    if (remaining > 0) await sleepMs(remaining);
  }

  /** Waits for RUNNING + Heatwise loaded; returns the time (ms) it was first seen. */
  private async waitLoaded(timeoutMs: number): Promise<number> {
    await waitUntil(
      'Home Assistant RUNNING with Heatwise loaded',
      async () => {
        const s = await this.session('admin');
        try {
          if ((await s.rest.config()).state !== 'RUNNING') return false;
          await s.ws.heatwise('info');
          return true;
        } finally {
          s.close();
        }
      },
      timeoutMs,
      1500,
    );
    return Date.now();
  }

  /** Restarts the HA container (clean stop/start) and waits until it is ready again. */
  async restart(): Promise<void> {
    await this.container.restart();
    await this.waitReady();
  }

  async stop(): Promise<void> {
    await this.container.stop();
  }

  async start(waitForReady = true): Promise<void> {
    await this.container.start();
    if (waitForReady) await this.waitReady();
  }
}
