import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { normalizeBaseUrl } from './endpoints';
import { readJson } from './fsx';
import { HttpError, httpRequest, isLoopbackUrl, parseJson } from './http';
import { capture, findExecutable, runInteractive } from './process';
import type { Config } from './store';

export const VELA_DEFAULT_PORT = 22333;
export const VELA_DEFAULT_URL = `http://127.0.0.1:${VELA_DEFAULT_PORT}`;
export const VELA_NPM_PKG = 'omgvela@latest';
export const VELA_SERVICE_INSTALL_CMD = `npx ${VELA_NPM_PKG} service install`;
export const VELA_REPO_URL = 'https://github.com/DogeNet-LLC/omgvela';

export function velaDataDir(env: NodeJS.ProcessEnv): string {
  if (env.OMGVELA_HOME) return env.OMGVELA_HOME;
  const home = env.HOME || homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'omgvela');
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'omgvela');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'omgvela');
}

/** Never adopt a remote URL from local service discovery. */
function localUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = '127.0.0.1';
    if (url.port !== '0' && isLoopbackUrl(url)) return normalizeBaseUrl(url.href);
  } catch {
    // Ignore stale or incomplete settings.
  }
  return undefined;
}

export function isVelaUrl(url: string, config?: Config): boolean {
  const local = localUrl(url);
  if (!local) return false;
  const { port, pathname } = new URL(local);
  return local === localUrl(config?.velaUrl) || (port === String(VELA_DEFAULT_PORT) && pathname === '/');
}

export function configuredVelaUrl(config: Config): string | undefined {
  if (config.vela) return config.velaUrl || VELA_DEFAULT_URL;
  if (config.endpointPinned && config.endpoint && isVelaUrl(config.endpoint, config)) return config.endpoint;
  return undefined;
}

export function enableVela(config: Config, url: string): void {
  if (config.endpoint && (config.endpoint === url || isVelaUrl(config.endpoint, config))) delete config.endpoint;
  config.vela = true;
  config.velaUrl = url;
  config.endpointPinned = false;
}

export async function readVelaConfiguredUrl(env: NodeJS.ProcessEnv): Promise<string> {
  const listen = env.OMGVELA_LISTEN?.trim();
  if (listen) {
    const url = localUrl(listen.includes('://') ? listen : `http://${listen}`);
    if (url) return url;
  }
  const settings = await readJson<{ listen?: { port?: number } }>(path.join(velaDataDir(env), 'settings.json')).catch(() => null);
  const port = settings?.listen?.port;
  return port && Number.isInteger(port) && port > 0 && port <= 65535 ? `http://127.0.0.1:${port}` : VELA_DEFAULT_URL;
}

export function locateVelaBinary(env: NodeJS.ProcessEnv): string | null {
  const dirs = [path.join(velaDataDir(env), 'bin')];
  if (process.platform === 'linux') dirs.push('/usr/local/lib/omgvela');
  return findExecutable(['omgvela'], env, dirs, false);
}

interface ServiceStatus {
  baseUrl: string;
  running: boolean;
  ready: boolean;
}

export async function readVelaStatus(binary: string, env: NodeJS.ProcessEnv, timeoutMs = 2500): Promise<ServiceStatus | null> {
  const result = await capture(binary, ['status', '--json'], { env, timeoutMs });
  // A running daemon without a primary prints status and exits with code 1.
  if (result.code !== 0 && result.code !== 1) return null;
  try {
    const status: { baseUrl?: string; running?: boolean; primaries?: string[] } = JSON.parse(result.stdout);
    if (typeof status?.baseUrl !== 'string') return null;
    return {
      baseUrl: status.baseUrl,
      running: status.running !== false,
      ready: Array.isArray(status.primaries) && status.primaries.some(Boolean),
    };
  } catch {
    return null;
  }
}

type Failure = 'no-upstream' | 'not-running' | 'not-vela' | 'error';
type Ping = { ok: true; latencyMs: number } | { ok: false; reason: Failure; error: string };

