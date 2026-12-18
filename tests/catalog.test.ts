import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agentModels,
  DEFAULT_FLASH_MODEL,
  findModel,
  formatModelPrice,
  formatPrice,
  formatTokens,
  isAgentModel,
  loadCatalog,
  matchModel,
  type Model,
  modelPrices,
  pickDefaultModel,
  toModel,
} from '../src/core/catalog';
import { findAgent } from '../src/agents';
import { ENDPOINTS } from '../src/core/endpoints';
import * as http from '../src/core/http';
import { VELA_DEFAULT_URL } from '../src/core/vela';
import { resolveDefaultModel, resolveNamedModel } from '../src/core/session';
import { MOCK_MODELS, type MockGateway, startMockGateway } from './helpers/mock-gateway';

const models: Model[] = (MOCK_MODELS as Array<{ id: string }>).map((raw) => toModel(raw));
const ids = (list: Model[]): string[] => list.map((model) => model.id);

describe('toModel', () => {
  it('reads the base price from each pricing mode, in USD per million tokens', () => {
    const now = Date.parse('2026-11-14T00:00:00Z');
    const price = (pricing: unknown): [number | undefined, number | undefined] => {
      const model = toModel({ id: 'a/b', pricing } as never, now);
      return [model.inputPrice, model.outputPrice];
    };
    expect(price({ mode: 'flat', flat: [{ kind: 'text.input', price_credits: 550_000 }, { kind: 'text.output', price_credits: 2_750_000 }] })).toEqual([2.2, 11]);
    // Tiered and variant pricing: the first tier / the default variant.
    expect(
      price({
        mode: 'tiered',
        tiered: [
          { up_to: 100_001, items: [{ kind: 'text.input', price_credits: 27_500 }, { kind: 'text.output', price_credits: 137_500 }] },
          { up_to: 0, items: [{ kind: 'text.input', price_credits: 137_500 }, { kind: 'text.output', price_credits: 687_500 }] },
        ],
      }),
    ).toEqual([0.11, 0.55]);
    expect(
      price({
        mode: 'variant',
        variants: [
          { name: 'default', items: [{ kind: 'text.input', price_credits: 1_100_000 }, { kind: 'text.output', price_credits: 5_500_000 }] },
          { name: 'fast', items: [{ kind: 'text.input', price_credits: 2_200_000 }, { kind: 'text.output', price_credits: 11_000_000 }] },
        ],
      }),
    ).toEqual([4.4, 22]);
    // Rules: only the default service tier, and only rules in force today.
    expect(
      price({
        mode: 'rules',
        rules: [
          { kind: 'text.input', price_credits: 450_000, condition: { service_tier: 'default', max_input: 272_001 } },
          { kind: 'text.input', price_credits: 900_000, condition: { service_tier: 'default', min_input: 272_001 } },
          { kind: 'text.input', price_credits: 100_000, condition: { service_tier: 'batch' } },
          { kind: 'text.input', price_credits: 50_000, condition: { valid_until: '2026-01-01T00:00:00Z' } },
          { kind: 'text.output', price_credits: 2_250_000, condition: { service_tier: 'default' } },
          { kind: 'text.output', price_credits: 9_000_000, condition: { valid_from: '2027-01-01T00:00:00Z' } },
        ],
      }),
    ).toEqual([1.8, 9]);
    expect(price(undefined)).toEqual([undefined, undefined]);
  });

  it('marks web search support from the price list and retirement from the lifecycle', () => {
    const byId = (id: string): Model => models.find((model) => model.id === id)!;
    expect(byId('openai/gpt-5.5').webSearch).toBe(true);
    expect(byId('zhipu/glm-5.3').webSearch).toBe(false);
    expect(byId('anthropic/claude-sonnet-4-5').retiring).toEqual({ sunsetAt: '2026-11-30', successor: 'anthropic/claude-sonnet-5-5' });
    expect(byId('anthropic/claude-sonnet-5-5').retiring).toBeUndefined();
    expect(byId('zhipu/glm-5.3')).toMatchObject({ creator: 'zhipu', context: 1_048_576, maxOutput: 131_072 });
  });
});

