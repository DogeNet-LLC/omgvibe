import { AGENTS, detectAll } from '../agents';
import { checkKey, type KeyCheck, maskKey } from '../core/account';
import { DEFAULT_ENDPOINT, ENDPOINTS } from '../core/endpoints';
import { cmd, INVOCATION, SHORT_COMMAND } from '../core/invocation';
import { tildify } from '../core/paths';
import { type EndpointSource, endpointLabel, type KeySource, type Options, type ResolvedEndpoint, resolveEndpointFor, resolveKey } from '../core/session';
import { loadSetupState } from '../core/setup-state';
import { type ShortcutState, shortcutState } from '../core/shortcut';
import { loadConfig } from '../core/store';
import { bold, dim, formatInt, green, padEnd, red, yellow } from '../core/ui';
import { PACKAGE_NAME, VERSION } from '../core/version';
import { needsVelaDoctor } from '../core/vela';
import { t } from '../i18n';
import { velaDiagnostics } from './vela';

const keySourceLabel = (source: KeySource): string =>
  source === 'flag' ? t().statusKeyFlag : source === 'env' ? t().statusKeyEnv : t().statusKeySaved;

function endpointSourceLabel(source: EndpointSource): string {
  if (source === 'vela') return t().velaActive;
  if (source === 'fallback') return t().velaDirect;
  if (source === 'default') return t().statusEndpointDefault;
  return source === 'auto' ? t().statusEndpointAuto : t().statusEndpointPinned;
}

function accountLine(masked: string, source: KeySource, check: KeyCheck): string {
  const who = `${masked} (${keySourceLabel(source)})`;
  if (check.ok) return `${green('✓')} ${who}  #${check.account.userId}  ${formatInt(check.account.rpm)} RPM`;
  if (check.reason === 'rejected') return `${red('✗')} ${who}  ${t().loginRejected(check.message)}`;
  if (check.reason === 'throttled') return `${yellow('!')} ${who}  ${t().loginThrottled}`;
  return `${yellow('!')} ${who}  ${t().loginUnverified(check.message)}`;
}

function shortcutLine(shortcut: ShortcutState, env: NodeJS.ProcessEnv): string {
  if (shortcut.state === 'ready') return `${green('✓')} ${SHORT_COMMAND}  ${dim(tildify(shortcut.path, env))}`;
  if (shortcut.state === 'missing') {
    return `${dim('–')} ${SHORT_COMMAND}  ${dim(t().statusShortcutMissing(`npm install -g ${PACKAGE_NAME}`))}`;
  }
  // The full name is only a way out for someone who has omgvibe installed.
  const useLong = INVOCATION.npx ? '' : `  ${t().statusShortcutUseLong(PACKAGE_NAME)}`;
  return `${yellow('!')} ${SHORT_COMMAND}  ${t().statusShortcutTaken(tildify(shortcut.path, env))}${useLong}`;
}

/** `omgvibe status`: who is signed in, which endpoint is in use, and which agents are installed and set up. */
export async function statusCommand(
  options: Options,
  env: NodeJS.ProcessEnv = process.env,
  preflight?: ResolvedEndpoint,
): Promise<void> {
  const config = await loadConfig(env);
  const key = resolveKey(options, config, env);
  const [resolved, agents, state, shortcut] = await Promise.all([
    preflight ?? resolveEndpointFor(options, config, env),
    detectAll(env),
    loadSetupState(env),
    shortcutState(env),
  ]);
  const { endpoint, source } = resolved;
  const [check, vela] = await Promise.all([
    key ? checkKey(endpoint.url, key.key, env) : null,
    velaDiagnostics(config, resolved, state, env),
  ]);
  const fallback = source === 'fallback' ? endpoint : ENDPOINTS.find((region) => region.url === config.endpoint) ?? DEFAULT_ENDPOINT;

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          version: VERSION,
          account: key
            ? {
                key: maskKey(key.key),
                source: key.source,
                valid: check?.ok ?? false,
                ...(check?.ok ? { user_id: check.account.userId, rpm: check.account.rpm, topped_up: check.account.toppedUp } : {}),
              }
            : null,
          endpoint: { id: endpoint.id, url: endpoint.url, source },
          vela: vela.check ? { ...vela.check, active: source === 'vela', fallback: fallback.url } : null,
          short_command: { name: SHORT_COMMAND, state: shortcut.state, path: shortcut.state === 'missing' ? null : shortcut.path },
          agents: agents.map(({ agent, path, version }) => ({
            id: agent.id,
            name: agent.name,
            installed: path !== null,
            path,
            version: version ?? null,
            default_model: config.models?.[agent.id] ?? null,
            setup: state.agents[agent.id]
              ? {
                  model: state.agents[agent.id]!.model ?? null,
                  endpoint: state.agents[agent.id]!.endpoint,
                  vela_unavailable: vela.stopped.includes(agent.id),
                  files: state.agents[agent.id]!.files.map((file) => file.path),
                }
              : null,
          })),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  const lines: string[] = [`${bold('omgvibe')} ${VERSION}`, ''];
  lines.push(bold(t().statusAccount));
  lines.push(`  ${key && check ? accountLine(maskKey(key.key), key.source, check) : `${yellow('!')} ${t().statusSignedOut}  ${dim(t().errNotSignedInHint)}`}`);
  lines.push('', bold(t().statusEndpoint));
  lines.push(`  ${endpointLabel(endpoint)}  ${dim(endpoint.url)}  ${dim(endpointSourceLabel(source))}`);
  if (vela.check) {
    if (needsVelaDoctor(vela.check)) lines.push(`  ${yellow(t().velaNoUpstream(vela.check.url))}`);
    else if (!vela.check.available) lines.push(`  ${yellow(t().velaUnavailable(vela.check.url))}`);
    else if (source !== 'vela') lines.push(`  Vela  ${dim(vela.check.url)}  ${green(t().velaRunning)}`);
    if (source !== 'fallback') lines.push(`  ${t().velaDirect}  ${endpointLabel(fallback)}  ${dim(fallback.url)}`);
  }
  lines.push('', bold(t().statusAgents));

  const nameWidth = Math.max(...AGENTS.map((agent) => agent.name.length));
  const commandWidth = Math.max(...AGENTS.map((agent) => cmd(agent.id).length));
  const versionWidth = Math.max(...agents.map(({ path, version }) => (path ? (version ?? '').length : t().notInstalled.length)));
  for (const { agent, path, version } of agents) {
    const setup = state.agents[agent.id];
    const installed = path ? padEnd(version ?? '', versionWidth) : dim(padEnd(t().notInstalled, versionWidth));
    const details = [
      vela.stopped.includes(agent.id) ? yellow(t().velaSetupStopped(setup!.endpoint)) : '',
      setup
        ? `${t().statusSetupApplied}: ${setup.files.map((file) => tildify(file.path, env)).join(', ')}`
        : path
          ? dim(t().statusSetupNone)
          : '',
      config.models?.[agent.id] ? dim(t().statusDefaultModel(config.models[agent.id]!)) : '',
    ].filter(Boolean);
    lines.push(
      `  ${path ? green('✓') : dim('–')} ${padEnd(agent.name, nameWidth)}  ${dim(padEnd(cmd(agent.id), commandWidth))}  ${installed}  ${details.join('  ')}`.trimEnd(),
    );
  }
  lines.push('', bold(t().statusShortcut), `  ${shortcutLine(shortcut, env)}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
