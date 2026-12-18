import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import * as clack from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as agents from '../src/agents';
import { defaultOptions } from '../src/args';
import { pickModel } from '../src/commands/common';
import { endpointCommand } from '../src/commands/endpoint';
import { hub } from '../src/commands/hub';
import * as launch from '../src/commands/launch';
import { login } from '../src/commands/login';
import { setupCommand } from '../src/commands/setup';
import { DEFAULT_FLASH_MODEL, loadCatalog } from '../src/core/catalog';
import * as endpoints from '../src/core/endpoints';
import * as fsx from '../src/core/fsx';
import * as keyPrompt from '../src/core/key-prompt';
import * as proc from '../src/core/process';
import { loadConfig, rememberModel, saveConfig, updateConfig } from '../src/core/store';
import * as ui from '../src/core/ui';
import * as vela from '../src/core/vela';
import { zh } from '../src/i18n/zh';
import { MOCK_KEY, type MockGateway, startMockGateway } from './helpers/mock-gateway';

vi.mock('@clack/prompts', () => ({
  isCancel: () => false,
  intro: vi.fn(), outro: vi.fn(), note: vi.fn(),
  log: { info: vi.fn(), message: vi.fn(), success: vi.fn(), warn: vi.fn(), step: vi.fn() },
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  confirm: vi.fn(), select: vi.fn(), autocomplete: vi.fn(),
}));

let root: string;
let env: NodeJS.ProcessEnv;
let gateway: MockGateway;
const options = { ...defaultOptions(), key: MOCK_KEY };

beforeEach(async () => {
  vi.clearAllMocks();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'omgvibe-choices-'));
  gateway = await startMockGateway();
  env = { OMGVIBE_HOME: root, OMGVIBE_USER_HOME: root, OMGVIBE_VELA_URL: 'off', PATH: root };
  vi.spyOn(ui, 'isInteractive').mockReturnValue(true);
  vi.spyOn(agents, 'locate').mockReturnValue(null);
  vi.spyOn(endpoints, 'probeAll').mockResolvedValue([{ endpoint: { id: 'us', url: gateway.url }, latencyMs: 12 }]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await gateway.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe('interactive Vela setup', () => {
  it.each([{ serviceRunning: true }, { reason: 'no-upstream' as const }])('diagnoses a running proxy without offering installation (%o)', async (failure) => {
    vi.spyOn(vela, 'checkVela').mockResolvedValue({ available: false, installed: true, url: vela.VELA_DEFAULT_URL, ...failure });
    const install = vi.spyOn(vela, 'installVelaService').mockResolvedValue({ ok: false, reason: 'failed' });
    const warn = vi.spyOn(ui.note, 'warn').mockImplementation(() => {});
    await login(options, env);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('npx omgvela@latest doctor'));
    await expect(endpointCommand(['vela'], options, env)).rejects.toThrow('npx omgvela@latest doctor');
    vi.mocked(clack.select).mockResolvedValueOnce('auto');
    await endpointCommand([], options, env);
    expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining(vela.VELA_DEFAULT_URL));
    expect(install).not.toHaveBeenCalled();
    expect(clack.confirm).not.toHaveBeenCalled();
    expect((await loadConfig(env)).velaOffered).toBeUndefined();
  });

  it('adopts a healthy proxy without probing regions or prompting', async () => {
    env.OMGVIBE_VELA_URL = gateway.url;
    await login(options, env);
    expect(gateway.requests.map(({ path }) => path)).toEqual(['/api/v1/ping', '/v1/me']);
    expect(endpoints.probeAll).not.toHaveBeenCalled();
    expect(clack.confirm).not.toHaveBeenCalled();
    expect(await loadConfig(env)).toMatchObject({ vela: true, velaUrl: gateway.url });
  });

  it('saves the measured region and key before offering Vela, then remembers a decline', async () => {
    vi.mocked(clack.confirm).mockResolvedValue(false);
    await login(options, env);
    expect(clack.confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: true }));
    expect(await loadConfig(env)).toMatchObject({ apiKey: MOCK_KEY, endpoint: gateway.url, velaOffered: true });
    expect(clack.log.message).toHaveBeenCalledWith(expect.stringContaining('endpoint vela'));
    await login(options, env);
    expect(clack.confirm).toHaveBeenCalledTimes(1);
  });

  it('adopts only the verified URL and keeps the regional fallback', async () => {
    vi.mocked(clack.confirm).mockResolvedValue(true);
    const url = 'http://127.0.0.1:34567';
    vi.spyOn(vela, 'installVelaService').mockImplementation(async () => {
      expect(await loadConfig(env)).toMatchObject({ apiKey: MOCK_KEY, endpoint: gateway.url });
      return { ok: true, check: { url, available: true, installed: true } };
    });
    expect((await login(options, env)).endpoint).toBe(url);
    expect(await loadConfig(env)).toMatchObject({ endpoint: gateway.url, vela: true, velaOffered: true, velaUrl: url });
  });

  it.each(['unsupported', 'failed', 'unavailable'] as const)('keeps the regional endpoint after %s', async (reason) => {
    vi.mocked(clack.confirm).mockResolvedValue(true);
    vi.spyOn(vela, 'installVelaService').mockResolvedValue({ ok: false, reason });
    await login(options, env);
    expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('npx omgvela@latest'));
    const config = await loadConfig(env);
    expect(config.endpoint).toBe(gateway.url);
    expect(config.vela).toBeFalsy();
    expect(config.velaOffered).toBe(true);
  });

  it('offers install from the endpoint picker and shows live latency when running', async () => {
    vi.mocked(clack.select).mockResolvedValue('vela');
    vi.mocked(clack.confirm).mockResolvedValue(true);
    const install = vi.spyOn(vela, 'installVelaService').mockResolvedValue({
      ok: true, check: { url: gateway.url, available: true, installed: true },
    });
    await endpointCommand([], options, env);
    expect(install).toHaveBeenCalledOnce();
    expect(await loadConfig(env)).toMatchObject({ vela: true, velaUrl: gateway.url });
    env.OMGVIBE_VELA_URL = gateway.url;
    vi.mocked(clack.select).mockResolvedValue('auto');
    await endpointCommand([], options, env);
    expect(clack.select).toHaveBeenLastCalledWith(expect.objectContaining({
      initialValue: 'vela',
      options: expect.arrayContaining([expect.objectContaining({ value: 'vela', hint: expect.stringContaining('ms') })]),
    }));
    expect((await loadConfig(env)).vela).toBe(false);
  });
});

