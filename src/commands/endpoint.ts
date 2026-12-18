import * as clack from '@clack/prompts';

import { ENDPOINTS, fastest, probeAll, resolveEndpoint } from '../core/endpoints';
import { endpointLabel, type Options, rememberRegion } from '../core/session';
import { type Config, loadConfig, updateConfig } from '../core/store';
import { ask, CliError, dim, isInteractive } from '../core/ui';
import { checkVela, configuredVelaUrl, enableVela, needsVelaDoctor, type VelaStatus, VELA_SERVICE_INSTALL_CMD } from '../core/vela';
import { t } from '../i18n';
import { endpointLines } from './common';
import { offerVela } from './vela';

const AUTO = 'auto';

async function pin(url: string, env: NodeJS.ProcessEnv): Promise<void> {
  await updateConfig((config) => {
    config.vela = false;
    config.endpoint = url;
    config.endpointPinned = true;
    config.endpointProbedAt = Date.now();
  }, env);
}

function setAuto(url: string | undefined, env: NodeJS.ProcessEnv): Promise<Config> {
  return updateConfig((config) => {
    config.vela = false;
    if (url) config.endpoint = url;
    else if (!ENDPOINTS.some((region) => region.url === config.endpoint)) delete config.endpoint;
    config.endpointPinned = false;
    config.endpointProbedAt = url ? Date.now() : 0;
  }, env);
}

function reportChoice(url: string, pinned: boolean, message: string, json: boolean): void {
  process.stdout.write(`${json ? JSON.stringify({ current: url, pinned, vela: !pinned }) : message}\n`);
}

async function selectVela(check: VelaStatus, options: Options, env: NodeJS.ProcessEnv): Promise<void> {
  if (check.available) {
    await updateConfig((config) => enableVela(config, check.url), env);
    reportChoice(check.url, false, t().velaDetected(check.url), options.json);
  } else if (needsVelaDoctor(check)) {
    throw new CliError(t().velaNoUpstream(check.url));
  } else if (isInteractive() && !options.yes && !options.json) {
    await offerVela(env);
  } else {
    throw new CliError(t().velaUnavailable(check.url), [VELA_SERVICE_INSTALL_CMD, t().velaManual]);
  }
}

/**
 * `omgvibe endpoint` measures every endpoint and lets the user keep the
 * fastest (re-measured over time) or pin one. `omgvibe endpoint <region|url>`
 * pins without asking; `omgvibe endpoint auto` returns to automatic.
 */
export async function endpointCommand(
  args: readonly string[],
  options: Options,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const target = args[0];
  let config = await loadConfig(env);
  if (target?.toLowerCase() === 'vela') {
    return selectVela(await checkVela(env, config.velaUrl), options, env);
  }

  if (target && target.toLowerCase() !== AUTO) {
    let endpoint;
    try {
      endpoint = resolveEndpoint(target);
    } catch {
      throw new CliError(t().errBadEndpoint(target));
    }
    await pin(endpoint.url, env);
    const message = `${t().endpointSet(endpointLabel(endpoint), endpoint.url)}\n${t().endpointPinned}`;
    reportChoice(endpoint.url, true, message, options.json);
    return;
  }

  const interactive = isInteractive() && !options.yes && !options.json && !target;
  const spinner = interactive ? clack.spinner() : null;
  spinner?.start(t().endpointMeasuring);
  const [results, vela] = await Promise.all([
    probeAll(ENDPOINTS, { env }),
    interactive ? checkVela(env, config.velaUrl) : undefined,
  ]);
  const best = fastest(results);
  spinner?.stop(t().endpointMeasured);

  if (target) config = await setAuto(best?.endpoint.url, env);
  else if (!interactive && best && (!options.json || configuredVelaUrl(config))) {
    config = await updateConfig((current) => rememberRegion(current, best.endpoint.url), env);
  }
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          current: configuredVelaUrl(config) ?? config.endpoint ?? null,
          pinned: Boolean(config.endpointPinned),
          vela: !!configuredVelaUrl(config),
          fastest: best?.endpoint.url ?? null,
          endpoints: results.map((result) => ({ id: result.endpoint.id, url: result.endpoint.url, latency_ms: result.latencyMs })),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (!interactive) {
    process.stdout.write(`${endpointLines(results, best).join('\n')}\n`);
    if (!best) throw new CliError(t().endpointNoneReachable);
    if (!target && configuredVelaUrl(config)) {
      process.stdout.write(`${t().velaDirect}  ${best.endpoint.url}\n`);
      return;
    }
    process.stdout.write(`${t().endpointSet(endpointLabel(best.endpoint), best.endpoint.url)}\n${t().endpointAutoSet}\n`);
    return;
  }

  if (!best) clack.log.warn(t().endpointNoneReachable);
  const unhealthy = vela && needsVelaDoctor(vela);
  if (unhealthy) clack.log.warn(t().velaNoUpstream(vela.url));
  else if (!vela?.available) clack.log.message(dim(t().velaManual));
  const lines = endpointLines(results, best);
  const choice = await ask(
    clack.select<string>({
      message: t().endpointChoose,
      initialValue: configuredVelaUrl(config) && !unhealthy ? 'vela' : config.endpointPinned && config.endpoint ? config.endpoint : AUTO,
      options: [
        { value: AUTO, label: t().endpointAuto },
        {
          value: 'vela', label: 'Vela', disabled: unhealthy,
          hint: vela?.available ? `${vela.url}  ${vela.latencyMs} ms` : unhealthy ? t().endpointUnreachable : t().velaPickInstall,
        },
        ...results.map((result, index) => ({ value: result.endpoint.url, label: lines[index]! })),
      ],
    }),
  );
  if (choice === 'vela' && vela) return selectVela(vela, options, env);
  if (choice === AUTO) {
    await setAuto(best?.endpoint.url, env);
    clack.outro(best ? `${t().endpointSet(endpointLabel(best.endpoint), best.endpoint.url)} ${t().endpointAutoSet}` : t().endpointAutoSet);
    return;
  }
  const chosen = resolveEndpoint(choice);
  await pin(chosen.url, env);
  clack.outro(`${t().endpointSet(endpointLabel(chosen), chosen.url)} ${t().endpointPinned}`);
}
