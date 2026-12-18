import * as clack from '@clack/prompts';

import { loadSetupState } from '../core/setup-state';
import { BILLING_URL, checkKey, cleanKey, KEY_ENV, KEYS_URL, keyProblem, maskKey } from '../core/account';
import { loginPage, startBrowserLogin } from '../core/browser-login';
import { DEFAULT_ENDPOINT, ENDPOINTS, fastest, probeAll, type ProbeResult } from '../core/endpoints';
import { cmd } from '../core/invocation';
import { askForKey } from '../core/key-prompt';
import { paths, tildify } from '../core/paths';
import { BASE_URL_ENV, type Options, rememberRegion, type ResolvedEndpoint, type ResolvedKey, resolveEndpointFor, resolveKey, warnVelaFallback } from '../core/session';
import { type Config, loadConfig, updateConfig } from '../core/store';
import { CliError, confirm, formatInt, isInteractive, note } from '../core/ui';
import { checkVela, configuredVelaUrl, enableVela, needsVelaDoctor } from '../core/vela';
import { t } from '../i18n';
import { AGENTS } from '../agents';
import { endpointLines, openUrl } from './common';
import { offerShortcut } from './shortcut';
import { offerVela } from './vela';

interface LoginResult extends ResolvedKey {
  endpoint: string;
  resolved: ResolvedEndpoint;
}

interface LoginEndpoint extends ResolvedEndpoint {
  results: ProbeResult[];
  best: ProbeResult | null;
  mode: 'fixed' | 'vela' | 'regional';
}

async function chooseEndpoint(options: Options, config: Config, env: NodeJS.ProcessEnv): Promise<LoginEndpoint> {
  const preferred = configuredVelaUrl(config);
  if (options.endpoint || env[BASE_URL_ENV]?.trim() || (config.endpointPinned && config.endpoint && !preferred)) {
    const resolved = await resolveEndpointFor(options, config, env);
    return { ...resolved, results: [], best: null, mode: 'fixed' };
  }
  const vela = await checkVela(env, config.velaUrl ?? (config.endpointPinned ? preferred : undefined));
  if (vela.available) {
    return { endpoint: { id: 'vela', url: vela.url }, source: 'vela', vela, results: [], best: null, mode: 'vela' };
  }
  warnVelaFallback(vela, preferred);
  const results = await probeAll(ENDPOINTS, { env });
  const best = fastest(results);
  const saved = ENDPOINTS.find((region) => region.url === config.endpoint);
  return {
    endpoint: best?.endpoint ?? saved ?? DEFAULT_ENDPOINT, source: preferred ? 'fallback' : best ? 'auto' : 'default',
    vela, results, best, mode: 'regional',
  };
}

/**
 * Asks for a key. The first time it opens the sign-in page, where a click on Authorize sends a new key
 * back to this machine; the prompt takes a pasted key all the while, for when the browser cannot reach
 * this machine and the page shows the key instead.
 */
async function promptForKey(options: Options, env: NodeJS.ProcessEnv, again: boolean): Promise<string> {
  const fromEnv = env[KEY_ENV] ? cleanKey(env[KEY_ENV]!) : '';
  if (fromEnv) {
    clack.log.info(t().loginEnvFound(maskKey(fromEnv)));
    if (await confirm(t().loginEnvUse, { yes: t().yes, no: t().no })) return fromEnv;
  }
  // After a rejected key the sign-in page has had its turn: only the paste prompt is left.
  const listening = again || !options.browser ? null : await startBrowserLogin(loginPage(env)).catch(() => null);
  const browser = listening && openUrl(listening.url, env) ? listening : null;
  if (!browser) listening?.close();
  try {
    if (browser) clack.log.info(t().loginBrowserOpened(browser.url));
    // Without a browser here, the page is opened elsewhere and has no port to send the key to.
    else if (!again) clack.log.info(t().loginBrowserVisit(loginPage(env)));
    const key = await askForKey({
      message: browser ? t().loginBrowserWaiting : t().loginPaste,
      arrival: browser?.key,
      arrivedMessage: t().loginBrowserDone,
      validate: (typed) => {
        const problem = keyProblem(cleanKey(typed));
        if (problem === 'empty') return t().loginPasteEmpty;
        if (problem === 'whitespace') return t().loginPasteWhitespace;
        return undefined;
      },
    });
    return cleanKey(key);
  } finally {
    browser?.close();
  }
}

/**
 * Signs in: gets a key (from `--key`, the environment or a prompt), checks it
 * once against the gateway, and saves it together with the fastest endpoint.
 */