describe('remembering models', () => {
  const snapshot = 'deepseek/deepseek-v4.1-flash-1017';
  it('migrates the six old defaults once, deduplicates recents, and honors subsequent choices', async () => {
    await saveConfig({
      models: Object.fromEntries(agents.AGENTS.map(({ id }) => [id, snapshot])),
      recentModels: [snapshot, 'other', DEFAULT_FLASH_MODEL],
    }, env);
    const config = await loadConfig(env);
    expect(config.models).toEqual({ claude: DEFAULT_FLASH_MODEL, codex: snapshot });
    expect((await loadConfig(env)).models?.claude).toBe(DEFAULT_FLASH_MODEL);
    expect(config.recentModels).toEqual([DEFAULT_FLASH_MODEL, 'other']);
    expect(config.migrations).toContain('default-flash-1017-to-rolling');
    await updateConfig((current) => rememberModel(current, 'claude', snapshot), env);
    expect((await loadConfig(env)).models?.claude).toBe(snapshot);
    await updateConfig((current) => rememberModel(current, 'pi', snapshot), env);
    expect((await loadConfig(env)).models?.pi).toBe(snapshot);
  });

  it('uses migrated settings even if the file cannot be replaced, but reports explicit write errors', async () => {
    await saveConfig({ apiKey: MOCK_KEY, models: { claude: snapshot } }, env);
    vi.spyOn(fsx, 'writeJsonAtomic').mockRejectedValue(new Error('read-only'));
    expect(await loadConfig(env)).toMatchObject({ apiKey: MOCK_KEY, models: { claude: DEFAULT_FLASH_MODEL } });
    await expect(updateConfig((config) => { config.lang = 'ja'; }, env)).rejects.toThrow('read-only');
  });

  it('leaves an explicit snapshot intact even on a new installation', async () => {
    await updateConfig((config) => rememberModel(config, 'pi', snapshot), env);
    expect((await loadConfig(env)).models?.pi).toBe(snapshot);
  });

  it('keeps native first with a prominent rolling recommendation and returns its canonical entry', async () => {
    const catalog = await loadCatalog({ endpoint: gateway.url, env });
    vi.mocked(clack.autocomplete).mockResolvedValue(DEFAULT_FLASH_MODEL);
    const chosen = await pickModel(agents.findAgent('claude')!, catalog, { recentModels: ['openai/gpt-5.5'] });
    expect(chosen).toMatchObject({ id: DEFAULT_FLASH_MODEL, entry: { id: 'deepseek/deepseek-v4.1-flash-1214' } });
    const prompt = vi.mocked(clack.autocomplete).mock.calls[0]![0];
    if (!Array.isArray(prompt.options)) throw new Error('Expected picker options');
    expect(prompt.initialValue).toBe(prompt.options[0]!.value);
    expect(prompt.options[0]!.label).toContain('Let Claude Code choose');
    expect(prompt.options[1]).toMatchObject({ label: DEFAULT_FLASH_MODEL, hint: expect.stringMatching(/Flash 1214.*1M.*recommended/) });
  });

  it('clears the remembered override when setup chooses native', async () => {
    env.OHMYGPT_BASE_URL = gateway.url;
    await updateConfig((config) => rememberModel(config, 'claude', DEFAULT_FLASH_MODEL), env);
    vi.mocked(clack.autocomplete).mockImplementation(async ({ options }) => Array.isArray(options) && options[0]!.value);
    vi.mocked(clack.confirm).mockResolvedValue(true);
    await setupCommand(['claude'], options, env);
    expect((await loadConfig(env)).models?.claude).toBeUndefined();
  });

  it('accepting the hub default leaves no override, while changing it persists the alias', async () => {
    env.OHMYGPT_BASE_URL = gateway.url;
    vi.spyOn(agents, 'detectAll').mockResolvedValue([]);
    vi.spyOn(launch, 'launch').mockResolvedValue(0);
    for (const model of ['openai/gpt-6.3-astra', DEFAULT_FLASH_MODEL]) {
      vi.mocked(clack.select).mockResolvedValueOnce('launch').mockResolvedValueOnce('codex');
      vi.mocked(clack.autocomplete).mockResolvedValue(model);
      await hub(options, env);
      expect((await loadConfig(env)).models?.codex).toBe(model === DEFAULT_FLASH_MODEL ? model : undefined);
    }
  });
});

