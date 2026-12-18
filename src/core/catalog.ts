import { ENDPOINTS, normalizeBaseUrl } from './endpoints';
import { readJson, writeJsonAtomic } from './fsx';
import { HttpError, httpRequest, isLoopbackUrl, parseJson } from './http';
import { paths } from './paths';
import { isVelaUrl } from './vela';

/**
 * The live model catalog (`GET /v1/models`, no key needed). Model IDs change
 * every week, so nothing here hard-codes a list: defaults, pickers and
 * validation all read the catalog the gateway is serving right now.
 */

/** The wire protocols an agent can speak; each model lists the ones it accepts. */
export type Protocol = 'anthropic-messages' | 'openai-responses' | 'openai-completions';

/** Free model that answers every endpoint deterministically; used to verify a setup at no cost. */
export const MOCK_MODEL = 'ohmygpt/mock';

export const DEFAULT_FLASH_MODEL = 'deepseek/deepseek-flash';

/** 1 USD = 250,000 Credits; catalog prices are Credits per million tokens. */
const CREDITS_PER_USD = 250_000;

export interface Model extends Prices {
  id: string;
  aliases: string[];
  name: string;
  /** The company that made the model: the part of the ID before the slash. */
  creator: string;
  service: string;
  available: boolean;
  /** Context window in tokens. */
  context: number;
  /** Largest completion the model can produce, when the catalog states one. */
  maxOutput?: number;
  inputModalities: string[];
  outputModalities: string[];
  protocols: string[];
  /** Benchmark-based capability score; higher is stronger. */
  score?: number;
  /** Arena-style preference rating. */
  rating?: number;
  /** Release date, epoch seconds. */
  created?: number;
  /** Rules kept for re-evaluation while a catalog is cached. */
  priceRules?: RawPriceItem[];
  successor?: string;
  /**
   * Whether the gateway offers its web search tool for this model. A request
   * that declares the tool for a model without it is rejected outright, so an
   * agent that sends it by default has to be told not to.
   */
  webSearch: boolean;
  /** Set once a model is scheduled for retirement. */
  retiring?: { sunsetAt?: string; successor?: string };
}

export interface Catalog {
  /** Shape of the cached entries; a copy written by a build with another shape is not reused. */
  schema: number;
  models: Model[];
  fetchedAt: number;
  /** Shared by direct OhMyGPT regions and Vela, otherwise the normalized custom URL. */
  origin?: string;
  /** Base URL the list came from. */
  endpoint: string;
}

/** Bump when a field is added to or changes meaning in {@link Model}. */
const CATALOG_SCHEMA = 3;

// ---------------------------------------------------------------------------
// wire format → Model
// ---------------------------------------------------------------------------

interface RawPriceItem {
  kind: string;
  price_credits: number;
  list_price_credits?: number;
  params?: Record<string, string>;
  condition?: {
    service_tier?: string;
    usage_kind?: string;
    params?: Record<string, string>;
    min_input?: number;
    max_input?: number;
    weekdays?: string[];
    time_windows?: Array<{ start: string; end: string }>;
    exclude_ranges?: Array<{ start: string; end: string }>;
    valid_from?: string;
    valid_until?: string;
  };
}

interface RawPricing {
  mode?: string;
  flat?: RawPriceItem[];
  rules?: RawPriceItem[];
  tiered?: Array<{ up_to?: number; output_up_to?: number; items?: RawPriceItem[] }>;
  variants?: Array<{ name?: string; items?: RawPriceItem[] }>;
}

interface RawModel {
  id: string;
  aliases?: string[];
  providers?: Array<{ provider?: string; pricing?: RawPricing }>;
  name?: string;
  service?: string;
  available?: boolean;
  context_length?: number;
  limits?: { max_completion_tokens?: number };
  modalities?: { input?: string[]; output?: string[] };
  protocols?: Array<{ id?: string }>;
  capability?: { score?: number };
  preference?: { rating?: number };
  created?: number;
  pricing?: RawPricing;
  lifecycle?: { status?: string; sunset_at?: string; successor?: string };
}

