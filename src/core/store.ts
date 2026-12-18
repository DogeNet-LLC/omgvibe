import fs from 'node:fs/promises';

import { t } from '../i18n';
import { DEFAULT_FLASH_MODEL } from './catalog';
import { readText, writeJsonAtomic } from './fsx';
import { cmd } from './invocation';
import { paths } from './paths';

export type Lang = 'en' | 'zh' | 'ja';

export interface Config {
  /** OhMyGPT API key saved by `omgvibe login`. */
  apiKey?: string;
  /** Base URL of the chosen endpoint, without `/v1`. */
  endpoint?: string;
  /** True when the user picked the endpoint by hand; auto-selection then leaves it alone. */
  endpointPinned?: boolean;
  /** When the endpoint was last measured (epoch ms). */
  endpointProbedAt?: number;
  /** Keep the direct regional fallback in endpoint when Vela is enabled. */
  vela?: boolean;
  velaUrl?: string;
  velaOffered?: boolean;
  migrations?: string[];
  lang?: Lang;
  /** Model last used per agent id; the default for the next launch of that agent. */
  models?: Record<string, string>;
  /** Most recently used model IDs, newest first. */
  recentModels?: string[];
  /** Update check bookkeeping. */
  updateCheckedAt?: number;
  latestVersion?: string;
  /** When installing the short command was last suggested to someone running through npx (epoch ms). */
  shortcutMentionedAt?: number;
}

const RECENT_MODELS = 8;
const FLASH_MIGRATION = 'default-flash-1017-to-rolling';

function migrate(config: Config): boolean {
  if (config.migrations?.includes(FLASH_MIGRATION)) return false;
  const old = 'deepseek/deepseek-v4.1-flash-1017';
  // Claude would revert to its native models if we removed the override.
  if (config.models?.claude === old) config.models.claude = DEFAULT_FLASH_MODEL;
  for (const id of ['opencode', 'kilo', 'qwen', 'pi', 'codewhale']) {
    if (config.models?.[id] === old) delete config.models[id];
  }
  if (config.recentModels?.includes(old)) {
    config.recentModels = [...new Set(config.recentModels.map((id) => id === old ? DEFAULT_FLASH_MODEL : id))];
  }
  config.migrations = [...(config.migrations ?? []), FLASH_MIGRATION];
  return true;
}

/**
 * Reads `config.json`. A missing file is an empty config; a corrupt one is
 * reported, because silently starting over would look like a lost login.
 */
export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<Config> {
  const file = paths(env).config;
  const text = await readText(file);
  if (text === null || text.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(t().errConfigJson(file, cmd('login')));
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(t().errConfigJson(file, cmd('login')));
  }
  const config = parsed as Config;
  if (migrate(config)) await saveConfig(config, env).catch(() => undefined);
  return config;
}

/** The file holds the API key, so it is owner-only (0600) inside an owner-only directory. */
export async function saveConfig(config: Config, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { home, config: file } = paths(env);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await writeJsonAtomic(file, config, { mode: 0o600, forceMode: true });
}

export async function updateConfig(
  change: (config: Config) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Config> {
  const config = await loadConfig(env);
  migrate(config); // Mark new configs before the first explicit choice.
  change(config);
  await saveConfig(config, env);
  return config;
}

/** Remembers a model as the next default for `agentId` and moves it to the front of the recents. */
export function rememberModel(config: Config, agentId: string, modelId: string): void {
  config.models = { ...config.models, [agentId]: modelId };
  config.recentModels = [modelId, ...(config.recentModels ?? []).filter((id) => id !== modelId)].slice(
    0,
    RECENT_MODELS,
  );
}