describe('agent model selection', () => {
  it('offers only callable text models with room to work, strongest first', () => {
    const offered = ids(agentModels(models, 'openai-responses'));
    expect(offered).toEqual([
      'anthropic/claude-opus-5-5',
      'openai/gpt-6.1-sol',
      'anthropic/claude-sonnet-5-5',
      'openai/gpt-6.1-terra',
      'anthropic/claude-haiku-5-5',
      'openai/gpt-5.5',
      'zhipu/glm-5.3',
      'deepseek/deepseek-v4.1-flash-1017',
      'deepseek/deepseek-v4.1-flash-1214',
      'openai/gpt-6.3-astra',
    ]);
    // Left out: the free test model, a retiring model, a tiny model, an audio model, an embedding model.
    for (const id of ['ohmygpt/mock', 'anthropic/claude-sonnet-4-5', 'tencent/hy-mt2-lite', 'google/gemini-3.8-flash-tts', 'openai/text-embedding-3-large']) {
      expect(offered).not.toContain(id);
    }
    expect(isAgentModel(models.find((model) => model.id === 'openai/text-embedding-3-large')!, 'openai-completions')).toBe(false);
  });

  it('picks the preferred default, follows a retired one to its successor, and otherwise stays with the creator', () => {
    expect(pickDefaultModel(models, 'openai-responses', ['openai/gpt-5.5'])?.id).toBe('openai/gpt-5.5');
    expect(pickDefaultModel(models, 'anthropic-messages', ['anthropic/claude-sonnet-4-5'])?.id).toBe('anthropic/claude-sonnet-5-5');
    expect(pickDefaultModel(models, 'openai-responses', ['openai/gpt-9-gone'])?.id).toBe('openai/gpt-6.1-sol');
    expect(pickDefaultModel(models, 'openai-responses', ['nobody/unknown'])?.id).toBe('anthropic/claude-opus-5-5');
    expect(pickDefaultModel([], 'openai-responses', ['openai/gpt-5.5'])).toBeUndefined();
  });
});

describe('matchModel', () => {
  it('accepts an exact ID as it is', () => {
    expect(matchModel(models, 'zhipu/glm-5.3')).toMatchObject({ model: { id: 'zhipu/glm-5.3' }, corrected: false });
  });

  it('corrects case, a bare name without its creator, and a mistyped name', () => {
    expect(matchModel(models, 'OpenAI/GPT-5.5')).toMatchObject({ model: { id: 'openai/gpt-5.5' }, corrected: true });
    expect(matchModel(models, 'claude-sonnet-5-5')).toMatchObject({ model: { id: 'anthropic/claude-sonnet-5-5' }, corrected: true });
    expect(matchModel(models, 'zhipu/gml-5.3')).toMatchObject({ model: { id: 'zhipu/glm-5.3' }, corrected: true });
    expect(matchModel(models, 'anthropic/claude-sonet-5-5')).toMatchObject({ model: { id: 'anthropic/claude-sonnet-5-5' }, corrected: true });
  });

  it('never swaps a version that does not exist for one that does', () => {
    const result = matchModel(models, 'zhipu/glm-5.4');
    expect(result.model).toBeUndefined();
    expect(result.suggestions[0]).toBe('zhipu/glm-5.3');
    expect(matchModel(models, 'anthropic/claude-opus-5-1').model).toBeUndefined();
  });

  it('does not guess when the input is vague, and suggests instead', () => {
    const vague = matchModel(models, 'claude');
    expect(vague.model).toBeUndefined();
    expect(vague.suggestions.length).toBeGreaterThan(0);
    expect(vague.suggestions.every((id) => id.includes('claude'))).toBe(true);
  });
});