describe('one endpoint check per action', () => {
  it.each(['hub', 'launch', 'setup'])('shares the fallback with %s after sign-in', async (action) => {
    await saveConfig({ vela: true, velaUrl: vela.VELA_DEFAULT_URL }, env);
    const check = vi.spyOn(vela, 'checkVela');
    const warn = vi.spyOn(ui.note, 'warn').mockImplementation(() => {});
    vi.spyOn(keyPrompt, 'askForKey').mockResolvedValue(MOCK_KEY);
    vi.spyOn(agents, 'detectAll').mockResolvedValue([]);
    vi.spyOn(agents, 'readVersion').mockResolvedValue(undefined);
    vi.mocked(agents.locate).mockReturnValue('codex');
    const run = vi.spyOn(proc, 'runInteractive').mockResolvedValue(0);
    vi.mocked(clack.autocomplete).mockResolvedValue('openai/gpt-6.3-astra');
    vi.mocked(clack.confirm).mockResolvedValue(true);
    const opts = { ...defaultOptions(), browser: false };
    if (action === 'hub') {
      vi.mocked(clack.select).mockResolvedValueOnce('launch').mockResolvedValueOnce('codex');
      await hub(opts, env);
    } else if (action === 'launch') {
      await launch.launch(agents.findAgent('codex')!, [], opts, env);
    } else {
      await setupCommand(['codex'], opts, env);
    }
    expect(check).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(endpoints.probeAll).toHaveBeenCalledTimes(1);
    expect(gateway.requests.map(({ path }) => path)).toEqual(['/v1/me', '/v1/models']);
    if (action !== 'setup') expect(run).toHaveBeenCalledOnce();
  });

  it('does not turn a stale remembered choice into a pinned default', async () => {
    env.OHMYGPT_BASE_URL = gateway.url;
    await saveConfig({ models: { codex: 'gone/retired' } }, env);
    vi.spyOn(agents, 'detectAll').mockResolvedValue([]);
    vi.spyOn(launch, 'launch').mockResolvedValue(0);
    vi.mocked(clack.select).mockResolvedValueOnce('launch').mockResolvedValueOnce('codex');
    vi.mocked(clack.autocomplete).mockImplementationOnce(async ({ initialValue }) => initialValue);
    await hub(options, env);
    expect(launch.launch).toHaveBeenCalledWith(expect.anything(), [], expect.objectContaining({ model: 'openai/gpt-6.3-astra' }), env, expect.anything());
    const config = await loadConfig(env);
    expect(config.models?.codex).not.toBe('openai/gpt-6.3-astra');
    expect(config.recentModels).toBeUndefined();
  });
});

it('uses the same Chinese Key terminology in help and diagnostics', () => {
  for (const message of [zh.helpOptNoBrowser, zh.doctorHintLimit('url'), zh.doctorHintAccess('url')]) {
    expect(message).toContain('Key');
    expect(message).not.toContain('密钥');
  }
});
