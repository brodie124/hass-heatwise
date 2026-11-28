/**
 * Container control through the Docker Engine HTTP API.
 *
 * Same code native (Windows named pipe / Linux socket) and inside the Playwright runner container
 * (docker.sock mounted), so tests can stop/start/restart the HA container without a Docker CLI.
 * Only containers named after the current instance (HW_E2E_NAME) may be controlled.
 */
import { request } from 'node:http';
import type { Instance } from './instance';

const SOCKET_PATH = process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock';

export interface EngineResponse {
  status: number;
  body: string;
}

export function engine(method: string, path: string, body?: unknown, timeoutMs = 120_000): Promise<EngineResponse> {
  return new Promise<EngineResponse>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath: SOCKET_PATH,
        path,
        method,
        timeout: timeoutMs,
        headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Docker Engine ${method} ${path} timed out`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export class ContainerControl {
  constructor(private readonly _inst: Instance) {}

  private async act(action: 'restart' | 'stop' | 'start' | 'kill'): Promise<void> {
    const q = action === 'kill' ? '' : '?t=20';
    const res = await engine('POST', `/containers/${encodeURIComponent(this._inst.container)}/${action}${q}`);
    // 204 ok, 304 already in that state
    if (res.status !== 204 && res.status !== 304) {
      throw new Error(`docker ${action} ${this._inst.container} failed: HTTP ${res.status} ${res.body.slice(0, 200)}`);
    }
  }

  restart(): Promise<void> {
    return this.act('restart');
  }

  stop(): Promise<void> {
    return this.act('stop');
  }

  start(): Promise<void> {
    return this.act('start');
  }

  /** When the container's current run started (Docker `State.StartedAt`), or null when it is not running. */
  async startedAt(): Promise<Date | null> {
    const res = await engine('GET', `/containers/${encodeURIComponent(this._inst.container)}/json`);
    if (res.status !== 200) return null;
    const state = (JSON.parse(res.body) as { State?: { Running?: boolean; StartedAt?: string } }).State;
    return state?.Running && state.StartedAt ? new Date(state.StartedAt) : null;
  }

  async isRunning(): Promise<boolean> {
    const res = await engine('GET', `/containers/${encodeURIComponent(this._inst.container)}/json`);
    if (res.status !== 200) return false;
    return (JSON.parse(res.body) as { State?: { Running?: boolean } }).State?.Running === true;
  }
}
