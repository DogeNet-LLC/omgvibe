# omgvibe

*语言: [English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)*

一条命令，让 Claude Code、Codex、opencode 等编程 Agent 跑在 [OhMyGPT](https://www.ohmygpt.com) 上。

```bash
npm install -g omgvibe
ov claude
```

首次登录时，omgvibe 会优先使用正在运行且连接正常的 [OhMyGPT Vela](https://github.com/DogeNet-LLC/omgvela)。如果 Vela 不可用，omgvibe 会给六个地区节点测速，保存最快的节点，并询问是否安装 Vela。启动会话时会传入 Key、节点和模型，Agent 自己的配置文件保持不变。

`ov` 是 `omgvibe` 的短名，两个命令会一起装上，运行的是同一个程序。不想安装、只想先试试：

```bash
npx omgvibe claude
```

需要 Node.js 20.12 或更高版本。

## 命令

| 命令 | 作用 |
| --- | --- |
| `ov` | 打开菜单，下面的功能都在里面 |
| `ov <agent> [参数…]` | 本次会话在 OhMyGPT 上启动 Agent |
| `ov setup [agent…]` | 把 OhMyGPT 写进 Agent 自己的配置，不经 omgvibe 也能用 |
| `ov reset [agent…]` | 撤销 `setup` 的改动 |
| `ov login` / `logout` | 保存或删除 API Key |
| `ov models [关键字…]` | 列出可用模型，带上下文长度和价格 |
| `ov status` | 查看登录状态、节点和已安装的 Agent |
| `ov doctor` | 检查 Key、节点和三种 API 协议，不产生费用 |
| `ov endpoint [地区\|url\|auto\|vela]` | 测速并选择节点 |
| `ov update` | 更新 omgvibe |

## 支持的 Agent

| 命令 | Agent | 协议 | `setup` |
| --- | --- | --- | --- |
| `ov claude` | [Claude Code](https://code.claude.com/docs) | Anthropic Messages | 支持 |
| `ov codex` | [Codex](https://developers.openai.com/codex) | OpenAI Responses | 支持 |
| `ov opencode` | [opencode](https://opencode.ai) 1.x 与 2.x | OpenAI Chat Completions | 支持 |
| `ov kilo` | [Kilo Code](https://kilo.ai) | OpenAI Chat Completions | 支持 |
| `ov qwen` | [Qwen Code](https://github.com/QwenLM/qwen-code) | OpenAI Chat Completions | 仅会话 |
| `ov pi` | [Pi](https://pi.dev) | OpenAI Chat Completions | 支持 |
| `ov codewhale` | [CodeWhale](https://github.com/codewhale-hq/CodeWhale) | OpenAI Chat Completions | 支持 |

Agent 没装时，omgvibe 会列出它的安装命令；在终端里还会问你要不要直接装。

Agent 名称之后的参数，从第一个不属于 omgvibe 的开始，原样交给 Agent：

```bash
ov claude -p "review 这个 diff"
ov codex --model openai/gpt-5.5 exec "修好失败的测试"
ov claude -- --model opus        # -- 之后，连 --model 也交给 Claude Code
```

每个 Agent 具体收到哪些参数和变量，见 [docs/agents.md](docs/agents.md)。

## 选模型

`ov models` 列出至少支持一种 Agent 协议的编程模型，可按 ID、名称或别名搜索。每个 Agent 的选择器只显示与其协议兼容的模型。

```bash
ov models                 # 适合编程 Agent 的模型
ov models claude sonnet   # 搜索
ov claude --model deepseek/deepseek-flash
ov opencode --pick        # 从可搜索的列表里选，选过会记住
```

模型 ID 取自实时目录（`GET /v1/models`）。目录每周都在变，所以 omgvibe 不内置模型表。名字拼错会自动纠正（`claude-sonet-5-5` → `anthropic/claude-sonnet-5-5`）；版本号对不上时不会替你换成别的版本。

### 默认模型

- **Claude Code** 默认自行选择模型，保留 `opus`、`sonnet` 和 `haiku` 别名。选择器推荐 `deepseek/deepseek-flash`。选择让 Claude Code 自行决定可清除之前的选择。
- **Codex** 优先使用 `openai/gpt-6.3-astra`，推理强度为 `low`，备选为 `openai/gpt-6.1-terra`。可用 `ov codex -c 'model_reasoning_effort="high"'` 调整推理强度。
- **opencode、Kilo Code、Qwen Code、Pi 和 CodeWhale** 默认使用 `deepseek/deepseek-flash`。

滚动别名会随模型版本更新。例如，选择器可以显示 `deepseek/deepseek-v4.1-flash-1214` 的上下文和价格，实际请求仍使用 `deepseek/deepseek-flash`。想固定版本时请选带日期的 ID。六个地区节点与 Vela 共用一份模型目录缓存，有效期为六小时。自定义网关按 URL 隔离。价格按当前时段计算。

`--pick`、`setup` 和菜单中主动更改的选项会按 Agent 记住。直接接受菜单初始默认值会保留自动选择。如果 Claude Code 记住了 `deepseek/deepseek-v4.1-flash-1017`，升级时会将其改为 `deepseek/deepseek-flash`，继续使用 Flash。opencode、Kilo Code、Qwen Code、Pi 和 CodeWhale 会清除此旧设置，跟随各自的默认模型。迁移只执行一次，之后仍可重新选择旧版本。要更新 Agent 自己的配置，请重新运行 `ov setup`。

## 会话还是 setup

`ov <agent>` 保留 Agent 自己的配置，适合临时切换服务商。

想让 Agent 不管怎么启动都走 OhMyGPT（直接敲 `claude`、Codex 桌面端、IDE 插件），用 `ov setup`。

```bash
ov setup claude codex     # 不带参数则从列表里选
ov reset codex
```

`setup` 只改它需要的那几项，文件里其余内容连同注释都保持原样。改之前会先列出要改什么；每个文件在 `~/.omgvibe/backups/` 下留一份备份，每一项原来的值也都记了下来。`reset` 把这些值放回去；你在 `setup` 之后自己改过的项不会动，并会告诉你。

## 登录

`ov login` 会打开 ohmygpt.com 上的登录页，你在登录状态下点“授权”，新 Key 就直接回到终端。浏览器和终端不在同一台机器上（SSH、容器），或者加了 `--no-browser` 时，页面会显示这个 Key，把它粘贴到终端即可；[API Key 页面](https://www.ohmygpt.com/keys)上已有的 Key 也可以粘贴。两种方式拿到的 Key 都会先用一次请求校验，再保存到 `~/.omgvibe/config.json`，只有你本人可读。

没有保存 Key 时，omgvibe 读取环境变量 `OHMYGPT_API_KEY`；`--key` 只对当次运行生效。优先级：`--key`、`OHMYGPT_API_KEY`、已保存的 Key。

```bash
OHMYGPT_API_KEY=sk-... npx omgvibe claude -p "hello"     # CI、容器
```

## 节点

### OhMyGPT Vela

[OhMyGPT Vela](https://github.com/DogeNet-LLC/omgvela) 是自动选择快速线路的本地智能代理。登录依次优先使用 `--endpoint`、`OHMYGPT_BASE_URL` 和手动固定的节点。未指定时，先检查 Vela（默认 `http://127.0.0.1:22333`）。连接正常就直接设为默认节点。否则，交互式登录会在验证 Key 后询问是否安装后台服务。拒绝或安装失败时保留测速选出的节点。如果 Vela 已在运行但无法连接 OhMyGPT，请运行 `npx omgvela@latest doctor` 检查连接。

```bash
ov endpoint vela                     # 启用 Vela，必要时询问是否安装
npx omgvela@latest service install   # 安装并启动后台服务
npx omgvela@latest service start     # 启动已停止的服务
npx omgvela@latest                   # 前台运行
```

每次启动都会发送不带 Key 的探测请求。如果 Vela 无法连接 OhMyGPT，omgvibe 会重新测量六个直连节点并使用最快的一个，下次启动再试 Vela。显式指定 `--endpoint vela` 时，Vela 不可用就会报错。`setup` 写入固定地址，独立启动 Agent 时请保持 Vela 运行。`ov status` 和 `ov doctor` 会提示配置中不可用的 Vela 地址。

### 直连节点

`ov endpoint auto` 关闭 Vela 模式并给六个地区节点测速，之后每周重测一次。固定地区或 URL 也会退出 Vela 模式。

| 地区 | Base URL |
| --- | --- |
| `cloudflare` Cloudflare 全球加速 | `https://apic1.ohmycdn.com` |
| `us` 美国直连 | `https://api.ohmygpt.com` |
| `asia` 亚洲优化 | `https://c-z0-api-01.hash070.com` |
| `cn2` 亚洲（中国大陆优化） | `https://cn2us02.opapi.win` |
| `sg` 新加坡 | `https://api-ep-sg1.ohmygpt.com` |
| `eu` 欧洲（德国） | `https://api-ep-eu1.ohmygpt.com` |

```bash
ov endpoint          # 测速并选择
ov endpoint cn2      # 固定用这个
ov endpoint auto     # 恢复自动选最快
```

`--endpoint` 优先于 `OHMYGPT_BASE_URL`，仅影响本次运行。远程请求遵循 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY` 和 `NO_PROXY`。本地回环连接绕过代理，启动 Agent 时会将回环地址追加到 `NO_PROXY` 和 `no_proxy`。

## 检查连接

```text
$ ov doctor
正在检查与 OhMyGPT 的连接  美国直连  https://api.ohmygpt.com
  ✓ 节点                          可达，128 ms
  ✓ API Key                       有效，账户 #1
  ✓ 模型列表                      208 个模型
  ✓ OpenAI Chat Completions 请求  394 ms 内返回
  ✓ OpenAI Responses 请求         391 ms 内返回
  ✓ Anthropic Messages 请求       396 ms 内返回

一切正常。  以上检查用的是免费测试模型，不产生费用。
```

三次请求发给免费测试模型 `ohmygpt/mock`。`status` 和 `doctor` 支持 `--json`。

## 选项

| 选项 | 含义 |
| --- | --- |
| `-m`、`--model <id>` | 要用的模型 |
| `--pick` | 从可搜索的列表里选模型 |
| `--endpoint <地区\|url\|vela>` | 本次使用的节点 |
| `--key <key>` | 本次使用的 API Key |
| `--lang <en\|zh\|ja>` | 语言，默认跟随系统 |
| `--install` | Agent 未安装时直接安装，不再询问 |
| `-y`、`--yes` | 全部采用默认值，不提问 |
| `--json` | `models`、`status`、`doctor`、`endpoint` 输出 JSON |
| `--all` | `models` 显示全部模型 |
| `--refresh` | `models` 重新获取目录 |
| `--no-browser` | 登录时直接粘贴 Key，不打开浏览器 |
| `-h`、`--help` | 显示帮助 |
| `-v`、`--version` | 显示版本 |
| `--` | 将剩余参数转交给 Agent |

Agent 名称之后，只有 `--model`/`-m`、`--pick`、`--endpoint`、`--key`、`--lang`、`--install`、`--yes` 归 omgvibe，所以 `ov claude --help` 显示的是 Claude Code 的帮助。

## 如果 `ov` 已经被占用

还有别的程序也叫 `ov`，其中一个是终端文本查看器。如果你装了这样的程序：

- **它就在 npm 放命令的目录里**（比如 Node.js 和那个 `ov` 都是用 Homebrew 装的）：`npm install -g omgvibe` 会报 `EEXIST` 并且什么都不安装，因为 npm 不会替换不是它创建的文件。请移除或改名那个 `ov`，或者继续用 `npx omgvibe`。
- **它在别的目录，而且在 `PATH` 里更靠前**：安装会成功，但 `ov` 运行的仍是那个程序。请改用 `omgvibe`，或者把 npm 的 bin 目录（`npm prefix -g`）挪到 `PATH` 最前面。

`omgvibe status` 会显示你的电脑上 `ov` 运行的是什么。

## omgvibe 往请求里加了什么

在 Agent 支持自定义请求头的地方，omgvibe 用 `X-OhMyGPT-Title` 标明是哪个 Agent（例如 `Claude Code`），并带上 `HTTP-Referer` 和 `X-OhMyGPT-Categories: cli-agent`。除此之外不加别的。

omgvibe 不上报任何遥测数据。它每天最多向 npm registry 查一次有没有新版本，设置 `OMGVIBE_NO_UPDATE_CHECK=1` 可以关掉。

## 从 0.2 升级

1.0 把向导换成了命令，并新增短名 `ov`；不带参数运行 `ov` 仍然会打开引导菜单。

- CodeX 与 Claude Code 特价渠道已停止服务，相关选项已移除。
- 0.2 会整体覆盖配置文件；1.0 只改单项设置，并且可以撤销。
- 0.2 内置固定的模型表；1.0 读取实时目录，模型 ID 的形式是 `creator/model`。

0.2 写下的配置，在节点仍然存在的情况下可以继续用。想清掉的话，恢复 0.2 留在配置文件旁边的 `.bak`，或者删除它写入的内容：`~/.codex/config.toml` 里的 `model_provider = "omg"`、`[model_providers.omg]` 表和 `model_catalog_json`，以及 `~/.codex/models.json`；`~/.claude/settings.json` 里 `env` 下的 `ANTHROPIC_*` 各项和 `apiKeyHelper`。

## 开发

见 [docs/development.md](docs/development.md)。版本变更记录在 [CHANGELOG.md](CHANGELOG.md)。

## 支持

- [API Key](https://www.ohmygpt.com/keys) · [账单与充值](https://www.ohmygpt.com/billing)
- 文档：<https://www.ohmygpt.com/docs>
- 问题反馈：<https://github.com/DogeNet-LLC/omgvibe/issues> 或 help@ohmygpt.com

MIT 许可证，见 [LICENSE](LICENSE)。
