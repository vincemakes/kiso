<div align="center">

[English](README.md) · **简体中文**

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/lockup-dark.png"><img src="assets/readme/lockup-light.png" height="44" alt="kiso"></picture>

### 把活交给它。Kiso 负责做完。

开源的 agent，在你自己的电脑上干活，用你选的模型。<br>
终端和浏览器里都能用，手机上也能接着管。

<sub><b>v0.64.0</b> · Node ≥ 22 · macOS 和 Linux</sub>

[![npm](https://img.shields.io/npm/v/@vincemakes/kiso-code?label=npm&style=flat-square&color=4b5160)](https://www.npmjs.com/package/@vincemakes/kiso-code) [![CI](https://img.shields.io/github/actions/workflow/status/vincemakes/kiso/ci.yml?branch=main&label=CI&style=flat-square&color=4b5160)](https://github.com/vincemakes/kiso/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-4b5160?style=flat-square)](LICENSE)

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.webp"><img src="assets/readme/hero-light.webp" width="100%" alt="Kiso 在浏览器窗口、终端和手机上：同一个项目，它的对话、跑过的步骤和回答"></picture>

**[安装](#安装)** &nbsp;·&nbsp; **[文档](#文档)** &nbsp;·&nbsp; **[kiso.work](https://kiso.work)**

</div>

## 安装

**终端。** macOS 和 Linux，Node 22 或更高。

```bash
npm install -g @vincemakes/kiso-code
```

**浏览器。** 就是图里这个应用，只在这台电脑上打开。详见 [docs/web.md](docs/web.md)。

```bash
npm install -g @vincemakes/kiso-web
kiso web
```

**Mac 应用** · *即将推出。* 同一个应用，单独一个窗口，Apple 芯片。签名之前，[从源码构建](apps/desktop/README.md)。

**手机。** 浏览器版按触屏排好。在电脑上用 `kiso web --remote`，配合 `tailscale serve`，手机就能打开：[怎么设置](docs/web-remote.md)。

然后接上模型，在项目文件夹里开始：

```bash
kiso login deepseek      # 或 anthropic / openai / zai
kiso login chatgpt       # ChatGPT 订阅：浏览器登录，不需要密钥
kiso login --endpoint https://gateway.example/v1   # 网关：密钥只发给这个网关
kiso
```

<sub>不装也能试：`npx @vincemakes/kiso-code`。第一次运行不需要密钥：先放一段脚本演示，花钱之前就能看清它的样子。密钥从不写进配置文件；模型档、思考档位等全部选项见 [docs/configuration.md](docs/configuration.md)。</sub>

<sub>暂时还不支持：Windows，以及电脑关着也能干活的云端 agent。</sub>

<br>

<div align="center">

### 每一处改动，都看得见。

文件、diff 和提交就在对话旁边。<br>每一步都写明跑了什么、结果如何。

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/changes-dark.webp"><img src="assets/readme/changes-light.webp" width="100%" alt="浏览器里的 Kiso：左边是对话，旁边是改动文件 src/report.js 的 diff"></picture>

<br>

### 杀掉它，它接着做。

崩溃、合上笔记本、`kill -9`：`kiso resume` 从已提交的持久前缀接着做。<br>中断时还没生成完的回复会重新生成；结果不确定的命令交给人决定，绝不悄悄重做。

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/resume-dark.webp"><img src="assets/readme/resume-light.webp" width="100%" alt="重启之后的 Kiso：一张卡片说明 npm run migrate 运行时 Kiso 停了，可能跑完也可能没跑完，下面是「Run it again」和「Skip it」"></picture>

<br>

### 你有的模型都能用。

DeepSeek、Claude、GPT、Z.ai、ChatGPT 订阅，或你自己的网关。<br>每个对话选一个，再选它想多深。

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/models-dark.webp"><img src="assets/readme/models-light.webp" width="100%" alt="Kiso 的模型菜单，列出一个 DeepSeek、一个 Claude 和一个 GLM 模型"></picture>

<br>

### 在手机上回它。

看进度、批准、发消息、停下。<br>一个对话在终端、浏览器和手机之间，回合之间就能换手。

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-dark.webp"><img src="assets/readme/phone-light.webp" width="100%" alt="两部手机：一部显示 Kiso 里的一个对话，另一部显示项目和它们的对话列表"></picture>

</div>

<br>

## 还有这些

- **看得清它在干什么。** 每轮结束都显示输入、输出、缓存命中和速度；每个会话都是一份可以直接读的 JSONL 日志。[用量](docs/usage.md)
- **长任务不会撑爆。** 用到窗口一半（最多 400K）就在下次请求前压缩。[上下文](docs/context.md)
- **说一次就记住。** “以后都……”会变成这个项目的一条短笔记，放在仓库之外。[记忆](docs/features.md#it-remembers-what-you-told-it-about-a-project)
- **长命令一直跑。** 变成后台任务，从不被杀掉；结束时模型会收到通知。[后台任务](docs/features.md#background-tasks)
- **先问再动。** 四种审批模式；对准家目录、工作区根目录或它的 `.git` 的破坏性命令，在任何模式下都会被拒绝。[模式](docs/features.md#approval-modes)
- **扩展就是普通文件。** 一个 `.mjs` 文件，不需要构建；内置 MCP、技能和子代理。[扩展](docs/extensions.md)
- **Work 之间能互相联络**（kiso web 里）：找到另一个、给它写信，或者开一个新的。[会话](docs/web-sessions.md)
- **小而可读。** 内核上限 2,200 行（现在 2,128 行），每个会话一份 JSONL 日志，60 份 ADR，每份都写明为什么。[设计](docs/architecture.md)
- **每个小版本都实测。** 每个小版本（0.x.0）发版前，都和上一版在同一条路由上做配对测试。[测试](bench/README.md)

会话里按 `?` 看按键，`/help` 看命令。`ctrl+v` 贴剪贴板里的图片（仅 macOS；其他系统请在消息里写上图片的路径）。全部说明见 [docs/cli.md](docs/cli.md)。

<details>
<summary><b>审批与凭据，精确说法</b></summary>

<br>

模式只是 `deny > allow > ask` 这条链里的一票：保存过的“不再询问”规则在任何模式下都照样放行，切换模式不会撤销它。这些规则存在 `~/.kiso/extensions/dont-ask-again.mjs`，删掉一条就会重新询问。四种模式和底线见 [docs/features.md](docs/features.md#approval-modes)。

**哪些子进程会被剥离凭据。** 模型能触发运行的两类：shell 工具，以及用 stdio 启动的 MCP 服务器。它们拿不到模型商的凭据：已知的密钥变量、以 `_API_KEY` 或 `_AUTH_TOKEN` 结尾的变量、以及模型档 `apiKeyEnv` 指定的变量都会被去掉。不剥离的：subagent 的子进程（它就是 kiso 本身，要连模型），以及你自己启动的程序（`$EDITOR`、登录用的浏览器、`kiso update`），它们照常继承你的环境。

</details>

## 使用方式

这个助手建在 `@vincemakes/kiso-runtime` 之上：一个持久的、只追加的会话存储，一个 agent 工厂，和一条带类型的事件流。

```ts
import { defineTool } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "@vincemakes/kiso-runtime";
import { createAnthropicAdapter } from "@vincemakes/kiso-provider-anthropic";
import Anthropic from "@anthropic-ai/sdk";

const agent = createAgent({
  model: "claude-sonnet-5",
  tools: [
    defineTool({
      name: "add",
      description: "Add two numbers",
      parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"], additionalProperties: false },
      execute: async ({ a, b }) => ({ content: String(a + b), isError: false }),
    }),
  ],
  store: new SessionStore("./sessions"),          // append-only JSONL
  adapter: createAnthropicAdapter(new Anthropic()),
});

const session = await agent.session({ id: "demo" });
for await (const ev of session.run("What is 2+3?")) {
  switch (ev.type) {
    case "text_delta": process.stdout.write(ev.text); break;
    case "terminal": console.log("\n", ev.outcome.kind); break;
  }
}
```

SDK 入门见 [docs/getting-started.md](docs/getting-started.md)。

## 文档

| | |
|---|---|
| 上手 | [cli-quickstart.md](docs/cli-quickstart.md) · [getting-started.md](docs/getting-started.md) |
| 使用 | [features.md](docs/features.md) · [web.md](docs/web.md) · [web-remote.md](docs/web-remote.md) · [web-sessions.md](docs/web-sessions.md) |
| 参考 | [cli.md](docs/cli.md) · [configuration.md](docs/configuration.md) · [extensions.md](docs/extensions.md) · [sdk.md](docs/sdk.md) |
| 设计 | [durability.md](docs/durability.md) · [context.md](docs/context.md) · [architecture.md](docs/architecture.md) · [kernel-rule.md](docs/kernel-rule.md) · [ADR](docs/adrs/README.md) |
| 现状 | [status.md](docs/status.md) · [bench/README.md](bench/README.md) |

## 许可

MIT
