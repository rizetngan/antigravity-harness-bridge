<div align="center">

<img src="docs/images/antigravity-logo.png" width="92" alt="Antigravity Agent Bridge">

# Antigravity Agent Bridge

**让 Google Antigravity 成为 Cursor 的模型引擎，同时保留 Cursor 原生 Agent 工作体验。**

原生模型选择 · 图文多模态 · 原生工具执行 · 原生审批与恢复

[![Release](https://img.shields.io/github/v/release/rizetngan/antigravity-harness-bridge?label=release)](https://github.com/rizetngan/antigravity-harness-bridge/releases/latest) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4) ![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-555) ![ACP](https://img.shields.io/badge/Agent%20protocol-ACP-4285F4) [![License: MPL-2.0](https://img.shields.io/badge/License-MPL--2.0-blue.svg)](LICENSE)

简体中文 · [English](README.md)

[下载安装](#下载安装) · [核心体验](#核心体验) · [兼容范围](#兼容范围) · [快速开始](#快速开始) · [Agent 安装](#使用-agent-安装)

</div>

<p align="center">
<img src="docs/images/v140-readme-hero.png" width="100%" alt="Antigravity Agent Bridge v1.4.0 架构：Cursor 原生 Agent 通过 ACP 连接 Google 官方 Antigravity CLI">
</p>

<p align="center">
<img src="docs/images/v140-native-picker-badges.webp" width="48%" alt="V1.4.0 Cursor 原生模型选择器，展示 Antigravity 来源标识">
<br><sub>V1.4.0 实际模型选择器 · Antigravity 来源标识与可用模型系列</sub>
</p>

Antigravity Agent Bridge 是一个基于 Google 官方 Antigravity CLI 与 Agent Client Protocol（ACP）的 Cursor 原生适配器。它把已登录 Antigravity 账号可用的模型接入 Cursor 原生模型选择器，让 Antigravity 负责模型推理与上游 Agent，Cursor 继续负责用户熟悉的编辑器、Agent 界面、工具审批和代码审阅。

**不需要切换 IDE，不需要另开聊天窗口，也不需要把代码和上下文在两个工具之间来回复制。**

## 下载安装

**V1.4.0 正式版** · Windows x64 / macOS Apple Silicon

- [下载 V1.4.3 VSIX](https://github.com/rizetngan/antigravity-harness-bridge/releases/download/v1.4.3/antigravity-cursor-1.4.3.vsix)
- [V1.4.3 发布说明](https://github.com/rizetngan/antigravity-harness-bridge/releases/tag/v1.4.3)
- [全部版本](https://github.com/rizetngan/antigravity-harness-bridge/releases)

SHA-256：以 GitHub Release 页面显示的资产摘要为准。

本插件需要 Cursor，以及单独安装的 [Google 官方 Antigravity CLI（agy）](https://antigravity.google/docs/getting-started?tab=cli)。Antigravity 桌面端不等于 CLI。已有可用 CLI 和官方登录状态会直接复用，不会为了安装插件重复安装或升级 CLI。

## 核心体验

### 1. Antigravity 进入 Cursor 原生模型选择器

- Antigravity 模型与 Cursor 原生模型、Auto 共存。
- 使用清晰的模型名称和原生 Antigravity 来源徽章。
- 根据 ACP 实时返回的模型目录展示可用模型与 Thinking 选项。
- 对返回的 Gemini 4 系列优先排序：Neon → Carbon → Argon → Hydrogen。
- 按模型 ID 精确分流：Antigravity 请求进入官方 ACP；Cursor 模型与 Auto 保留 Cursor 原生执行链。
- 不静默回退到 Cursor 计费模型。上游模型不可用时明确报错。

### 2. 保留 Cursor 原生 Agent 工具体验

Antigravity 不只是把回答文本送回 Cursor。支持的工具操作会交由发起当前对话的 Cursor 原生执行上下文处理：

| 用户操作 | Cursor 中的体验 |
| --- | --- |
| 读取文件 | 使用当前编辑器上下文，可读取未保存缓冲区，并遵循 Cursor Ignore / 管理策略 |
| 修改文件 | 原生行内 Diff，可 Undo、Keep、Review |
| 运行终端命令 | Cursor 原生 Pending approval，由用户选择 Run 或 Skip |
| 搜索与浏览 | 原生工作区 grep_search、list_directory |
| 独立 Agents | IDE 与 Agents / Glass 窗口使用同一适配能力 |

宿主拒绝或取消操作时，不会绕过审批，也不会悄悄换成另一条执行路径。

### 3. 直接粘贴图片，让模型理解画面

V1.4.0 增加 Cursor 图片附件到 ACP 原生 image content block 的透传：

- 支持图文混合消息和纯图片消息。
- 读取 Cursor 内联图片数据及 blobStore 附件。
- 保留 Cursor 原生聊天中的图片附件展示。
- 仅向 ACP 明确支持图片输入的模型发送图片。
- 支持 PNG、JPEG、WebP、GIF；每条消息最多 10 张，每张不超过 10 MB，图片 Base64 总量不超过 16 MB。

图片能力由当前账号和所选模型决定。模型不支持图片、附件无法读取或图片超出限制时，会在发送前给出明确错误。

~~~mermaid
flowchart LR
  A[Cursor 粘贴图片] --> B[读取原生附件]
  B --> C[校验格式与大小]
  C --> D[ACP image content]
  D --> E[Antigravity 多模态理解]
  E --> F[Cursor 原生对话展示]
~~~

### 4. 一套工作流，完整保留对话与模型切换

- Cursor 保留可见聊天记录和原生 Agent 界面。
- Bridge 关联 Cursor 对话与 ACP Session，并同步可见上下文。
- 模型流式响应和支持的工具事件回写 Cursor 原生会话。
- 切换模型来源不要求用户手动复制对话。
- 启用或恢复接入后，可直接使用面板中的「重启 Cursor」完成生效。

### 5. 可校验、可恢复的原生接入

- 启用前检查 Cursor Workbench 结构与兼容性。
- 备份受影响的资源，并记录 SHA-256。
- 检测其他插件的修改，支持可验证的共存接入。
- 恢复时只撤销本项目可识别的改动，保留无关配置与可验证的第三方修改。
- 提供独立恢复入口，避免因扩展面板不可用而无法恢复。

这不是 Cursor 分叉，也不是 OpenAI API 反向代理。项目通过版本限定的 Workbench 适配层接入 Cursor 原生 Agent；接入是用户主动启用的，并保留 Cursor 与 ACP 各自的权限边界。

## 产品实机截图

上方「核心体验 1」已展示 V1.4.0 模型选择器截图。下方图库保留项目此前验收基线的真实界面截图，用于展示既有 Cursor 原生工作流，不冒充 V1.4.0 新增图片输入或重启界面的截图。

<table>
<tr>
<td width="50%">
<img src="docs/images/windows-native-chat.png" width="100%" alt="Windows Cursor 原生聊天与工作区">
<p><sub><strong>Windows · 原生 Agent 工作流</strong><br>Cursor 工作区与 Antigravity 回复，直接呈现在原生聊天界面。</sub></p>
</td>
<td width="50%">
<img src="docs/images/macos-native-picker.png" width="100%" alt="macOS Cursor 原生模型选择器中的 Antigravity 模型">
<p><sub><strong>macOS · Antigravity 模型选择器</strong><br>在 Cursor 原生选择器中展示可用模型与 Thinking 深度，来自此前 V1.2.0 验收基线。</sub></p>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/images/macos-cursor-picker.png" width="100%" alt="macOS Cursor 原生模型与 Antigravity 模型共存">
<p><sub><strong>macOS · 原生模型共存</strong><br>Cursor 模型、Auto 与 Antigravity 模型共存于同一选择器；截图拍摄于停止 Antigravity 服务之后。</sub></p>
</td>
<td width="50%">
<img src="docs/images/macos-native-chat.png" width="100%" alt="macOS Cursor 原生聊天使用 Antigravity">
<p><sub><strong>macOS · 原生对话</strong><br>Gemini 4 Hydrogen Low 在 Cursor 原生聊天中的真实回复。</sub></p>
</td>
</tr>
<tr>
<td colspan="2" align="center">
<img src="docs/images/macos-management.png" width="180" alt="Antigravity for Cursor 管理面板">
<p><sub><strong>macOS · 管理面板</strong><br>服务状态、账号连接和动态发现的模型目录。</sub></p>
</td>
</tr>
</table>

上方已补入 V1.4.0 原生模型选择器实机图。图片输入与重启界面的截图将在对应真实操作流程采集后补入，不使用历史画面冒充。功能范围与验收证据见[V1.4.0 发布说明](https://github.com/rizetngan/antigravity-harness-bridge/releases/tag/v1.4.0)和[V1.4.0 验收记录](docs/validation/v1.4.0.md)。

## 与其他接入方式的区别

| 方案 | 解决的问题 | 工作体验 |
| --- | --- | --- |
| Antigravity for Cursor | 将 Antigravity ACP 接入 Cursor 原生 Agent | 原生模型选择、原生工具执行、原生 Diff 与审批 |
| 两个 IDE 分开使用 | 分别使用两套产品 | 需要切换窗口，手动衔接上下文 |
| 普通 OpenAI-compatible API | 提供模型请求接口 | 不自动具备 ACP Agent、会话、工具与权限语义 |
| ACP 原生客户端直连 | 客户端直接运行官方 agy acp | 已支持 ACP 的客户端优先采用该方式 |

项目的价值不是再造一个模型 API，而是把 Antigravity Agent 能力带入 Cursor 已有的工作流。

## 兼容范围

| 平台 / Cursor | 状态 |
| --- | --- |
| Windows x64 · Cursor 3.32.4 | 已有 IDE 与 Agents / Glass 原生工具执行实机验收记录；V1.4.0 已完成项目负责人验收 |
| Windows x64 · Cursor 3.28.7 | V1.4.0 兼容目标；适配器包含跨版本结构匹配 |
| macOS Apple Silicon · Cursor 3.28.7 / 3.32.4 | 既有版本已完成原生模型、对话与恢复基线验收；V1.4.0 跨平台重启逻辑有自动化覆盖 |
| Windows ARM64、Intel Mac、Linux | 尚未建立实机兼容结论 |

Cursor Workbench 属于版本相关的宿主内部实现。Cursor 更新后，应先检查兼容状态，不要强行覆盖不匹配的资源。详细记录见[客户端兼容矩阵](docs/client-compatibility.md)和[V1.4.0 验收记录](docs/validation/v1.4.0.md)。

## 快速开始

### 第一步：检查官方 CLI

**macOS · Terminal**

~~~bash
set -e
agy_bin="$(command -v agy || true)"
if [ -z "$agy_bin" ] && [ -x "$HOME/.local/bin/agy" ]; then
  agy_bin="$HOME/.local/bin/agy"
fi
if [ -z "$agy_bin" ]; then
  curl -fsSL https://antigravity.google/cli/install.sh | bash
  agy_bin="$HOME/.local/bin/agy"
fi
"$agy_bin" --version
"$agy_bin" acp --help
~~~

**Windows · PowerShell**

~~~powershell
$ErrorActionPreference = 'Stop'
$agy = Get-Command agy.exe -ErrorAction SilentlyContinue
$agyPath = if ($agy) { $agy.Source } else { Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe' }
if (-not (Test-Path $agyPath)) {
    & ([scriptblock]::Create((Invoke-RestMethod -Uri 'https://antigravity.google/cli/install.ps1'))) --skip-path --skip-aliases
    $agyPath = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
}
& $agyPath --version
if ($LASTEXITCODE -ne 0) { throw 'agy verification failed' }
& $agyPath acp --help
if ($LASTEXITCODE -ne 0) { throw 'ACP unavailable' }
~~~

默认位置：macOS 的 ~/.local/bin/agy；Windows 的 %LOCALAPPDATA%\agy\bin\agy.exe。若 CLI 已安装，直接复用。需要登录时，运行 CLI 并按 Google 官方流程完成账号认证。

[Google 官方 CLI 安装指南](https://antigravity.google/docs/getting-started?tab=cli)

### 第二步：安装并启用

1. 下载上方 VSIX，在 Cursor 扩展页选择「从 VSIX 安装」。
2. 打开 Antigravity 管理面板；如果缺少 CLI，点击「安装并连接」。
3. 完成官方账号登录后，点击「启用原生模型」。
4. 按系统提示完成必要授权，再点击「重启 Cursor」。
5. 在 Cursor 原生模型选择器中选择 Antigravity 模型和可用 Thinking 深度。

升级旧版本前，先通过旧版本的 Restore Cursor 恢复 Workbench，再安装新版并重新启用。不要删除聊天记录、项目文件或原有设置。

## 使用 Agent 安装

将下面的指令交给可以操作本机的 Agent（例如 ChatGPT Work、Codex 或 Claude Code）：

~~~text
请帮我安装 Antigravity Agent Bridge V1.4.0 正式版：
https://github.com/rizetngan/antigravity-harness-bridge

1. 检查操作系统、CPU 架构、Cursor 版本和 Google 官方 Antigravity CLI。
2. 先检查 PATH 和官方默认安装位置；已有可用 agy 直接复用，不重复安装。缺少时才运行 Google 官方安装命令。
3. 验证 agy --version 和 agy acp --help。需要登录时让我使用官方登录流程完成认证。
4. 从 GitHub Release 下载 antigravity-cursor-1.4.0.vsix，并核对发布页 SHA-256。
5. 如检测到旧版 Workbench 接入，先使用旧版 Restore Cursor；保留聊天记录、项目文件和用户设置。
6. 通过 Cursor 安装 VSIX，打开 Antigravity 管理面板。启用前说明需要备份并更新 Workbench 资源，按需让我确认系统授权。
7. 启用后重启 Cursor，检查模型选择器、Antigravity 服务和账号模型目录。
8. 使用账号实际可用的 Antigravity 模型发送测试消息；如模型支持图片，再验证图片输入。
9. 报告安装版本、SHA-256、Cursor 版本、CLI 状态和实际验证结果。不要绕过 Cursor 或 ACP 的权限控制。
~~~

## 恢复与排查

| 情况 | 处理方式 |
| --- | --- |
| 模型没有出现 | 检查 CLI 登录与服务状态，刷新模型目录；确认已启用接入并重启 Cursor |
| 图片无法发送 | 检查所选模型是否支持图片、附件是否可读取，以及格式和大小限制 |
| Cursor 原生模型或 Auto 不可用 | 检查模型选择器状态；本插件不应改变 Cursor 原生模型的路由 |
| Antigravity 请求失败 | 检查 ACP 连接与账号模型可用性；不会静默回退到 Cursor 模型 |
| Cursor 更新后接入失效 | 使用管理面板检查兼容状态；先恢复或重新启用，不要手动覆盖 Workbench |
| Cursor 无法启动 | 使用安装时生成的独立 Restore Cursor 恢复入口 |

## 架构与开发

Google Antigravity CLI 是唯一上游，官方 ACP 负责 Agent 会话与模型执行；Cursor 负责原生界面、宿主上下文与工具审批；本地 Bridge 负责模型目录、会话映射、事件转换和生命周期。

- [架构说明](docs/architecture.md)
- [客户端兼容矩阵](docs/client-compatibility.md)
- [已知限制](docs/known-limitations.md)
- [V1.4.0 验收记录](docs/validation/v1.4.0.md)
- [历史 V1.3.0 原生工具链验收](docs/validation/host-native-bridge-v1.3.0.md)

~~~bash
git clone https://github.com/rizetngan/antigravity-harness-bridge.git
cd antigravity-harness-bridge
npm install
npm run check
npm run package:vsix
~~~

项目由 [rizetngan](https://github.com/rizetngan) 独立维护。Antigravity 与 Cursor 属于各自的产品及服务，本项目不代表两者官方。

[问题反馈](https://github.com/rizetngan/antigravity-harness-bridge/issues)

## 开源许可

本项目原创软件源代码采用 [MPL-2.0](LICENSE)。原创文档文字与示意图采用 [CC BY 4.0](CONTENT-LICENSE)。产品实机截图、标识、商标及第三方材料不在该内容授权范围内，仍归各自权利人所有。随扩展打包的运行时依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本次授权自当前源码修订起生效，不追溯改变此前发布版本的授权状态。

> **?????? v1.4.3**???????? 6 ??????????????????????
