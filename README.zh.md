<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/lockup-dark.png"><img src="assets/readme/lockup-light.png" height="52" alt="kiso"></picture>

### 断了能接着做的持久 agent 运行框架（harness）。

**终端里用，浏览器里也能用。哪家的模型都能接。`kill -9` 也不丢东西。**<br>
TypeScript 内核上限 2,200 行，上面建了一个编程助手。

<b>v0.61.1</b> · Node ≥ 22 · macOS 和 Linux

[![npm](https://img.shields.io/npm/v/@vincemakes/kiso-code?label=npm&color=111111)](https://www.npmjs.com/package/@vincemakes/kiso-code) [![CI](https://img.shields.io/github/actions/workflow/status/vincemakes/kiso/ci.yml?branch=main&label=CI&color=111111)](https://github.com/vincemakes/kiso/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-111111)](LICENSE) ![macOS](https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=white) ![Linux](https://img.shields.io/badge/Linux-000000?logo=linux&logoColor=white)

**[安装](#快速开始)** &nbsp;·&nbsp; **[kiso web](#kiso-web)** &nbsp;·&nbsp; **[文档](#文档)** &nbsp;·&nbsp; **[kiso.work](https://kiso.work)** &nbsp;·&nbsp; [English](README.md) · **简体中文**

<br>

<img src="assets/readme/web.png" width="900" alt="kiso web：weather-cli 文件夹里的一个 Work。用户要求给请求加上带退避的重试；kiso 读了客户端、改了代码、写了测试、跑了测试、启动了开发服务器，最后用一张表说明新的行为。右侧栏显示开发服务器作为后台任务在运行，以及改动的两个文件。">

</div>

<br>

## kiso 适合你吗

- **你会换模型。** DeepSeek、Claude、GPT、ChatGPT 订阅，或任何 OpenAI 兼容的端点和网关，每个都能用它支持的推理强度。
- **你的任务很长，进程会死。** 崩溃、`kill -9`、合上笔记本：`kiso resume` 从已提交的地方接着做。结果不确定的命令交给你决定，绝不悄悄重做。
- **你想看清它在干什么。** 每轮结束都显示输入、输出、缓存命中和速度；每个会话都是一份可以直接读的 JSONL 日志。
- **你自己也在做 agent。** 这套运行框架本身就是一个库：持久的会话存储、agent 工厂和带类型的事件流。

如果你要的是机器关着也能干活的云端 agent，或者现在就要在 Windows 上用，kiso 暂时还不是。

## 终端或浏览器，同一个助手

<table>
<tr>
<td width="50%"><img src="assets/readme/screenshot.png" alt="深色终端里的 kiso：一段绿色的新增测试 diff，随后测试套件作为后台任务启动，状态行显示“1 task running”"></td>
<td width="50%"><img src="assets/readme/web-diff.png" alt="kiso web：展开一次运行的过程，src/client.mjs 的修改和新建的测试文件都以 diff 显示"></td>
</tr>
<tr>
<td><b>kiso</b> 在终端里：diff 直接显示，后台任务在状态栏，按 <code>?</code> 看按键。</td>
<td><b>kiso web</b> 在这台机器的浏览器里：按文件夹列出每个 Work，每次运行改了什么、产出了什么都在旁边。</td>
</tr>
</table>

## 快速开始

**1 · 安装。**

```bash
npm install -g @vincemakes/kiso-code
```

<sub>不想安装可以直接 `npx @vincemakes/kiso-code`。第一次运行不需要密钥：kiso 会先用内置脚本演示一轮完整流程，不花一分钱。</sub>

**2 · 接入模型。**

```bash
kiso login deepseek      # 也可以是 anthropic / openai / zai
kiso login chatgpt       # ChatGPT 订阅：浏览器登录，不需要密钥
kiso login --endpoint https://gateway.example/v1   # 网关：密钥只发给这个网关
```

<sub>密钥从不写进配置文件。模型档、思考档位、上下文窗口等全部选项见 [docs/configuration.md](docs/configuration.md)。</sub>

**3 · 开始。** 在项目文件夹里运行 `kiso`，或者运行 `kiso web` 用浏览器（见下）。

## kiso web

同一个助手，在这台机器的浏览器里：一个本地网页应用，显示每次运行的过程、旁边是它改的文件和产出，以及所有文件夹的工作历史。它是单独的包，和终端版并列安装：

```bash
npm install -g @vincemakes/kiso-web
kiso web
```

`kiso web` 启动宿主并打开 `http://127.0.0.1:4317` 上的页面（`--port <n>` 换端口，`--no-open` 只打印地址）。**页面要能用，宿主必须在运行：** 命令运行多久宿主就运行多久，命令停了页面就打不开。模型、推理强度和登录都沿用终端版的（`~/.kiso/config.json`、`kiso login`）。没装这个包时，`kiso web` 会打印安装命令。

想放在桌面上：先打开一次页面，再把它添加为应用。Safari（macOS Sonoma 及以上）：文件 > 添加到程序坞；Chrome 或 Edge（macOS 或 Linux）：将此页面作为应用安装。端口是固定的，所以应用地址不会变；打开它之前先运行 `kiso web`。kiso web 支持 macOS 和 Linux；暂不支持 Windows。

登录只在本机进行：命令用一次性代码打开页面，页面用它换取会话 cookie。**已登录的会话就是这台机器 shell 的钥匙**：拿到它的人可以用你的身份执行命令。宿主只监听 127.0.0.1。`kiso web --revoke-sessions` 让所有页面退出登录，之后每个页面都要再从命令登录一次。

想从手机或另一台电脑使用：`kiso web --remote https://<name> --remote-user <login>`，前面由这台机器上的 `tailscale serve` 转发。默认关闭；每台设备用一条只能用一次的链接登录，登录后会出现在设置里，可以在电脑上让它退出，它已打开的连接随之断开。手机上页面按触屏排版：可以看运行过程、回答审批、发送或停止、切换模型和权限档位。见 [web-remote.md](docs/web-remote.md)。

### 在哪里都能接着聊

会话不绑定在开始它的那个窗口上。在终端开始，到手机或浏览器里继续，再回到终端：几边都可以一直开着，不需要任何交接命令。

- **在两轮之间换手。** 占着会话的一边空闲时才会换手；正在运行、有提问或审批在等你、后台命令还在跑时都不会。在那之前，另一边会说明是哪个进程占着它，并且不能发送。
- **先看到发生了什么。** 另一边新增的对话会先显示出来，之后才能发送新内容；你在看到它们之前输入的内容会退回输入框。
- **两边都要用这个版本。** 旧版 kiso 会一直占着会话，直到退出。

### 会话与消息（预览）

默认关闭。用 `KISO_WEB_SESSIONS=on kiso web` 启动后，此后新建的 Work 可以互相联络：

- **`list_sessions` 和 `message`：** 一个 Work 能找到其他 Work 并给其中一个发消息；消息会唤醒对方，对方的回复会回到发送方的地址。
- **`start_session`：** 一个 Work 可以开出另一个，可以是全新的，也可以从自己分叉。你亲口要的会立刻开始；其余情况先出一张卡片，由你选择开始、在这里做，或者关掉。新 Work 挂在它的父 Work 下面，跑完时父 Work 会收到通知。

kiso web 里还有，默认开启：`ask_user`，模型在消息流里向你提一个带选项的问题（`KISO_WEB_ASK=off` 关闭）。删除一个下面还挂着 Work 的 Work 时，会问你只删它（下面的 Work 上移一层），还是删掉整棵树。

一个 Work 跟随打开它的宿主：在终端开始的会话拿到网页里打开时就有会话工具，再回终端打开时又会去掉（每切换一次，缓存重建一次）。详见 [docs/web-sessions.md](docs/web-sessions.md)。

<table>
<tr>
<td width="50%"><img src="assets/readme/web-messages.png" alt="kiso web：api-server 的 Work 收到 docs-site 的 Work 发来的消息，用 message 工具回复，说明它的服务器监听哪个端口"></td>
<td width="50%"><img src="assets/readme/web-card.png" alt="kiso web：一张标题为 Add a --help flag 的 New Work 卡片，带「Do it here」和「Start」；侧栏里，早先开出的一个 Work 挂在它的父 Work 下面"></td>
</tr>
</table>

## 它能做什么

### 断了能接着做

进程崩溃、`kill -9`、关掉终端之后，`kiso resume` 从已提交的持久前缀继续：中断时还没生成完的内容会重新生成，结果不确定的操作交给人决定，绝不自动重做。在 kiso web 里，宿主一恢复，页面就会给出同样的选择。

### 长任务不爆上下文

用到窗口一半时，kiso 在一个阶段结束后自动压缩，新摘要替换旧摘要，不会越压越多。`/context` 看上下文被什么占着。

### 记得你交代过的项目约定

说一句在这个任务之后仍然成立的话（「findings 都在 /srv/doc」「以后推送前先跑测试」「记住这个」），kiso 会为这个仓库存一条简短的笔记。之后在这个仓库（包括它的任何 worktree）开新会话时，开头就带着这份清单，用得上时再去读全文。保存不需要你批准；kiso 会用一行字告诉你它存了什么。

笔记是放在仓库之外的普通 Markdown 文件，最多 40 条，每条 600 字符。`kiso memory` 列出它们，`kiso memory forget <名字>` 删除一条；kiso web 里在 Memory 下查看、编辑或删除。kiso 只存你说过的话，不存它自己推断的东西。

### 后台任务

等待时间到了还没跑完的命令不会被杀掉：它变成后台任务，结束时模型会收到通知，你可以在状态栏或右侧栏查看或停止它。

### 审批模式

`/mode` 或 `shift+tab` 切换，状态栏始终显示当前模式。

| 模式 | 行为 |
|---|---|
| `default` | 读文件和只读命令直接放行；写文件、改文件、其他命令先问你 |
| `accept-edits` | 在 `default` 基础上，改文件也直接放行（`.git/`、`.kiso/` 除外） |
| `plan` | 只能读，其他一律拒绝 |
| `full-access` | 全部放行，不再询问；你的拒绝规则和底线照样生效 |

模式只是 `deny > allow > ask` 这条链里的一票：保存过的“不再询问”规则在任何模式下都照样放行，切换模式不会撤销它。这些规则存在 `~/.kiso/extensions/dont-ask-again.mjs`，删掉一条就会重新询问。无论哪种模式，包括 `full-access`，指向删了就无法恢复的位置的破坏性命令都会被拒绝：`/`、你的家目录、工作区根目录、它的 `.git`、`~/.ssh` 这类。完整规则见 [docs/cli.md](docs/cli.md)。

### 扩展

扩展就是一个普通的 `.mjs` 文件，不需要构建。内置了五个：MCP、技能、子代理、提问和任务清单。写自己的扩展见 [docs/extensions.md](docs/extensions.md)。

**哪些子进程会被剥离凭据。** 模型能触发运行的两类：shell 工具，以及用 stdio 启动的 MCP 服务器。它们拿不到模型商的凭据：已知的密钥变量、以 `_API_KEY` 或 `_AUTH_TOKEN` 结尾的变量、以及模型档 `apiKeyEnv` 指定的变量都会被去掉。不剥离的：subagent 的子进程（它就是 kiso 本身，要连模型），以及你自己启动的程序（`$EDITOR`、登录用的浏览器、`kiso update`），它们照常继承你的环境。

## 底层

- **小而透明。** 内核上限 2,200 行（现在 2,126 行）；会话就是一份可以直接读的 JSONL 日志；每个设计决定都记在 52 份 ADR 里，写明为什么这样做、什么情况下该推翻它。
- **每版都实测。** 每次发版都和上一版在同一条路由上做配对测试，数字见 [bench/README.md](bench/README.md)。

按键、命令和状态栏的完整说明见 [docs/cli.md](docs/cli.md)。会话里按 `?` 看按键，`/help` 看命令。`ctrl+v` 贴剪贴板里的图片（仅 macOS；其他系统请在消息里写上图片的路径）。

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
| 参考 | [cli.md](docs/cli.md) · [configuration.md](docs/configuration.md) · [extensions.md](docs/extensions.md) · [sdk.md](docs/sdk.md) |
| 设计 | [durability.md](docs/durability.md) · [context.md](docs/context.md) · [architecture.md](docs/architecture.md) · [kernel-rule.md](docs/kernel-rule.md) · [ADR](docs/adrs/README.md) |
| 现状 | [status.md](docs/status.md) · [bench/README.md](bench/README.md) |

## 许可

MIT