describe('formatting', () => {
  it('formats token counts and prices compactly', () => {
    expect([1_000_000, 1_048_576, 1_050_000, 262_144, 8192, 512].map(formatTokens)).toEqual(['1M', '1M', '1.1M', '262K', '8K', '512']);
    expect([0, 0.0657, 0.11, 2.2, 11, 27.5, 150].map(formatPrice)).toEqual(['$0', '$0.0657', '$0.11', '$2.2', '$11', '$27.5', '$150']);
    expect(formatModelPrice(models.find((model) => model.id === 'anthropic/claude-sonnet-5-5')!)).toBe('$2.2 / $11');
    expect(formatModelPrice({ ...models[0]!, inputPrice: undefined })).toBe('');
  });
});

describe('loadCatalog', () => {
  let gateway: MockGateway;
  let home: string;
  const env = (): NodeJS.ProcessEnv => ({ OMGVIBE_HOME: home, OMGVIBE_VELA_URL: 'off' });

  beforeAll(async () => {
    gateway = await startMockGateway();
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'omgvibe-catalog-'));
  });
  afterAll(async () => {
    await gateway.close();
    await fs.rm(home, { recursive: true, force: true });
  });

  it('fetches once, then serves the cache while it is fresh', async () => {
    const first = await loadCatalog({ endpoint: gateway.url, env: env() });
    expect(first.stale).toBe(false);
    expect(first.models).toHaveLength(MOCK_MODELS.length);
    const requests = gateway.requests.length;
    const second = await loadCatalog({ endpoint: gateway.url, env: env() });
    expect(gateway.requests.length).toBe(requests);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    await loadCatalog({ endpoint: gateway.url, env: env(), refresh: true });
    expect(gateway.requests.length).toBe(requests + 1);
  });

  it('falls back to an old copy, marked stale, when the gateway cannot be reached', async () => {
    const other = await startMockGateway({ models: [{ id: 'only/other' }] });
    const fresh = await loadCatalog({ endpoint: other.url, env: env() });
    expect(fresh.models.map((model) => model.id)).toEqual(['only/other']);
    await other.close();
    await expect(loadCatalog({ endpoint: 'http://127.0.0.1:9', env: env() })).rejects.toThrow();
    const offline = await loadCatalog({ endpoint: other.url + '/v1/', env: env(), maxAgeMs: 0 });
    expect(offline.stale).toBe(true);
    expect(offline.models.length).toBeGreaterThan(0);
  });

  it('shares fresh and stale catalogs across Vela and the six regions, isolating custom hosts and ports', async () => {
    const shared = await loadCatalog({ endpoint: gateway.url, env: env(), vela: true, refresh: true });
    const request = vi.spyOn(http, 'httpRequest').mockRejectedValue(new Error('offline'));
    try {
      for (const endpoint of [...ENDPOINTS.map(({ url }) => url), VELA_DEFAULT_URL + '/v1/']) {
        expect((await loadCatalog({ endpoint, env: env() })).fetchedAt).toBe(shared.fetchedAt);
      }
      expect(request).not.toHaveBeenCalled();
      expect((await loadCatalog({ endpoint: ENDPOINTS[1]!.url, env: env(), refresh: true })).stale).toBe(true);
      for (const endpoint of ['https://third-party.test', 'http://localhost:7543', VELA_DEFAULT_URL + '/custom', gateway.url]) {
        await expect(loadCatalog({ endpoint, env: env() })).rejects.toThrow('offline');
      }
      const file = path.join(home, 'cache', 'models.json');
      await fs.writeFile(file, JSON.stringify({ ...shared, origin: undefined, endpoint: ENDPOINTS[2]!.url }));
      expect((await loadCatalog({ endpoint: VELA_DEFAULT_URL, env: env(), maxAgeMs: 0 })).stale).toBe(true);
    } finally {
      request.mockRestore();
    }
  });

  it('ignores a cache written with another schema, and fails when there is nothing to fall back to', async () => {
    await loadCatalog({ endpoint: gateway.url, env: env() });
    const cacheFile = path.join(home, 'cache', 'models.json');
    const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as { schema: number };
    await fs.writeFile(cacheFile, JSON.stringify({ ...cached, endpoint: 'http://127.0.0.1:9', schema: cached.schema - 1 }));
    await expect(loadCatalog({ endpoint: 'http://127.0.0.1:9', env: env() })).rejects.toThrow();
  });
});