/** USD per million tokens for a short, standard-tier request. */
interface Prices {
  inputPrice?: number;
  outputPrice?: number;
  cacheReadPrice?: number;
  cacheWritePrice?: number;
}

const PRICE_KEYS = new Map<string, keyof Prices>([
  ['text.input', 'inputPrice'],
  ['text.output', 'outputPrice'],
  ['text.input.cached', 'cacheReadPrice'],
  ['text.input.cache_create', 'cacheWritePrice'],
]);

function baseItems(pricing: RawPricing): RawPriceItem[] {
  if (pricing.mode === 'tiered') return pricing.tiered?.[0]?.items ?? [];
  if (pricing.mode === 'variant') {
    const variants = pricing.variants ?? [];
    return (variants.find((variant) => variant.name === 'default') ?? variants[0])?.items ?? [];
  }
  if (!pricing.rules) return pricing.flat ?? [];
  // A usage-specific table replaces the general table when one exists for chat.
  const usage = pricing.rules.some((item) => item.condition?.usage_kind === 'llm') ? 'llm' : '';
  return pricing.rules.filter(({ condition }) => (condition?.usage_kind ?? '') === usage);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Windows are UTC, but the catalog defines weekdays in Beijing time. All end bounds are exclusive. */
function applies(c: RawPriceItem['condition'], now: number): boolean {
  if (!c) return true;
  if (c.service_tier && c.service_tier !== 'default') return false;
  if (c.params && Object.keys(c.params).length) return false;
  if ((c.min_input ?? 0) > 1 || (c.max_input && c.max_input <= 1)) return false;
  if (c.valid_from && !(now >= Date.parse(c.valid_from))) return false;
  if (c.valid_until && !(now < Date.parse(c.valid_until))) return false;
  if (c.exclude_ranges?.some(({ start, end }) => now >= Date.parse(start) && now < Date.parse(end))) return false;
  if (c.weekdays?.length) {
    const weekday = new Date(now + 8 * 3600_000).getUTCDay();
    if (!c.weekdays.includes(WEEKDAYS[weekday]!)) return false;
  }
  if (!c.time_windows?.length) return true;
  const time = new Date(now).toISOString().slice(11, 16);
  return c.time_windows.some(({ start, end }) =>
    start > end ? time >= start || time < end : time >= start && time < end,
  );
}

/** More specific rules override an unconditional price, including during a peak window. */
function evaluatePrices(items: RawPriceItem[], now: number): Prices {
  // Explicit undefined values also clear cached fields when the last matching rule expires.
  const prices: Prices = {
    inputPrice: undefined,
    outputPrice: undefined,
    cacheReadPrice: undefined,
    cacheWritePrice: undefined,
  };
  const ranks = new Map<keyof Prices, number>();
  for (const { kind, price_credits, condition: c, params } of items) {
    const key = PRICE_KEYS.get(kind);
    if (!key || !Number.isFinite(price_credits) || (params && Object.keys(params).length) || !applies(c, now)) continue;
    const rank = [
      c?.service_tier, c?.min_input || c?.max_input, c?.valid_from, c?.valid_until,
      c?.weekdays?.length, c?.time_windows?.length, c?.exclude_ranges?.length,
    ].filter(Boolean).length;
    if (rank <= (ranks.get(key) ?? -1)) continue;
    prices[key] = price_credits / CREDITS_PER_USD;
    ranks.set(key, rank);
  }
  return prices;
}

export function modelPrices(model: Model, now = Date.now()): Prices {
  if (model.priceRules) return evaluatePrices(model.priceRules, now);
  const { inputPrice, outputPrice, cacheReadPrice, cacheWritePrice } = model;
  return { inputPrice, outputPrice, cacheReadPrice, cacheWritePrice };
}

/** Every price item of a model, across all tiers, variants and rules. */
function allItems(pricing: RawPricing | undefined): RawPriceItem[] {
  if (!pricing) return [];
  return [
    ...(pricing.flat ?? []),
    ...(pricing.rules ?? []),
    ...(pricing.tiered ?? []).flatMap((tier) => tier.items ?? []),
    ...(pricing.variants ?? []).flatMap((variant) => variant.items ?? []),
  ];
}

export function toModel(raw: RawModel, now: number = Date.now()): Model {
  const pricing = raw.pricing ?? raw.providers?.find((provider) => provider.pricing)?.pricing;
  const items = pricing ? baseItems(pricing).filter((item) => PRICE_KEYS.has(item.kind)) : [];
  const priceRules = pricing?.rules ? items.map(({ kind, price_credits, condition }) => ({ kind, price_credits, condition })) : undefined;
  const lifecycle = raw.lifecycle;
  const retiring =
    lifecycle && (lifecycle.sunset_at || lifecycle.status === 'deprecated' || lifecycle.status === 'sunset')
      ? { sunsetAt: lifecycle.sunset_at, successor: lifecycle.successor }
      : undefined;
  return {
    id: raw.id,
    aliases: raw.aliases ?? [],
    successor: lifecycle?.successor,
    name: raw.name || raw.id,
    creator: raw.id.includes('/') ? raw.id.slice(0, raw.id.indexOf('/')) : '',
    service: raw.service ?? 'llm',
    available: raw.available !== false,
    context: raw.context_length ?? 0,
    maxOutput: raw.limits?.max_completion_tokens,
    inputModalities: raw.modalities?.input ?? [],
    outputModalities: raw.modalities?.output ?? [],
    protocols: (raw.protocols ?? []).flatMap((protocol) => (protocol.id ? [protocol.id] : [])),
    score: raw.capability?.score,
    rating: raw.preference?.rating,
    created: raw.created,
    ...evaluatePrices(items, now),
    priceRules,
    // The catalog has no capability flag for it; a price for the tool is how a model shows it has one.
    webSearch: [raw.pricing, ...(raw.providers ?? []).map((provider) => provider.pricing)].some((list) =>
      allItems(list).some((item) => item.kind === 'web_search'),
    ),
    retiring,
  };
}

// ---------------------------------------------------------------------------
// fetch + cache
// ---------------------------------------------------------------------------

/** How long a cached catalog is used without asking the gateway again. */
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;

export async function fetchCatalog(endpoint: string, env: NodeJS.ProcessEnv = process.env): Promise<Catalog> {
  endpoint = normalizeBaseUrl(endpoint);
  const response = await httpRequest(`${endpoint}/v1/models`, { timeoutMs: 20_000, env });
  const payload = parseJson<{ data?: RawModel[] }>(response);
  if (response.status !== 200 || !Array.isArray(payload?.data)) {
    throw new HttpError(`${endpoint}/v1/models answered HTTP ${response.status}.`, 'network');
  }
  const now = Date.now();
  const models = payload.data.filter((raw) => typeof raw?.id === 'string').map((raw) => toModel(raw, now));
  return { schema: CATALOG_SCHEMA, models, fetchedAt: now, endpoint };
}

export interface LoadCatalogOptions {
  endpoint: string;
  env?: NodeJS.ProcessEnv;
  /** True for a resolved Vela endpoint, including custom listen ports. */
  vela?: boolean;
  /** Ignore the cache and ask the gateway. */
  refresh?: boolean;
  /** Accept a cached copy up to this old. Defaults to {@link CATALOG_TTL_MS}. */
  maxAgeMs?: number;
}

export interface LoadedCatalog extends Catalog {
  /** True when the gateway could not be reached and an older cached copy was used. */
  stale: boolean;
}

function catalogOrigin(endpoint: string, vela = false): string {
  const url = normalizeBaseUrl(endpoint);
  if (ENDPOINTS.some((region) => region.url === url)) return 'ohmygpt';
  if (vela ? isLoopbackUrl(url) : isVelaUrl(url)) return 'ohmygpt';
  return url;
}

/**
 * The catalog, from cache while it is fresh, otherwise from the gateway. When
 * the gateway cannot be reached an older cached copy is returned and marked
 * stale; with no copy at all the network error propagates.
 */
export async function loadCatalog(options: LoadCatalogOptions): Promise<LoadedCatalog> {
  const env = options.env ?? process.env;
  const file = paths(env).catalogCache;
  const origin = catalogOrigin(options.endpoint, options.vela);
  const maxAge = options.maxAgeMs ?? CATALOG_TTL_MS;

  let cached: Catalog | null = null;
  try {
    const stored = await readJson<Catalog>(file);
    if (
      stored?.schema === CATALOG_SCHEMA && Array.isArray(stored.models) &&
      typeof stored.fetchedAt === 'number' && typeof stored.endpoint === 'string' &&
      (stored.origin ?? catalogOrigin(stored.endpoint)) === origin
    ) {
      cached = stored;
    }
  } catch {
    cached = null; // an unreadable cache is just a cache miss
  }

  if (cached && !options.refresh && Date.now() - cached.fetchedAt < maxAge) return { ...cached, stale: false };

  try {
    const fresh = { ...await fetchCatalog(options.endpoint, env), origin };
    await writeJsonAtomic(file, fresh).catch(() => undefined);
    return { ...fresh, stale: false };
  } catch (error) {
    if (cached) return { ...cached, stale: true };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// selection
// ---------------------------------------------------------------------------

/** Smallest context window worth offering to a coding agent. */
const MIN_AGENT_CONTEXT = 64_000;

/**
 * Whether a model belongs in an agent's model picker: a text model the agent's
 * protocol can reach, callable now, not on its way out, with room to work in.
 * Anything else can still be requested by exact ID.
 */
export function isAgentModel(model: Model, protocol: Protocol): boolean {
  return (
    model.service === 'llm' &&
    model.available &&
    model.id !== MOCK_MODEL &&
    model.id !== 'codex/codex-auto-review' &&
    (model.inputModalities.length === 0 || model.inputModalities.includes('text')) &&
    !model.retiring &&
    model.protocols.includes(protocol) &&
    model.context >= MIN_AGENT_CONTEXT &&
    model.outputModalities.length === 1 &&
    model.outputModalities[0] === 'text'
  );
}

/** Capability first, then preference, release date and stable ID. */
export function byStrength(a: Model, b: Model): number {
  if ((a.score !== undefined) !== (b.score !== undefined)) return a.score !== undefined ? -1 : 1;
  if (a.score !== undefined && b.score !== undefined && a.score !== b.score) return b.score - a.score;
  if ((a.rating !== undefined) !== (b.rating !== undefined)) return a.rating !== undefined ? -1 : 1;
  if (a.rating !== undefined && b.rating !== undefined && a.rating !== b.rating) return b.rating - a.rating;
  if ((a.created ?? 0) !== (b.created ?? 0)) return (b.created ?? 0) - (a.created ?? 0);
  return a.id.localeCompare(b.id);
}

export function agentModels(models: readonly Model[], protocol: Protocol): Model[] {
  return models.filter((model) => isAgentModel(model, protocol)).sort(byStrength);
}

export function findModel(models: readonly Model[], id: string): Model | undefined {
  return models.find((model) => model.id === id) ?? models.find((model) => model.aliases.includes(id));
}

interface Selection {
  id: string;
  entry: Model;
}

/** Keep the requested alias for the agent, using the canonical entry for metadata. */
export function pickDefaultModel(
  models: readonly Model[],
  protocol: Protocol,
  preferred: readonly string[],
): Selection | undefined {
  for (const preferredId of preferred) {
    let id = preferredId;
    let entry = findModel(models, id);
    const seen = new Set<string>();
    while (entry?.retiring && entry.successor && !seen.has(id)) {
      seen.add(id);
      id = entry.successor;
      entry = findModel(models, id);
    }
    if (entry && isAgentModel(entry, protocol)) return { id, entry };
  }
  const candidates = agentModels(models, protocol);
  for (const id of preferred) {
    const creator = id.split('/')[0];
    const entry = candidates.find((model) => model.creator === creator);
    if (entry) return { id: entry.id, entry };
  }
  const entry = candidates[0];
  return entry && { id: entry.id, entry };
}

/** Edit distance in which swapping two neighbouring letters counts once (the commonest typo). */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => {
    const row = new Array<number>(b.length + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= b.length; j += 1) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

export interface ModelMatch {
  /** The catalog entry the input resolved to. */
  model?: Model;
  id: string;
  /** True when spelling or qualification changed. */
  corrected: boolean;
  /** Closest IDs, offered when nothing matched. */
  suggestions: string[];
}

/**
 * Resolves what the user typed after `--model`. An exact ID wins; otherwise a
 * unique case-insensitive match, a bare model name without its creator
 * (`claude-sonnet-5-5`), or a single mistyped name is corrected. A version
 * that does not exist is never swapped for one that does. Ambiguous or
 * unknown input resolves to nothing and comes back with suggestions.
 */
export function matchModel(models: readonly Model[], input: string): ModelMatch {
  const query = input.trim();
  const separator = query.indexOf(':');
  if (separator !== -1) {
    const model = findModel(models, query.slice(separator + 1));
    return { id: query, model, corrected: false, suggestions: [] };
  }
  const exact = findModel(models, query);
  if (exact) return { model: exact, id: query, corrected: false, suggestions: [] };

  const lower = query.toLowerCase();
  const unchanged = { id: query, corrected: false, suggestions: [] };
  // These bare rolling names have their own gateway semantics.
  if (lower === 'deepseek-chat' || lower === 'deepseek-reasoner') return unchanged;

  const canonical = models.map((model) => ({ model, id: model.id }));
  const aliases = models.flatMap((model) => model.aliases.map((id) => ({ model, id })));
  const names = [...canonical, ...aliases];
  const matches = names.filter(({ id }) => id.toLowerCase() === lower);
  const suffix = ({ id }: { id: string }): boolean => id.toLowerCase().endsWith(`/${lower}`);
  const shortAliases = aliases.filter(suffix);
  const candidates = matches.length ? matches : shortAliases.length ? shortAliases : canonical.filter(suffix);
  if (candidates.length === 1) return { ...candidates[0]!, corrected: true, suggestions: [] };
  if (candidates.length > 1) return { ...unchanged, suggestions: candidates.slice(0, 5).map(({ id }) => id) };

  const ranked = names
    .map(({ model, id }) => {
      const full = id.toLowerCase();
      const bare = full.slice(full.indexOf('/') + 1);
      return { model, id, distance: Math.min(editDistance(lower, full), editDistance(lower, bare)) };
    })
    .sort((a, b) => a.distance - b.distance || byStrength(a.model, b.model));

  // One typo's worth of distance, clearly closer than the runner-up, and the
  // same digits: a mistyped letter is corrected, a different version never is.
  const digits = (text: string): string => text.replace(/\D/g, '');
  const [best, second] = ranked;
  const tolerance = Math.max(1, Math.floor(lower.length / 8));
  if (
    best &&
    best.distance <= tolerance &&
    (!second || second.distance > best.distance) &&
    digits(best.id) === digits(lower)
  ) {
    return { model: best.model, id: best.id, corrected: true, suggestions: [] };
  }

  // Suggest what contains the input when anything does, otherwise whatever is nearest.
  const contains = names.filter(({ id }) => id.toLowerCase().includes(lower)).sort((a, b) => byStrength(a.model, b.model));
  const pool = contains.length > 0 ? contains : ranked;
  return { ...unchanged, suggestions: pool.slice(0, 5).map(({ id }) => id) };
}

// ---------------------------------------------------------------------------
// display helpers
// ---------------------------------------------------------------------------

/** 1000000 → `1M`, 1050000 → `1.1M`, 262144 → `262K`. */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);
}

/** USD per million tokens, trimmed: `$2.2`, `$0.11`, `$11`. */
export function formatPrice(usd: number): string {
  if (usd === 0) return '$0';
  const digits = usd >= 100 ? 0 : usd >= 1 ? 2 : usd >= 0.1 ? 3 : 4;
  return `$${Number(usd.toFixed(digits))}`;
}

/** `$2.2 / $11` (input / output per million tokens), or an empty string when unpriced. */
export function formatModelPrice(model: Model, now = Date.now()): string {
  const { inputPrice, outputPrice } = modelPrices(model, now);
  if (inputPrice === undefined || outputPrice === undefined) return '';
  return `${formatPrice(inputPrice)} / ${formatPrice(outputPrice)}`;
}
