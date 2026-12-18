import * as clack from '@clack/prompts';

import { isLoopbackUrl } from '../core/http';
import { cmd } from '../core/invocation';
import type { ResolvedEndpoint } from '../core/session';
import type { SetupState } from '../core/setup-state';
import { type Config, updateConfig } from '../core/store';
import { confirm, dim } from '../core/ui';
import {
  checkVela,
  configuredVelaUrl,
  enableVela,
  installVelaService,
  isVelaUrl,
  needsVelaDoctor,
  probeVelaPing,
  VELA_SERVICE_INSTALL_CMD,
  type VelaStatus,
} from '../core/vela';
import { t } from '../i18n';

/** Login and the endpoint picker share the same consent and verified install flow. */
export async function offerVela(env: NodeJS.ProcessEnv): Promise<VelaStatus | undefined> {
  clack.log.info(t().velaIntro(VELA_SERVICE_INSTALL_CMD));
  const yes = await confirm(t().velaAsk, { yes: t().yes, no: t().no });
  await updateConfig((config) => {
    config.velaOffered = true;
  }, env);
  if (!yes) {
    clack.log.message(dim(t().velaLater(cmd('endpoint vela'))));
    return;
  }
  const result = await installVelaService(env);
  if (!result.ok) {
    if (result.check && needsVelaDoctor(result.check)) {
      clack.log.warn(t().velaNoUpstream(result.check.url));
      return;
    }
    const reason = result.reason === 'unsupported' ? t().velaUnsupported : t().velaFailed;
    clack.log.warn(`${reason} ${t().velaManual}`);
    return;
  }
  await updateConfig((config) => enableVela(config, result.check.url), env);
  clack.log.success(t().velaInstalled(result.check.url));
  return result.check;
}

/** A setup writes a fixed URL. Even if a new Vela port works, the old one can be down. */
export async function velaDiagnostics(
  config: Config,
  resolved: ResolvedEndpoint,
  state: SetupState,
  env: NodeJS.ProcessEnv,
) {
  const preferred = configuredVelaUrl(config);
  const check = resolved.vela ?? (preferred ? await checkVela(env, preferred) : undefined);
  const setups = Object.entries(state.agents).filter(([, setup]) =>
    isLoopbackUrl(setup.endpoint) && (setup.vela || isVelaUrl(setup.endpoint, config) || setup.endpoint === env.OMGVIBE_VELA_URL),
  );
  const urls = new Set(setups.map(([, setup]) => setup.endpoint));
  const stopped = new Set<string>();
  await Promise.all([...urls].map(async (url) => {
    if (url === check?.url) {
      if (!check.available) stopped.add(url);
      return;
    }
    if ((env.OMGVIBE_VELA_URL && env.OMGVIBE_VELA_URL !== url) || !(await probeVelaPing(url, env)).ok) stopped.add(url);
  }));
  return { check, stopped: setups.filter(([, setup]) => stopped.has(setup.endpoint)).map(([id]) => id) };
}
