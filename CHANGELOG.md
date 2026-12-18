# Changelog

## 1.2.0

- **Rolling model aliases.** Reads `aliases` from `GET /v1/models` (catalog cache schema 3), resolves aliases to canonical metadata without rewriting the alias ID, preserves provider-qualified IDs (`provider:model`), and stops rewriting gateway bare aliases such as `deepseek-chat` into legacy models.
- **Updated default models.** opencode, Kilo Code, Qwen Code, Pi and CodeWhale now default to the rolling alias `deepseek/deepseek-flash` (currently `deepseek/deepseek-v4.1-flash-1214`); Claude Code keeps its native default when launched without `--model` and recommends `deepseek/deepseek-flash` in pickers and `setup`; Codex now defaults to `openai/gpt-6.3-astra` with `model_reasoning_effort = "low"` (honouring explicit `-c model_reasoning_effort=...` overrides, falling back to `openai/gpt-6.1-terra`). A one-time migration moves saved `deepseek/deepseek-v4.1-flash-1017` defaults onto `deepseek/deepseek-flash`, and the interactive hub no longer pins an untouched default.
- **OhMyGPT Vela integration & onboarding.** `ov login` automatically detects a reachable local Vela proxy (`http://127.0.0.1:22333` or `omgvela status --json`) and sets it as the default endpoint, or offers to install Vela as a background service (`npx omgvela@latest service install`) during interactive onboarding. When Vela is the active endpoint, every launch verifies live service and upstream connectivity and automatically measures all six regional endpoints to fall back to the fastest route if Vela is stopped or unreachable. Added `ov endpoint vela`, Vela diagnostics in `ov status` and `ov doctor`, loopback proxy bypass in HTTP requests and child `NO_PROXY`, and strict `5xx` / `X-Omgvela-Error` reachability checks.
- **More accurate catalog pricing, capabilities and diagnostics.** Checks `providers[].pricing` for hosted `web_search` support, evaluates time-window / weekday / exclusion-range / input-threshold pricing conditions at display time, scopes catalog cache across OhMyGPT endpoints vs custom gateways, preserves `lifecycle.successor`, fixes `claudecode/claude-*` context window handling and Codex `setup` window parity, and reports gateway `error.code`-specific hints in `ov doctor`.

## 1.1.1

- **Top-up check reads US dollars.** Whether an account has ever topped up, which decides the "top up first" warning after `ov login`, now comes from the total in US dollars that `GET /v1/me` reports. The total in yuan, which the gateway keeps only for older clients and rounds down to whole yuan, is read only when the dollar total is missing.

## 1.1.0

- **Sign in through the browser.** `ov login` (and the first `ov <agent>`) opens a sign-in page on ohmygpt.com; one click on Authorize there sends a new key back to the terminal, with no key to create, copy or paste. When the browser cannot reach the terminal's machine (SSH, containers, `--no-browser`), the page shows the key and the terminal takes it pasted. A key you already have can be pasted at the same prompt.
- **New default models.** Codex starts on `openai/gpt-6.1-terra`; opencode, Kilo Code, Qwen Code, Pi and CodeWhale start on `deepseek/deepseek-v4.1-flash-1017`. Claude Code still uses its own default. `--model` and a model picked earlier are unaffected.

## 1.0.0

A rewrite. The wizard that wrote config files is now a launcher with commands.

- **`ov`**, a short name installed next to `omgvibe` by `npm install -g omgvibe`. `npx omgvibe` still works without installing, and offers the install on first use.
- **`ov <agent>`** starts Claude Code, Codex, opencode (1.x and 2.x), Kilo Code, Qwen Code, Pi or CodeWhale on OhMyGPT for one session, without touching the agent's config. Arguments after the agent's name pass through.
- **`ov setup` / `reset`** write OhMyGPT into an agent's own config and take it back out. Only the needed settings are edited; comments and everything else in the file are kept; each change is recorded and can be undone.
- **Live model catalog.** Models, context windows and prices come from `GET /v1/models`. `--model` accepts any ID and corrects a mistyped name; `--pick` opens a searchable list; `ov models` lists and searches.
- **Six regional endpoints**, measured on a warm connection; the fastest is used and re-measured weekly. `ov endpoint` pins one.
- **`ov login`** checks the key before saving it. `OHMYGPT_API_KEY` and `--key` work without signing in.
- **`ov doctor`** checks the key, the endpoint and all three protocols against the free test model. **`ov status`** shows what is installed and set up.
- Codex: hosted web search is turned off for models that do not have it, which the gateway would otherwise reject.
- Claude Code: the real context window is passed for models that are not Claude's.
- Requests name the agent in `X-OhMyGPT-Title`.
- omgvibe's own requests honour `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`.
- English, 简体中文 and 日本語, following the system locale.
- One bundled file, no runtime dependencies. Requires Node.js 20.12 or newer.

Removed: the CodeX and Claude Code special-pricing channels, which have shut down; the built-in model list; the generated Codex `models.json`.

## 0.2.7 and earlier

- 0.2.x: default target CodeX; unified `/v1` endpoints with latency testing; OpenCode and CodeWhale targets; a generated Codex model catalog; a "Claude Models Only" target.
- 0.1.x: the first interactive wizard for CodeX and Claude Code, in English, Chinese and Japanese.
