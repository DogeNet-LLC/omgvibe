import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultOptions } from '../src/args';
import { endpointCommand } from '../src/commands/endpoint';
import { login } from '../src/commands/login';
import { velaDiagnostics } from '../src/commands/vela';
import * as endpoints from '../src/core/endpoints';
import * as http from '../src/core/http';
import { isLoopbackHost, isLoopbackUrl, proxyFor, withLoopbackNoProxy } from '../src/core/http';
import * as proc from '../src/core/process';
import { resolveEndpointFor } from '../src/core/session';
import { loadConfig, saveConfig } from '../src/core/store';
import * as ui from '../src/core/ui';
import * as vela from '../src/core/vela';
import { MOCK_KEY, type MockGateway, startMockGateway } from './helpers/mock-gateway';

let root: string;
let env: NodeJS.ProcessEnv;
let gateway: MockGateway;
const options = defaultOptions();

beforeEach(async () => {
  gateway = await startMockGateway();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'omgvibe-vela-'));
  env = {
    OMGVIBE_HOME: root, OMGVELA_HOME: root, HOME: root, PATH: root,
    OMGVIBE_VELA_URL: gateway.url, OHMYGPT_API_KEY: MOCK_KEY, ALL_PROXY: 'http://127.0.0.1:9',
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await gateway.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe('loopback routing', () => {
  it('bypasses proxies only for loopback destinations', () => {
    for (const host of ['localhost', '127.0.0.1', '127.255.20.3', '[::1]']) {
      expect(isLoopbackHost(host)).toBe(true);
      expect(isLoopbackUrl(`http://${host}:123`)).toBe(true);
      expect(proxyFor(new URL(`https://${host}`), env)).toBeNull();
    }
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('127.0.0.1.example')).toBe(false);
    expect(isLoopbackUrl('bad url')).toBe(false);
    expect(proxyFor(new URL('https://other.test'), env)?.port).toBe('9');
  });

  it('merges both spellings without losing existing exclusions or changing the parent', () => {
    const parent = { NO_PROXY: '.example,localhost', no_proxy: 'localhost,other' };
    const child = withLoopbackNoProxy(parent);
    expect(child.NO_PROXY).toBe('.example,localhost,other,127.0.0.1');
    expect(child.no_proxy).toBe(child.NO_PROXY);
    expect(withLoopbackNoProxy(child)).toEqual(child);
    expect(parent.no_proxy).toBe('localhost,other');
  });
});

