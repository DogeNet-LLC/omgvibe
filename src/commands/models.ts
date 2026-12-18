import { MODELS_URL } from '../core/account';
import { byStrength, formatModelPrice, formatTokens, isAgentModel, type Model, modelPrices, type Protocol } from '../core/catalog';
import { formatAge, type Options, type ResolvedEndpoint, resolveEndpointFor, tryLoadCatalog } from '../core/session';
import { loadConfig } from '../core/store';
import { CliError, dim, note, table } from '../core/ui';
import { t } from '../i18n';

/** Every search term must appear in the model's ID, aliases or name. */
function matches(model: Model, terms: readonly string[]): boolean {
  const haystack = `${model.id} ${model.name} ${model.aliases.join(' ')}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * `omgvibe models [search…]` lists the chat models an agent can run on, with
 * context window, output limit and price. `--all` lists the whole catalog,
 * `--json` prints the entries as JSON, `--refresh` skips the cache.
 */
export async function modelsCommand(
  args: readonly string[],
  options: Options,
  env: NodeJS.ProcessEnv = process.env,
  preflight?: ResolvedEndpoint,
): Promise<void> {
  const config = await loadConfig(env);
  const { endpoint } = preflight ?? await resolveEndpointFor(options, config, env);
  const catalog = await tryLoadCatalog(endpoint, env, options.refresh);
  if (!catalog) throw new CliError(t().modelsLoadFailed(endpoint.url), [t().doctorHintNetwork]);
  if (catalog.stale) note.warn(t().modelsStale(formatAge(catalog.fetchedAt)));

  const terms = args.flatMap((arg) => arg.toLowerCase().split(/\s+/)).filter(Boolean);
  const protocols: Protocol[] = ['openai-completions', 'openai-responses', 'anthropic-messages'];
  const pool = options.all ? catalog.models : catalog.models.filter((model) => protocols.some((p) => isAgentModel(model, p)));
  const shown = pool.filter((model) => matches(model, terms)).sort(byStrength);

  const now = Date.now();
  if (options.json) {
    const rows = shown.map((model) => ({ ...model, ...modelPrices(model, now), priceRules: undefined }));
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }
  if (shown.length === 0) {
    process.stdout.write(`${t().modelsNone}\n`);
    if (!options.all) process.stdout.write(`${dim(t().modelsHintAll)}\n`);
    return;
  }

  const rows = shown.flatMap((model) => [
    [
      model.id,
      model.context > 0 ? formatTokens(model.context) : '',
      model.maxOutput ? formatTokens(model.maxOutput) : '',
      formatModelPrice(model, now),
      model.score !== undefined ? model.score.toFixed(1) : '',
    ],
    ...model.aliases.map((alias) => [`  ↳ ${alias}`]),
  ]);
  process.stdout.write(
    `${table(
      [
        { header: t().modelsColId },
        { header: t().modelsColContext, align: 'right' },
        { header: t().modelsColOutput, align: 'right' },
        { header: t().modelsColPrice },
        { header: t().modelsColScore, align: 'right' },
      ],
      rows,
    )}\n`,
  );
  process.stdout.write(`\n${dim(t().modelsCount(shown.length, catalog.models.length))}\n`);
  if (!options.all) process.stdout.write(`${dim(t().modelsHintAll)}\n`);
  process.stdout.write(`${dim(t().modelsPrices(MODELS_URL))}\n`);
}