/** An open local port alone says nothing about connectivity to OhMyGPT. */
export async function probeVelaPing(url: string, env: NodeJS.ProcessEnv, timeoutMs = 2000): Promise<Ping> {
  try {
    const response = await httpRequest(`${normalizeBaseUrl(url)}/api/v1/ping`, { env, timeoutMs });
    const header = response.headers['x-omgvela-error'];
    if (header !== undefined || response.status >= 500) {
      return { ok: false, reason: 'no-upstream', error: header ? String(header) : `HTTP ${response.status}` };
    }
    const parsed = parseJson<{ message?: string; statusCode?: number }>(response);
    if (response.status !== 200 || parsed?.statusCode !== 200 || parsed.message !== 'pong') {
      return { ok: false, reason: 'not-vela', error: `HTTP ${response.status}, expected pong` };
    }
    return { ok: true, latencyMs: Math.round(response.elapsedMs) };
  } catch (cause) {
    const stopped = cause instanceof HttpError && cause.code === 'ECONNREFUSED';
    return { ok: false, reason: stopped ? 'not-running' : 'error', error: cause instanceof Error ? cause.message : String(cause) };
  }
}

export interface VelaStatus {
  available: boolean;
  url: string;
  latencyMs?: number;
  installed: boolean;
  serviceRunning?: boolean;
  /** Loopback address reported by the local daemon's control interface. */
  serviceUrl?: string;
  reason?: Failure;
  error?: string;
}

export function needsVelaDoctor(check: VelaStatus): boolean {
  return !check.available && (check.serviceRunning === true || check.reason === 'no-upstream');
}

export async function checkVela(env: NodeJS.ProcessEnv, preferredUrl?: string, deadline = Infinity): Promise<VelaStatus> {
  const override = env.OMGVIBE_VELA_URL?.trim();
  if (override === 'off' || override === 'none') {
    return { available: false, url: VELA_DEFAULT_URL, installed: false, reason: 'not-running' };
  }
  let candidate: string | undefined;
  if (override) {
    try {
      candidate = normalizeBaseUrl(override);
    } catch {
      return { available: false, url: override, installed: false, reason: 'error', error: 'Invalid Vela URL' };
    }
  }
  const timeout = (max: number): number => Math.max(1, Math.min(max, deadline - Date.now()));
  const binary = override ? null : locateVelaBinary(env);
  const status = binary ? await readVelaStatus(binary, env, timeout(2500)) : null;
  const serviceUrl = localUrl(status?.baseUrl);
  // A daemon-reported address takes precedence. Never switch a saved port by guessing.
  const fixed = candidate ?? serviceUrl ?? localUrl(preferredUrl);
  const urls = fixed ? [fixed] : [await readVelaConfiguredUrl(env), VELA_DEFAULT_URL];
  let failed: VelaStatus | undefined;
  for (const url of new Set(urls)) {
    if (failed && Date.now() >= deadline) break;
    const ping = await probeVelaPing(url, env, timeout(2000));
    if (ping.ok) return { available: true, url, serviceUrl, latencyMs: ping.latencyMs, installed: !!binary, serviceRunning: true };
    const running = status?.running || ping.reason === 'no-upstream';
    const reason = status?.running && !status.ready && url === serviceUrl ? 'no-upstream' : ping.reason;
    const failure: VelaStatus = { available: false, url, serviceUrl, installed: !!binary, serviceRunning: running, reason, error: ping.error };
    if (running) return failure;
    failed ??= failure;
  }
  return failed!;
}

type InstallResult =
  | { ok: true; check: VelaStatus }
  | { ok: false; reason: 'unsupported' | 'failed' | 'unavailable'; check?: VelaStatus };

export async function installVelaService(
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<InstallResult> {
  const binary = locateVelaBinary(env);
  const args = binary ? [] : ['-y', VELA_NPM_PKG];
  const code = await runInteractive(binary ?? 'npx', [...args, 'service', 'install'], env).catch(() => null);
  if (code !== 0) return { ok: false, reason: code === 3 ? 'unsupported' : 'failed' };

  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  let check: VelaStatus;
  do {
    check = await checkVela(env, undefined, deadline);
    if (check.available) return { ok: true, check };
    const remaining = deadline - Date.now();
    if (remaining > 0) await sleep(Math.min(options.pollMs ?? 500, remaining));
  } while (Date.now() < deadline);
  return { ok: false, reason: 'unavailable', check };
}
