# omgvibe

*Languages: [English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)*

Run Claude Code, Codex, opencode and other coding agents on [OhMyGPT](https://www.ohmygpt.com) with one command.

```bash
npm install -g omgvibe
ov claude
```

First sign-in uses a running [OhMyGPT Vela](https://github.com/DogeNet-LLC/omgvela) proxy if available. Otherwise omgvibe measures six regional endpoints, saves the fastest and offers to install Vela. Session launches pass the key, endpoint and model to the agent without editing its config.

`ov` is the short name of `omgvibe`; both are installed and run the same program. To try it without installing anything:

```bash
npx omgvibe claude
```

Needs Node.js 20.12 or newer.

## Commands

| Command | What it does |
| --- | --- |
| `ov` | Opens a menu with everything below |
| `ov <agent> [args…]` | Starts an agent on OhMyGPT for this session |
| `ov setup [agent…]` | Writes OhMyGPT into an agent's own config, so it works without omgvibe |
| `ov reset [agent…]` | Undoes what `setup` changed |
| `ov login` / `logout` | Saves or removes your API key |
| `ov models [search…]` | Lists the models you can use, with context window and price |
| `ov status` | Shows sign-in, endpoint and installed agents |
| `ov doctor` | Checks the key, the endpoint and all three API protocols, free of charge |
| `ov endpoint [region\|url\|auto\|vela]` | Measures the endpoints and chooses one |
| `ov update` | Updates omgvibe |

## Agents

| Command | Agent | Protocol | `setup` |
| --- | --- | --- | --- |
| `ov claude` | [Claude Code](https://code.claude.com/docs) | Anthropic Messages | yes |
| `ov codex` | [Codex](https://developers.openai.com/codex) | OpenAI Responses | yes |
| `ov opencode` | [opencode](https://opencode.ai) 1.x and 2.x | OpenAI Chat Completions | yes |
| `ov kilo` | [Kilo Code](https://kilo.ai) | OpenAI Chat Completions | yes |
| `ov qwen` | [Qwen Code](https://github.com/QwenLM/qwen-code) | OpenAI Chat Completions | session only |
| `ov pi` | [Pi](https://pi.dev) | OpenAI Chat Completions | yes |
| `ov codewhale` | [CodeWhale](https://github.com/codewhale-hq/CodeWhale) | OpenAI Chat Completions | yes |

If the agent is not installed, omgvibe shows its install commands and, in a terminal, offers to run one.

Arguments after the agent's name go to the agent unchanged, starting at the first one that is not an omgvibe option:

```bash
ov claude -p "review this diff"
ov codex --model openai/gpt-5.5 exec "fix the failing test"
ov claude -- --model opus        # after --, even --model goes to Claude Code
```

[docs/agents.md](docs/agents.md) lists exactly what each agent receives.

## Choosing a model

`ov models` lists coding models that support at least one agent protocol. Search by ID, name or alias. The agent picker filters the results to its own protocol.

```bash
ov models                 # models suitable for coding agents
ov models claude sonnet   # search
ov claude --model deepseek/deepseek-flash
ov opencode --pick        # choose from a searchable list; the choice is remembered
```

Model IDs come from the live catalog (`GET /v1/models`), which changes every week, so omgvibe ships no model list. A mistyped name is corrected (`claude-sonet-5-5` → `anthropic/claude-sonnet-5-5`); a version that does not exist is never swapped for one that does.

### Defaults

- **Claude Code** keeps its native model choice and its `opus`, `sonnet` and `haiku` aliases. The picker recommends `deepseek/deepseek-flash`. Select **Let Claude Code choose** to clear a previous choice.
- **Codex** prefers `openai/gpt-6.3-astra` with `low` reasoning effort, then `openai/gpt-6.1-terra`. Override effort with `ov codex -c 'model_reasoning_effort="high"'`.
- **opencode, Kilo Code, Qwen Code, Pi and CodeWhale** use `deepseek/deepseek-flash`.

The rolling alias follows new releases. For example, the picker can show the limits and prices of `deepseek/deepseek-v4.1-flash-1214` while sending `deepseek/deepseek-flash`. Choose the dated ID to stay on that release. The six regional endpoints and Vela share a six-hour catalog cache. Custom gateways are isolated by URL. Displayed prices follow the current pricing window.

`--pick`, `setup` and changes in the menu remember a choice per agent. Accepting the untouched menu default keeps it automatic. If Claude Code remembers `deepseek/deepseek-v4.1-flash-1017`, the one-time upgrade changes it to `deepseek/deepseek-flash` so you stay on Flash. For opencode, Kilo Code, Qwen Code, Pi and CodeWhale, the upgrade clears that old override so the agent follows its default. You can select the snapshot again. Run `ov setup` again to update an agent’s own config.

## Session or setup

`ov <agent>` leaves the agent's config alone. Use it to switch providers for one session.

`ov setup` is for an agent you want on OhMyGPT however it is started: a plain `claude`, the Codex desktop app, an IDE extension.

```bash
ov setup claude codex     # or just `ov setup` to pick from a list
ov reset codex
```

`setup` edits only the settings it needs and leaves the rest of the file, comments included, as you wrote it. It shows the changes before applying them, keeps a copy of each file under `~/.omgvibe/backups/`, and records what every setting was before. `reset` puts those values back. A setting you changed after `setup` is left alone and reported.

## Signing in

`ov login` opens a page on ohmygpt.com where you click Authorize while signed in, and a new key comes straight back to the terminal. When the browser runs on another machine (SSH, a container) or `--no-browser` is given, the page shows the key and you paste it into the terminal; a key from the [API keys page](https://www.ohmygpt.com/keys) can be pasted there too. Either way the key is checked with one request and saved in `~/.omgvibe/config.json`, readable only by you.

Without a saved key, omgvibe reads `OHMYGPT_API_KEY`. `--key` sets one for a single run. Order of precedence: `--key`, `OHMYGPT_API_KEY`, the saved key.

```bash
OHMYGPT_API_KEY=sk-... npx omgvibe claude -p "hello"     # CI, containers
```

## Endpoints

### OhMyGPT Vela

[OhMyGPT Vela](https://github.com/DogeNet-LLC/omgvela) is a local proxy that selects a fast route to OhMyGPT. Login respects `--endpoint`, then `OHMYGPT_BASE_URL`, then a pinned endpoint. Otherwise it checks Vela first (normally `http://127.0.0.1:22333`). A healthy Vela becomes the default. If unavailable, interactive login offers background installation after verifying your key. Declining or a failed installation keeps the regional choice. If Vela is already running but cannot reach OhMyGPT, use `npx omgvela@latest doctor` to check the connection.

```bash
ov endpoint vela                     # use Vela or offer installation
npx omgvela@latest service install   # install and start the background service
npx omgvela@latest service start     # restart a stopped service
npx omgvela@latest                   # run in the foreground
```

Each launch checks Vela with a keyless ping. If it cannot reach OhMyGPT, omgvibe measures all six direct routes, uses the fastest and retries Vela next time. `--endpoint vela` requires a healthy proxy for that run. `setup` writes a fixed URL, so keep Vela running for agents started independently. `ov status` and `ov doctor` flag unavailable setup URLs.

### Direct regions

`ov endpoint auto` turns off Vela and measures the six regions. Automatic selection refreshes weekly. Pinning a region or URL also leaves Vela mode.

| Region | Base URL |
| --- | --- |
| `cloudflare` Cloudflare global acceleration | `https://apic1.ohmycdn.com` |
| `us` US direct | `https://api.ohmygpt.com` |
| `asia` Asia optimized | `https://c-z0-api-01.hash070.com` |
| `cn2` Asia, optimized for mainland China | `https://cn2us02.opapi.win` |
| `sg` Singapore | `https://api-ep-sg1.ohmygpt.com` |
| `eu` Europe (Germany) | `https://api-ep-eu1.ohmygpt.com` |

```bash
ov endpoint          # measure and choose
ov endpoint cn2      # always use this one
ov endpoint auto     # back to the fastest
```

`--endpoint` overrides `OHMYGPT_BASE_URL` for one run. Remote requests respect `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY`. Loopback connections bypass proxies. Local launches add loopback hosts to both `NO_PROXY` and `no_proxy`.

## Checking the connection

```text
$ ov doctor
Checking your connection to OhMyGPT  US direct  https://api.ohmygpt.com
  ✓ Endpoint                         reachable, 128 ms
  ✓ API key                          valid, account #1
  ✓ Model list                       208 models
  ✓ OpenAI Chat Completions request  answered in 394 ms
  ✓ OpenAI Responses request         answered in 391 ms
  ✓ Anthropic Messages request       answered in 396 ms

Everything works.  These checks use the free test model and cost nothing.
```

The three requests go to `ohmygpt/mock`, the free test model. `status` and `doctor` take `--json`.

## Options

| Option | Meaning |
| --- | --- |
| `-m`, `--model <id>` | Model to use |
| `--pick` | Choose the model from a searchable list |
| `--endpoint <region\|url\|vela>` | Endpoint for this run |
| `--key <key>` | API key for this run |
| `--lang <en\|zh\|ja>` | Language; the default follows your system locale |
| `--install` | Install a missing agent without asking |
| `-y`, `--yes` | Accept defaults and never prompt |
| `--json` | Machine-readable output for `models`, `status`, `doctor`, `endpoint` |
| `--all` | Include the entire catalog in `models` |
| `--refresh` | Fetch a fresh catalog for `models` |
| `--no-browser` | Paste the key during login without opening a browser |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show the version |
| `--` | Forward the remaining arguments to the agent |

After an agent's name only `--model`/`-m`, `--pick`, `--endpoint`, `--key`, `--lang`, `--install` and `--yes` are omgvibe's, so `ov claude --help` shows Claude Code's help.

## If `ov` is already taken

`ov` is also the name of other programs, among them a terminal pager. If you have one of them:

- **In the directory npm installs commands into** (for example Node.js and the other `ov` both come from Homebrew): `npm install -g omgvibe` stops with `EEXIST` and installs nothing, because npm does not replace files it did not create. Remove or rename the other `ov`, or keep using `npx omgvibe`.
- **Somewhere else, earlier on `PATH`**: the install succeeds, and `ov` goes on running the other program. Use `omgvibe` instead, or move npm's bin directory (`npm prefix -g`) to the front of `PATH`.

`omgvibe status` shows what `ov` runs on your computer.

## What omgvibe adds to requests

Where the agent allows custom headers, omgvibe names it in `X-OhMyGPT-Title` (for example `Claude Code`), with `HTTP-Referer` and `X-OhMyGPT-Categories: cli-agent`. Nothing else is added.

ov sends no telemetry. At most once a day it asks the npm registry whether a newer version exists; `OMGVIBE_NO_UPDATE_CHECK=1` turns that off.

## Coming from 0.2

1.0 replaces the wizard with commands, and adds the short name `ov`. `ov` with no arguments still opens a guided menu.

- The CodeX and Claude Code special-pricing channels have shut down and are gone.
- 0.2 replaced whole config files. 1.0 edits single settings and can undo them.
- 0.2 shipped a fixed model list. 1.0 reads the live catalog, whose IDs have the form `creator/model`.

Configs written by 0.2 keep working where the endpoints still exist. To clear them, restore the `.bak` file 0.2 left next to each config, or remove what it wrote: in `~/.codex/config.toml` the `model_provider = "omg"` line, the `[model_providers.omg]` table and `model_catalog_json`, plus `~/.codex/models.json`; in `~/.claude/settings.json` the `ANTHROPIC_*` entries under `env` and `apiKeyHelper`.

## Development

See [docs/development.md](docs/development.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Support

- [API keys](https://www.ohmygpt.com/keys) · [Billing and top-ups](https://www.ohmygpt.com/billing)
- Documentation: <https://www.ohmygpt.com/docs>
- Issues: <https://github.com/DogeNet-LLC/omgvibe/issues> or help@ohmygpt.com

MIT License. See [LICENSE](LICENSE).