describe('live pricing', () => {
  it('evaluates UTC windows, Beijing weekdays, exclusions and validity after cache serialization', () => {
    const at = (iso: string) => Date.parse(`2026-01-${iso}:00Z`);
    const model = toModel({
      id: 'test/peak',
      pricing: {
        mode: 'rules',
        rules: [
          { kind: 'text.input', price_credits: 250_000 },
          { kind: 'text.output', price_credits: 500_000 },
          { kind: 'text.input', price_credits: 750_000, condition: {
            weekdays: ['monday'],
            time_windows: [{ start: '23:00', end: '02:00' }, { start: '07:00', end: '24:00' }],
            valid_from: '2026-01-04T23:30:00Z',
            valid_until: '2026-01-05T12:00:00Z',
            exclude_ranges: [{ start: '2026-01-05T01:00:00Z', end: '2026-01-05T01:30:00Z' }],
          } },
          { kind: 'text.output', price_credits: 0, condition: { min_input: 20_001 } },
          { kind: 'text.output', price_credits: 0, condition: { usage_kind: 'decisions' } },
          { kind: 'text.output', price_credits: 0, condition: { params: { quality: 'low' } } },
          { kind: 'text.input.cached', price_credits: 0 },
          { kind: 'text.input.cache_create', price_credits: 25_000, condition: { max_input: 100 } },
        ],
      },
    }, at('04T23:29'));
    const cached: Model = JSON.parse(JSON.stringify(model));
    expect(cached.inputPrice).toBe(1);
    expect(modelPrices(cached, at('04T23:30'))).toEqual({ inputPrice: 3, outputPrice: 2, cacheReadPrice: 0, cacheWritePrice: 0.1 });
    for (const time of ['04T23:30', '05T00:00', '05T01:30', '05T07:00', '05T11:59']) {
      expect(formatModelPrice(cached, at(time)), time).toBe('$3 / $2');
    }
    for (const time of ['04T23:29', '05T01:00', '05T02:00', '05T12:00']) {
      expect(formatModelPrice(cached, at(time)), time).toBe('$1 / $2');
    }
  });

  it('uses the default variant even when listed last', () => {
    expect(toModel({ id: 'a/b', pricing: { mode: 'variant', variants: [
      { name: 'batch', items: [{ kind: 'text.input', price_credits: 0 }] },
      { name: 'default', items: [{ kind: 'text.input', price_credits: 250_000 }] },
    ] } }).inputPrice).toBe(1);
  });

  it('detects free search on secondary providers and non-base tiers', () => {
    const items = [{ kind: 'web_search', price_credits: 0 }];
    for (const pricing of [{ flat: items }, { rules: items }, { tiered: [{}, { items }] }, { variants: [{}, { items }] }]) {
      expect(toModel({ id: 'a/b', pricing: { flat: [] }, providers: [{}, { pricing }] }).webSearch).toBe(true);
    }
  });
});