export async function login(
  options: Options,
  env: NodeJS.ProcessEnv = process.env,
  /** True when called from inside another flow (the menu, a launch) that has its own opening and closing lines. */
  embedded = false,
): Promise<LoginResult> {
  const interactive = isInteractive() && !options.yes;
  const given = options.key ? cleanKey(options.key) : !interactive && env[KEY_ENV] ? cleanKey(env[KEY_ENV]!) : '';
  if (!given && !interactive) {
    throw new CliError(t().errNeedsTerminal(cmd('login')), [t().errNotSignedInHint]);
  }
  if (interactive) {
    if (embedded) clack.log.step(t().loginIntro);
    else clack.intro(t().loginIntro);
  }

  // Measuring first means the key is checked over the route the agents will use.
  const config = await loadConfig(env);
  const spinner = interactive ? clack.spinner() : null;
  spinner?.start(t().endpointMeasuring);
  const route = await chooseEndpoint(options, config, env).finally(() => spinner?.stop(t().endpointMeasured));
  if (interactive && route.results.length > 0) {
    if (route.best) clack.log.message(endpointLines(route.results, route.best).join('\n'));
    else clack.log.warn(`${t().endpointNoneReachable} ${t().endpointUsingDefault(route.endpoint.url)}`);
  }

  let key = given;
  for (let attempt = 0; ; attempt += 1) {
    if (!key) key = await promptForKey(options, env, attempt > 0);
    spinner?.start(t().loginChecking);
    const check = await checkKey(route.endpoint.url, key, env);
    if (check.ok) {
      spinner?.stop(t().loginAccepted(check.account.userId, formatInt(check.account.rpm)));
      await save(key, route, env);
      if (route.mode === 'vela') {
        if (interactive) clack.log.success(t().velaDetected(route.endpoint.url));
        else process.stdout.write(`${t().velaDetected(route.endpoint.url)}\n`);
      }
      const saved = t().loginSaved(tildify(paths(env).config, env));
      if (interactive) {
        clack.log.success(saved);
        if (!check.account.toppedUp) clack.log.warn(t().loginNotToppedUp(BILLING_URL));
        if (route.mode === 'regional' && !configuredVelaUrl(config) && !config.velaOffered && route.vela && !needsVelaDoctor(route.vela)) {
          const installed = await offerVela(env);
          if (installed) {
            route.endpoint = { id: 'vela', url: installed.url };
            route.source = 'vela';
            route.vela = installed;
          }
        }
        if (!embedded) {
          // A first sign-in through npx is the moment to offer the installed, shorter command.
          const program = (await offerShortcut(env)) ?? undefined;
          clack.outro(`${t().loginDone} ${t().loginNext(cmd('claude', program))}`);
        }
      } else {
        process.stdout.write(`${t().loginAccepted(check.account.userId, formatInt(check.account.rpm))}\n${saved}\n`);
        if (!check.account.toppedUp) note.warn(t().loginNotToppedUp(BILLING_URL));
      }
      return { key, source: 'saved', endpoint: route.endpoint.url, resolved: route };
    }

    if (check.reason === 'unreachable') {
      spinner?.stop(t().loginUnverified(check.message));
      // The key may be fine; the network is not. Saving it is the user's call.
      if (interactive && !(await confirm(t().loginSaveUnverified, { yes: t().yes, no: t().no }, false))) {
        throw new CliError(t().loginUnverified(check.message), [t().doctorHintNetwork]);
      }
      if (!interactive) throw new CliError(t().loginUnverified(check.message), [t().doctorHintNetwork]);
      await save(key, route, env);
      if (embedded) clack.log.success(t().loginSaved(tildify(paths(env).config, env)));
      else clack.outro(t().loginSaved(tildify(paths(env).config, env)));
      return { key, source: 'saved', endpoint: route.endpoint.url, resolved: route };
    }

    if (check.reason === 'throttled') {
      spinner?.stop(t().loginThrottled);
      throw new CliError(t().loginThrottled);
    }

    spinner?.stop(t().loginRejected(check.message));
    // The gateway locks out after a handful of bad keys; do not let a typo loop run into that.
    if (!interactive || attempt >= 2) {
      throw new CliError(t().loginRejected(check.message), [t().loginRejectedHint(KEYS_URL)]);
    }
    clack.log.info(t().loginRejectedHint(KEYS_URL));
    key = '';
  }
}

async function save(
  key: string,
  route: LoginEndpoint,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await updateConfig((config) => {
    config.apiKey = key;
    // An endpoint given for this run is not a standing choice; a measured one is.
    if (route.mode === 'vela') enableVela(config, route.endpoint.url);
    if (route.mode === 'regional' && route.best) rememberRegion(config, route.best.endpoint.url);
  }, env);
}

/** The key to use, signing in first when there is none and a terminal to ask in. */
export async function ensureSession(options: Options, env: NodeJS.ProcessEnv, preflight?: ResolvedEndpoint) {
  const config = await loadConfig(env);
  const key = resolveKey(options, config, env);
  if (key) {
    const resolved = preflight ?? await resolveEndpointFor(options, config, env);
    return { key: key.key, endpoint: resolved.endpoint, config };
  }
  if (!isInteractive() || options.yes) throw new CliError(t().errNotSignedIn, [t().errNotSignedInHint]);
  const signedIn = await login(options, env, true);
  return { key: signedIn.key, endpoint: signedIn.resolved.endpoint, config: await loadConfig(env) };
}

export async function logout(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = await loadConfig(env);
  if (!config.apiKey) {
    process.stdout.write(`${t().logoutNothing}\n`);
  } else {
    await updateConfig((current) => {
      delete current.apiKey;
    }, env);
    process.stdout.write(`${t().logoutDone}\n`);
  }
  if (env[KEY_ENV]) process.stdout.write(`${t().logoutEnvStill}\n`);
  const state = await loadSetupState(env);
  const configured = AGENTS.filter((agent) => state.agents[agent.id]).map((agent) => agent.name);
  if (configured.length > 0) process.stdout.write(`${t().logoutSetupStill(configured.join(', '))}\n`);
}