describe('service discovery and verification', () => {
  it('reads the settings port, honors listen overrides, and converts wildcard addresses', async () => {
    expect(vela.velaDataDir(env)).toBe(root);
    expect(await vela.readVelaConfiguredUrl(env)).toBe(vela.VELA_DEFAULT_URL);
    await fs.writeFile(path.join(root, 'settings.json'), '{"listen":{"port":23456}}');
    expect(await vela.readVelaConfiguredUrl(env)).toBe('http://127.0.0.1:23456');
    for (const host of ['0.0.0.0', '[::]']) {
      expect(await vela.readVelaConfiguredUrl({ ...env, OMGVELA_LISTEN: `${host}:22222` })).toBe('http://127.0.0.1:22222');
    }
    expect(await vela.readVelaConfiguredUrl({ ...env, OMGVELA_LISTEN: 'remote.example:1234' })).toBe('http://127.0.0.1:23456');
    const data = vela.velaDataDir({ HOME: root, XDG_DATA_HOME: root, LOCALAPPDATA: root });
    expect(data).toBe(process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support', 'omgvela') : path.join(root, 'omgvela'));
  });

  it('never falls back to a real daemon after a malformed test URL', async () => {
    const find = vi.spyOn(proc, 'findExecutable');
    const bad = await vela.checkVela({ ...env, OMGVIBE_VELA_URL: 'http://' }, gateway.url);
    expect(bad).toMatchObject({ available: false, reason: 'error' });
    expect(find).not.toHaveBeenCalled();
    expect(gateway.requests).toHaveLength(0);
  });

  it('uses status JSON even with exit 1 and probes the status URL before settings', async () => {
    delete env.OMGVIBE_VELA_URL;
    await fs.mkdir(path.join(root, 'bin'));
    const binary = path.join(root, 'bin', 'omgvela');
    await fs.writeFile(binary, `#!/bin/sh
[ "$*" = "status --json" ] || exit 2
echo '{"baseUrl":"${gateway.url}/v1","primaries":["","",""]}'
exit 1
`, { mode: 0o755 });
    expect(vela.locateVelaBinary(env)).toBe(binary);
    expect(await vela.readVelaStatus(binary, env)).toEqual({ running: true, ready: false, baseUrl: gateway.url + '/v1' });
    expect(await vela.checkVela(env)).toMatchObject({ installed: true, available: true, url: gateway.url, serviceRunning: true });
  });

  it('uses only the daemon port even if an unrelated preferred port answers pong', async () => {
    delete env.OMGVIBE_VELA_URL;
    const other = await startMockGateway({ ping: { error: 'no-upstream' } });
    try {
      await fs.writeFile(path.join(root, 'omgvela'), `#!/bin/sh
echo '{"baseUrl":"${other.url}/v1","primaries":[]}'
exit 1
`, { mode: 0o755 });
      expect(await vela.checkVela(env, gateway.url)).toMatchObject({ available: false, url: other.url, serviceRunning: true });
      expect(gateway.requests).toHaveLength(0);
      expect(other.requests).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  it('honors off and none, and restricts URL overrides to a single unauthenticated probe', async () => {
    for (const flag of ['off', 'none']) {
      expect(await vela.checkVela({ ...env, OMGVIBE_VELA_URL: flag }, gateway.url))
        .toEqual({ available: false, url: vela.VELA_DEFAULT_URL, installed: false, reason: 'not-running' });
    }
    expect(await vela.checkVela({ ...env, OMGVIBE_VELA_URL: 'http://127.0.0.1:9' }, gateway.url))
      .toMatchObject({ available: false, reason: 'not-running' });
    expect(gateway.requests).toHaveLength(0);
    expect(await vela.checkVela(env)).toMatchObject({ available: true, url: gateway.url });
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]).toMatchObject({ method: 'GET', path: '/api/v1/ping' });
    expect(gateway.requests[0]!.headers).not.toHaveProperty('authorization');
    expect(gateway.requests[0]!.headers).not.toHaveProperty('x-api-key');
  });

  it.each([
    { ping: { status: 502 }, reason: 'no-upstream' },
    { ping: { error: 'no-upstream' }, reason: 'no-upstream' },
    { ping: { error: '' }, reason: 'no-upstream' },
    { ping: { message: 'ok' }, reason: 'not-vela' },
    { ping: { status: 404 }, reason: 'not-vela' },
    { ping: { statusCode: 201 }, reason: 'not-vela' },
    { ping: { statusCode: null }, reason: 'not-vela' },
  ])('rejects unhealthy ping $ping', async ({ ping, reason }) => {
    const server = await startMockGateway({ ping });
    try {
      expect(await vela.probeVelaPing(server.url, env)).toMatchObject({ ok: false, reason });
      if (reason === 'no-upstream') {
        const result = await endpoints.probeEndpoint({ id: 'vela', url: server.url }, { env });
        expect(result.latencyMs).toBeNull();
        expect(result.error).toContain('HTTP');
      }
    } finally {
      await server.close();
    }
  });

  it('uses a local binary, checks readiness after install, and handles exit code 3', async () => {
    const file = path.join(root, 'omgvela');
    await fs.writeFile(file, '#!/bin/sh\necho "$*" > "$HOME/args"\nexit "$EXIT"\n', { mode: 0o755 });
    expect(await vela.installVelaService({ ...env, EXIT: '3' })).toEqual({ ok: false, reason: 'unsupported' });
    expect(await vela.installVelaService({ ...env, EXIT: '2' })).toEqual({ ok: false, reason: 'failed' });
    env.EXIT = '0';
    expect(await vela.installVelaService(env)).toMatchObject({ ok: true, check: { available: true, url: gateway.url } });
    expect(await fs.readFile(path.join(root, 'args'), 'utf8')).toBe('service install\n');
    env.OMGVIBE_VELA_URL = 'off';
    expect(await vela.installVelaService(env, { timeoutMs: 15, pollMs: 5 })).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('allows a fresh daemon more than twelve seconds to become ready', async () => {
    vi.spyOn(proc, 'runInteractive').mockResolvedValue(0);
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.spyOn(http, 'httpRequest').mockImplementationOnce(async () => {
      now.mockReturnValue(15_000);
      return { status: 503, body: '', elapsedMs: 0, headers: {} };
    });
    expect(await vela.installVelaService(env, { pollMs: 1 })).toMatchObject({ ok: true });
  });

  it('uses npx when missing and waits for an actual pong', async () => {
    vi.spyOn(proc, 'findExecutable').mockReturnValue(null);
    const run = vi.spyOn(proc, 'runInteractive').mockResolvedValue(0);
    const ping = { error: 'starting' as string | undefined };
    const server = await startMockGateway({ ping });
    env.OMGVIBE_VELA_URL = server.url;
    const timer = setInterval(() => { if (server.requests.length) delete ping.error; }, 5);
    try {
      expect(await vela.installVelaService(env, { pollMs: 10, timeoutMs: 1000 })).toMatchObject({ ok: true });
      expect(run).toHaveBeenCalledWith('npx', ['-y', 'omgvela@latest', 'service', 'install'], env);
      expect(server.requests.length).toBeGreaterThan(1);
    } finally {
      clearInterval(timer);
      await server.close();
    }
  });
});

describe('Vela endpoint selection', () => {
  it('checks every call, honors flag and environment precedence, and fails closed for explicit vela', async () => {
    const config = { vela: true, velaUrl: gateway.url };
    for (const endpoint of [undefined, 'VeLa']) {
      expect(await resolveEndpointFor({ ...options, endpoint }, config, env)).toMatchObject({ source: 'vela', endpoint: { url: gateway.url } });
    }
    env.OHMYGPT_BASE_URL = 'us';
    expect((await resolveEndpointFor(options, config, env)).source).toBe('env');
    expect((await resolveEndpointFor({ ...options, endpoint: 'cn2' }, config, env)).source).toBe('flag');
    expect(gateway.requests).toHaveLength(2);
    env.OMGVIBE_VELA_URL = 'none';
    await expect(resolveEndpointFor({ ...options, endpoint: 'vela' }, config, env)).rejects.toMatchObject({
      hints: [expect.stringContaining('npx omgvela@latest service start')],
    });
  });

  it('persists a changed port only if it came from daemon status', async () => {
    const config = { vela: true, velaUrl: 'http://127.0.0.1:23456' };
    await saveConfig(config, env);
    await resolveEndpointFor(options, config, env);
    expect((await loadConfig(env)).velaUrl).toBe(config.velaUrl);
    delete env.OMGVIBE_VELA_URL;
    await fs.writeFile(path.join(root, 'omgvela'), `#!/bin/sh
echo '{"baseUrl":"${gateway.url}/v1","primaries":["us"]}'
`, { mode: 0o755 });
    expect((await resolveEndpointFor(options, config, env)).endpoint.url).toBe(gateway.url);
    expect((await loadConfig(env)).velaUrl).toBe(gateway.url);
  });

  it('remeasures all six regions on failure and recovers Vela on the next call', async () => {
    const config = { endpoint: vela.VELA_DEFAULT_URL, endpointPinned: true };
    await saveConfig(config, env);
    const probe = vi.spyOn(endpoints, 'probeAll').mockResolvedValue(
      endpoints.ENDPOINTS.map((endpoint, i) => ({ endpoint, latencyMs: 10 - i })),
    );
    const warn = vi.spyOn(ui.note, 'warn').mockImplementation(() => {});
    const down = { ...env, OMGVIBE_VELA_URL: 'off' };
    expect(await resolveEndpointFor(options, config, down)).toMatchObject({ source: 'fallback', endpoint: { id: 'eu' } });
    expect(probe).toHaveBeenCalledWith(endpoints.ENDPOINTS, { env: down });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('six direct endpoints'));
    const saved = await loadConfig(env);
    expect(saved).toMatchObject({ vela: true, endpointPinned: false, endpoint: endpoints.ENDPOINTS[5]!.url });
    probe.mockResolvedValue([]);
    expect((await resolveEndpointFor(options, saved, down)).endpoint.id).toBe('eu');
    expect((await resolveEndpointFor(options, { vela: true }, down)).endpoint).toBe(endpoints.DEFAULT_ENDPOINT);
    expect((await resolveEndpointFor(options, saved, env)).source).toBe('vela');
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('refreshes the direct fallback without turning off Vela in a script (json=%s)', async (json) => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(endpoints, 'probeAll').mockResolvedValue([{ endpoint: endpoints.DEFAULT_ENDPOINT, latencyMs: 5 }]);
    await saveConfig({ vela: true, velaUrl: gateway.url }, env);
    await endpointCommand([], { ...options, yes: true, json }, env);
    expect(await loadConfig(env)).toMatchObject({ vela: true, velaUrl: gateway.url, endpoint: endpoints.DEFAULT_ENDPOINT.url });
    await endpointCommand(['auto'], options, env);
    expect((await loadConfig(env)).vela).toBe(false);
  });

  it('keeps Vela out of auto ranking and supports pinning and non-interactive errors', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const probe = vi.spyOn(endpoints, 'probeAll').mockResolvedValue([{ endpoint: endpoints.DEFAULT_ENDPOINT, latencyMs: 3 }]);
    await endpointCommand(['vela'], { ...options, json: true }, env);
    expect(JSON.parse(String(write.mock.calls.at(-1)?.[0]))).toMatchObject({ current: gateway.url, vela: true });
    expect(await loadConfig(env)).toMatchObject({ vela: true, velaUrl: gateway.url });
    await endpointCommand(['auto'], options, env);
    expect(probe).toHaveBeenCalledWith(endpoints.ENDPOINTS, { env });
    expect(await loadConfig(env)).toMatchObject({ vela: false, endpointPinned: false });
    await endpointCommand(['cn2'], options, env);
    expect(await loadConfig(env)).toMatchObject({ vela: false, endpointPinned: true });
    await expect(endpointCommand(['vela'], options, { ...env, OMGVIBE_VELA_URL: 'off' })).rejects.toMatchObject({
      hints: [vela.VELA_SERVICE_INSTALL_CMD, expect.stringContaining('npx omgvela@latest')],
    });
    write.mockRestore();
  });

  it('checks the exact setup port even when the current Vela is healthy', async () => {
    const resolved = await resolveEndpointFor({ ...options, endpoint: 'vela' }, {}, env);
    const setup = { appliedAt: 1, files: [], vela: true };
    const state = { agents: {
      claude: { ...setup, endpoint: 'http://127.0.0.1:9' },
      codex: { ...setup, endpoint: gateway.url },
    } };
    expect((await velaDiagnostics({}, resolved, state, { ...env, OMGVIBE_VELA_URL: undefined })).stopped).toEqual(['claude']);
  });

  it('uses the pinned non-Vela endpoint for login without testing alternate keys or routes', async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const check = vi.spyOn(vela, 'checkVela');
    await saveConfig({ endpoint: gateway.url, endpointPinned: true }, env);
    await login({ ...options, yes: true }, env);
    expect(check).not.toHaveBeenCalled();
    expect(gateway.requests.map((request) => request.path)).toEqual(['/v1/me']);
  });
});