describe('rolling IDs', () => {
  const flash = DEFAULT_FLASH_MODEL;
  const entry = findModel(models, flash)!;
  const catalog = { models, endpoint: 'https://gateway.test', fetchedAt: 0, schema: 3, stale: false };

  it('retains the alias for named, preferred and remembered choices', () => {
    expect(entry.id).toBe('deepseek/deepseek-v4.1-flash-1214');
    expect(pickDefaultModel(models, 'openai-responses', [flash])).toEqual({ id: flash, entry });
    expect(resolveNamedModel(findAgent('pi')!, flash, catalog)).toEqual({ id: flash, entry });
    expect(resolveDefaultModel(findAgent('claude')!, {}, catalog)).toBeUndefined();
    expect(resolveDefaultModel(findAgent('claude')!, { models: { claude: flash } }, catalog)).toEqual({ id: flash, entry });
    expect(resolveDefaultModel(findAgent('pi')!, {}, null)).toEqual({ id: flash });
    expect(resolveDefaultModel(findAgent('codex')!, {}, { ...catalog, models: models.filter((m) => !m.id.endsWith('astra')) })?.id)
      .toBe('openai/gpt-6.1-terra');
  });

  it('follows retiring models only, and keeps superseded snapshots explicitly selectable', () => {
    const old = findModel(models, 'deepseek/deepseek-v4.1-flash-1017')!;
    expect(old.retiring).toBeUndefined();
    expect(old.successor).toBe(entry.id);
    expect(pickDefaultModel(models, 'openai-responses', [old.id])?.id).toBe(old.id);
    const retiring = { ...old, retiring: { successor: entry.id }, aliases: ['a/old'] };
    expect(pickDefaultModel([retiring, entry], 'openai-responses', ['a/old'])).toEqual({ id: entry.id, entry });
  });

  it('prefers exact canonical names, resolves alias suffixes first and corrects alias typos', () => {
    const collision = { ...entry, id: flash, aliases: [] };
    expect(findModel([entry, collision], flash)).toBe(collision);
    expect(matchModel(models, flash)).toMatchObject({ model: entry, id: flash, corrected: false });
    for (const input of ['DeepSeek/DeepSeek-Flash', 'deepseek-flash', 'deepseek/deepseek-flahs']) {
      expect(matchModel([...models, { ...collision, id: 'legacy/deepseek-flash' }], input))
        .toMatchObject({ model: entry, id: flash, corrected: true });
    }
    expect(matchModel(models, 'deepseek-fla').suggestions).toContain(flash);
  });

  it('retains qualified IDs while resolving canonical and alias metadata', () => {
    for (const id of ['deepseek:' + flash, 'vendor:' + entry.id]) {
      expect(matchModel(models, id)).toEqual({ id, model: entry, corrected: false, suggestions: [] });
      expect(resolveNamedModel(findAgent('claude')!, id, catalog)).toEqual({ id, entry });
    }
    const id = 'openai:openai/gpt-6.3-astra';
    expect(resolveNamedModel(findAgent('codex')!, id, catalog)).toMatchObject({ id, entry: { webSearch: true } });
    expect(resolveNamedModel(findAgent('pi')!, 'vendor:unknown/model', catalog)).toEqual({ id: 'vendor:unknown/model' });
  });

  it('preserves conflicting gateway aliases', () => {
    for (const id of ['deepseek-chat', 'deepseek-reasoner']) {
      const match = matchModel([...models, { ...entry, id: `deepseek/${id}`, aliases: [] }], id);
      expect(match).toEqual({ id, corrected: false, suggestions: [] });
    }
  });

  it('excludes approval-only and non-text input models', () => {
    expect(isAgentModel({ ...entry, id: 'codex/codex-auto-review' }, 'openai-responses')).toBe(false);
    expect(isAgentModel({ ...entry, inputModalities: ['audio'] }, 'openai-responses')).toBe(false);
    expect(isAgentModel({ ...entry, inputModalities: [] }, 'openai-responses')).toBe(true);
  });
});

it('uses the LLM price table and clears a cached price when its final rule expires', () => {
  const expires = '2026-12-15T00:00:00Z';
  const model = toModel({ id: 'demo/text', pricing: { mode: 'rules', rules: [
    { kind: 'text.input', price_credits: 0 },
    { kind: 'text.input', price_credits: 250_000, condition: { usage_kind: 'llm', valid_until: expires } },
  ] } }, Date.parse(expires) - 1);
  expect(model.inputPrice).toBe(1);
  const row = { ...model, ...modelPrices(model, Date.parse(expires)) };
  expect(row.inputPrice).toBeUndefined();
});
