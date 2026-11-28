<div align="center">

<img src="docs/images/antigravity-logo.png" width="92" alt="Antigravity Agent Bridge 图标">

# Antigravity Agent Bridge

**让 Antigravity 的模型直接进入 Cursor 原生 Agent 体验**

原生模型选择 · 原生思考深度 · 对话连续 · 一键切换模型来源

[![Release](https://img.shields.io/github/v/release/rizetngan/antigravity-harness-bridge?label=release)](https://github.com/rizetngan/antigravity-harness-bridge/releases/latest) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4) ![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-555) ![ACP](https://img.shields.io/badge/Agent%20protocol-ACP-4285F4)

简体中文 · [English](README.md)

[下载](#下载安装) · [核心体验](#核心体验) · [平台支持](#平台支持) · [使用方法](#使用方法) · [使用-agent-安装](#使用-agent-安装) · [开发](#开发与验证)

</div>

<p align="center">
<img src="docs/images/macos-native-picker.png" width="67%" alt="Cursor 原生选择器中的 Antigravity 模型与 Low 思考深度">
<img src="docs/images/macos-management.png" width="25%" alt="Antigravity 运行状态、账号连接与可用模型目录">
<br><sub>V1.2.0 macOS 实机界面：原生模型选择器 · Antigravity 管理面板</sub>
</p>

Antigravity Agent Bridge 是围绕 Google 官方 Antigravity CLI 和 Agent Client Protocol（ACP）构建的接入项目。**保留你熟悉的 Cursor 编辑器、聊天窗口和工作方式，将已登录 Antigravity 账号提供的模型接入其中。** 不需要在两个 IDE 之间来回复制代码和对话，也不需要另建聊天界面。

当前正式版提供 **Antigravity for Cursor** 原生适配器，Windows 与 macOS 均已实机验收。其他 Agent Harness 将根据其 ACP 支持情况选择直接接入或开发专用适配器。

> **V1.2.1 验收结果：** Windows x64 的 Cursor 3.28.7、3.32.4 原生模型选择、Hydrogen Low 真实对话与启停已通过。双平台 CLI 从零安装、54 项自动化测试及真实资源补丁与恢复均通过。macOS 3.28.7 延续已实机验证的原生适配器，V1.2.1 网关也通过真实 Hydrogen Low 调用；macOS 3.32.4 使用正式发行 VSIX，已通过 Hydrogen Low 原生真实对话、启停与同会话上下文连续性验收。模型执行使用 Antigravity 账号，保留宿主原生选择器的权限策略。

> **V1.2.3:** 减少非必要校验，优化恢复、失效安装锁、内置 Node 复用与新接入端口选择。Windows 71 项自动化测试通过，Cursor 3.32.4 真实资源副本安装、恢复及服务启停验证通过。本版未复测 macOS 实机或原生对话全流程。

## 下载安装

**V1.2.3 正式版** · Windows x64 / macOS Apple Silicon · 已验证宿主版本见兼容矩阵 · CLI 1.5.18 已测试

**[下载 VSIX（双平台通用）](https://github.com/rizetngan/antigravity-harness-bridge/releases/download/v1.2.3/antigravity-cursor-1.2.3.vsix)** · [发布说明](https://github.com/rizetngan/antigravity-harness-bridge/releases/tag/v1.2.3) · [全部版本](https://github.com/rizetngan/antigravity-harness-bridge/releases)

SHA-256：如需校验，请参考正式发布页的安装包摘要。

**仅安装 Antigravity 桌面端还不够。** 本插件需要 Cursor 和独立的 [Google 官方 Antigravity CLI（`agy`）](https://antigravity.google/docs/getting-started?tab=cli)。已有桌面端用户无需重装桌面端；只需补齐 CLI，并通过官方流程登录。缺少 CLI 时，请使用下方自动检测安装命令或 Agent 安装方式。首次启用原生接入时可能需要系统授权；日常启停不需要管理员权限或重启。

## 核心体验

### 1. 原生模型与思考深度

模型直接进入 Cursor 自己的模型选择器，并以 `模型名·Antigravity` 标记来源。通过 Cursor 原生参数菜单选择 Low、Medium、High 等账号实际支持的思考深度。

模型目录由官方 ACP 实时发现，不写死模型清单。V1.2.0 验收账号返回 11 个模型系列、27 种模型与思考深度组合；实际可用模型与额度以账号和服务为准。

### 2. V1.3.0 候选版的模型选择

| 操作 | 实际效果 |
| --- | --- |
| 启动服务（Start Service） | Antigravity 模型排在前面，同时保留 Cursor 模型和 Auto |
| 停止服务（Stop Service） | 停止 ACP 并隐藏 Antigravity 模型，Cursor 模型和 Auto 仍可使用 |
| 连接不可用 | 已选 Antigravity 的请求显示错误，Cursor 原生请求照常执行 |
| 恢复 Cursor（Restore Cursor） | 恢复原始 Workbench 文件，彻底退出原生接入 |

在对话的模型选择器中切换来源，启停服务会保留已选模型。V1.3.0 候选版已在 Windows Cursor `3.32.4` 隔离版（IDE 与独立 Agents/Glass 窗口）通过**基于官方 `agy acp` 的 Cursor 真原生工具执行与审批**实机验收（未保存编辑器缓冲区读取、`.cursorignore` 拦截、原生行内 Diff + `Undo / Keep / Review`、原生终端审批弹窗放行与 `Skip` 拒绝、`ls`、`grep` 及原版 SHA-256 精确恢复），macOS 待回归。当前稳定版 V1.2.3 仍通过启停服务切换模型列表。[V1.3.0 验收记录](docs/validation/host-native-bridge-v1.3.0.md)

### 3. 真实 Agent 对话，而非独立聊天框

<p align="center"><img src="docs/images/windows-3324-native-continuity.png" width="96%" alt="Windows 3.32.4 原生会话启停后仍可连续对话"><br><sub>V1.2.1 / Cursor 3.32.4 实机：两轮回复与会话连续性。</sub></p>

<p align="center">
<img src="docs/images/windows-native-chat.png" width="90%" alt="Windows Cursor 原生聊天：Gemini 4 Hydrogen Low 返回 HYDROGEN_LOW_UI_OK">
<br><sub>Windows 实机：Gemini 4 Hydrogen Low 真实请求与原生聊天结果</sub>
</p>

<p align="center">
<img src="docs/images/macos-native-chat.png" width="36%" alt="macOS Cursor 原生聊天：返回 HYDROGEN_LOW_MAC_UI_OK">
<br><sub>macOS 实机：同一模型、Low 思考深度的独立验收</sub>
</p>

Cursor 保留可见聊天记录，适配器关联 ACP 会话、同步可见上下文，并将模型流式响应、可映射的工具事件与会话检查点返回原生界面。新旧对话不要求手动复制历史。实际工具权限由 ACP 与宿主能力共同决定。

### 4. 管理面板与可恢复接入

- 在 Cursor 状态栏打开 Antigravity 面板，统一查看运行状态、连接账号、刷新模型、启停服务与恢复接入。
- 多窗口复用本机认证网关；模型执行由官方 `agy acp` 负责。
- 首次接入会检查版本与结构锚点，并备份受影响的 Workbench 资源和校验信息；可通过恢复功能还原。
- 不是 Cursor 分叉，也不是通用 OpenAI API 反代；无需提取 OAuth 凭据。

## 为什么选择这个方案？

| 方案 | Antigravity for Cursor | 分开使用两个 IDE | 普通 OpenAI 兼容接口 | ACP 原生客户端 |
| --- | --- | --- | --- | --- |
| 工作界面 | Cursor 原生聊天 | 各自独立 | 依调用端 | 该客户端原生 Agent |
| 模型与参数 | Cursor 原生选择器 | 各自选择 | 依接口支持 | 依客户端支持 |
| Agent 执行 | 官方 Antigravity ACP | 各自 Agent | 通常是模型请求接口 | 官方 ACP |
| 对话连续性 | Cursor 与 ACP 会话映射 | 需自行切换上下文 | 依实现 | 依客户端实现 |
| 日常切换 | 启停服务 | 切换 IDE | 修改接口配置 | 依客户端 |

如果客户端本身已经支持 ACP，优先直接使用官方 `agy acp`，不必安装 Cursor 适配器。这个项目的增量价值在于将 Agent 能力接入宿主原生体验，而不是再造模型接口。

## 平台支持

| 平台 / 客户端 | 状态 | 安装方式 |
| --- | --- | --- |
| Windows x64 + Cursor 3.28.7 | 正式支持，实机验收通过 | 通用 VSIX；受保护目录需要 UAC |
| macOS Apple Silicon + Cursor 3.28.7 | V1.2.0 原生实测；V1.2.1 网关与资源回归通过 | 通用 VSIX；按需授予 App 管理权限 |
| Windows x64 + Cursor 3.32.4 | 原生模型选择、真实对话、启停及上下文连续性通过 | 通用 VSIX |
| macOS Apple Silicon + Cursor 3.32.4 | 原生真实对话、启停、上下文连续性及资源恢复通过 | 通用 VSIX |
| Windows ARM64 / Intel Mac / Linux | 暂未实机验证 | 不承诺兼容 |
| Zed、JetBrains 等 ACP 客户端 | 官方 ACP 直连路径 | 按客户端及 Google 官方文档配置 |
| 其他非 ACP Agent Harness | 后续适配 | 按宿主 API 与能力评估 |

Cursor 原生适配器涉及版本特定的 Workbench 接入。升级 Cursor 后应重新检查兼容性，不应强行应用不匹配的补丁。[完整客户端兼容说明](docs/client-compatibility.md)

## 使用方法

**图形化快速安装（V1.2.3）：** 安装 VSIX → 打开 Antigravity 管理面板 → 缺少 CLI 时点击「安装并连接」，已有 CLI 自动识别 → 按需登录官方账号 → 启用原生模型 → 完全退出并重新打开 Cursor → 启动服务。下方命令行方式可用于提前安装依赖。

### 第一步：检测并补齐官方 CLI

Antigravity 桌面应用与 `agy` 是不同的安装组件。插件通过 `agy acp` 调用官方 Agent，而不是启动桌面应用。已安装 CLI 的用户直接复用，不需要重新安装或升级。以下命令仅在检测不到 CLI 时运行 Google 官方安装器，并验证版本及 ACP 命令。

**macOS · Terminal**

```bash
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
```

**Windows · PowerShell**

```powershell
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
```

官方默认位置：macOS `~/.local/bin/agy`；Windows `%LOCALAPPDATA%\agy\bin\agy.exe`。即使 PATH 尚未刷新，也可通过默认绝对路径运行。若 CLI 安装在自定义位置，请选择实际的 `agy` 可执行文件或将其所在目录加入 PATH。若需要初次登录，运行检测到的 `agy`，按官方交互流程完成登录；已有可用认证直接复用。

[Google 官方 CLI 安装指南](https://antigravity.google/docs/getting-started?tab=cli)

### 第二步：启用 Cursor 接入

1. 下载 VSIX，在 Cursor 扩展页安装；若已有旧版接入，先按下方升级说明恢复旧版。
2. 打开 Antigravity 面板；缺少 CLI 时点击「安装并连接」，已有 CLI 直接复用。按需完成官方 Antigravity 登录。
3. 点击状态栏 **Antigravity**，在管理面板选择 **Enable Native Models**（启用原生模型）。
4. 确认系统授权后，在 V1.3.0 中点击「重启 Cursor」。更早版本请退出并重新打开 Cursor。
5. 启动服务，在 Cursor 原生模型选择器选择 Antigravity 模型及思考深度。V1.3.0 候选版可在同一选择器直接选 Cursor 模型或 Auto，稳定版 V1.2.3 需先停止服务。

从旧版本升级时：**先恢复旧版 Workbench，再安装新 VSIX，重新启用并完整重启 Cursor**。已存在的聊天记录和用户设置无需删除。

### 命令行安装

以下命令安装 V1.2.3 正式版。下载摘要可在发布页按需核对。先完成上方 CLI 自动检测与补齐步骤；仅安装桌面端的用户也可直接使用该步骤。命令只安装扩展；首次启用接入仍通过管理面板确认。

**macOS · Terminal**

```bash
set -e
file="/tmp/antigravity-cursor-1.2.3.vsix"
curl -fL --connect-timeout 15 \
  https://github.com/rizetngan/antigravity-harness-bridge/releases/download/v1.2.3/antigravity-cursor-1.2.3.vsix \
  -o "$file"
"/Applications/Cursor.app/Contents/Resources/app/bin/cursor" \
  --install-extension "$file" --force
```

若 Cursor 安装在其他位置，请调整 CLI 路径。首次启用若出现 macOS App 管理权限提示，按系统设置正常授权。

**Windows · PowerShell**

```powershell
$ErrorActionPreference = 'Stop'
$file = Join-Path $env:TEMP 'antigravity-cursor-1.2.3.vsix'
Invoke-WebRequest -UseBasicParsing 'https://github.com/rizetngan/antigravity-harness-bridge/releases/download/v1.2.3/antigravity-cursor-1.2.3.vsix' -OutFile $file
cursor --install-extension $file --force
```

如果 `cursor` 不在 PATH，请在 Cursor 中使用安装 VSIX 菜单，或运行实际安装目录中的 `resources\app\bin\cursor.cmd`。Windows 支持自定义盘符，不需要长期以管理员身份运行 Cursor。

## 使用 Agent 安装

将以下指令复制给可以操作本机的 Agent，例如 ChatGPT Work、Codex 或 Claude Code：

```text
请帮我在这台电脑安装 Antigravity Agent Bridge 最新稳定正式版：
https://github.com/rizetngan/antigravity-harness-bridge

0. 选择正式发布且在兼容矩阵内已验证的版本。已有 CLI 直接复用；支持面板内「安装并连接」的版本优先使用该流程。Antigravity 执行使用 Antigravity 账号；宿主模型选择器的限制单独报告，不修改权限判断。
1. 检查操作系统、CPU 架构、Cursor 与官方 CLI。Antigravity 桌面端不等于 CLI。先检查 PATH，再检查 macOS ~/.local/bin/agy 或 Windows %LOCALAPPDATA%\agy\bin\agy.exe；如果已安装则直接复用，不重复安装。如果缺少 CLI，请直接执行对应系统的 Google 官方安装命令，不要只告诉我缺少依赖：
   macOS: curl -fsSL https://antigravity.google/cli/install.sh | bash
   Windows PowerShell: & ([scriptblock]::Create((Invoke-RestMethod -Uri 'https://antigravity.google/cli/install.ps1'))) --skip-path --skip-aliases
   安装后通过实际绝对路径验证 agy --version 和 agy acp --help；如果 PATH 未刷新，不要误判为安装失败。若仍缺少、ACP 不可用或版本超出已验证范围，说明具体原因；需要登录时由我完成官方认证。
2. 从本仓库 GitHub Releases 下载最新正式版 VSIX，可按需核对 SHA-256 摘要。
3. 检查是否存在旧版 Workbench 接入。如需升级，先通过旧版 Restore Cursor 恢复；保留聊天记录和已有设置，不强制终止正在执行的任务。
4. 通过 Cursor 安装 VSIX，打开 Antigravity 管理面板。启用原生模型前说明需要修改并备份 Workbench 资源，由我确认必要的系统授权。不要绕过安全校验。
5. 完全退出并重新打开 Cursor；若需登录 Antigravity，由我使用官方登录流程完成。
6. 按已安装版本核对模型列表。选择账号实际可用的 Antigravity 模型及思考深度，发送一条无工具的测试消息，确认请求进入 ACP 后端。
7. 告诉我安装版本、校验结果、实际模型调用结果和需要我手动完成的授权步骤。
```

## 恢复与故障排查

| 情况 | 建议 |
| --- | --- |
| 已安装 Antigravity 桌面端，但提示缺少 agy | 按第一步检测官方默认目录；如缺少 CLI，执行官方安装器并验证 `agy acp --help` |
| 模型没有出现 | 检查账号连接和管理面板状态，刷新模型；首次接入后完整退出再打开 Cursor |
| Cursor Free 提示「Upgrade to unlock more models」 | 插件不绕过 Cursor 宿主权限检查；按 Cursor 官方 BYOK 机制，在 `Settings → Models → API Keys` 开启 **OpenAI API Key** 开关后即可在原生下拉框选择 Antigravity 模型 |
| 使用 Cursor 原生模型 | V1.3.0 直接选择，V1.2.3 需先停止服务 |
| 模型已出现但无法调用 | 在面板重连账号，检查该模型是否仍由 ACP 提供 |
| Cursor 更新或准备卸载插件 | 先执行 Restore Cursor，恢复完成后完整退出再打开 |
| 无法启动 Cursor | 完全退出后运行独立恢复工具；Node.js 22+ 需在 PATH 中 |

独立恢复工具位于：

- Windows：`%LOCALAPPDATA%\Antigravity for Cursor\recovery\<安装标识>\Restore Cursor.cmd`
- macOS：`~/Library/Application Support/Antigravity for Cursor/recovery/<安装标识>/Restore Cursor.command`

恢复工具使用接入时创建的原始备份和校验信息。不要手动删除备份或通过其他版本的 Workbench 文件覆盖当前程序。

## 架构与跨客户端方向

<p align="center"><img src="docs/images/current-cursor-flow.jpg" width="96%" alt="当前 Cursor 原生适配器与官方 Antigravity ACP 架构"><br><sub>当前 Cursor 适配器架构</sub></p>

Antigravity 负责执行、权限、工具与账号模型能力；Cursor 负责宿主交互和可见聊天；本地 Bridge 负责模型目录、会话映射、事件转换与服务生命周期。

<p align="center"><img src="docs/images/client-connection-modes.jpg" width="96%" alt="ACP 直接接入与宿主专用适配器两条路线"></p>

ACP 原生客户端可以按照 [Google ACP 编辑器接入指南](https://antigravity.google/docs/ide/extensions/acp) 直接运行 `agy acp`；非 ACP 或要求更深原生集成的客户端需要独立适配器。Host-neutral Bridge Core 与 Adapter SDK 仍为后续演进目标，不是 V1.2.0 已交付的通用接入能力。

[架构](docs/architecture.md) · [路线图](docs/roadmap.md) · [适配器规范](docs/adapter-contract.md) · [已知限制](docs/known-limitations.md)

## 开发与验证

```bash
git clone https://github.com/rizetngan/antigravity-harness-bridge.git
cd antigravity-harness-bridge
npm install
npm run check
npm run package:vsix
```

V1.2.0：双平台各 45 项自动化测试通过，真实 Workbench 资源补丁及逐文件恢复校验通过。两端均完成原生模型选择、服务启停循环和 Gemini 4 Hydrogen Low 实际对话验收。截图为真实测试窗口的原始画面或局部裁剪；详见[截图说明](docs/images/README.md)。

项目由 [rizetngan](https://github.com/rizetngan) 独立维护。Antigravity 与 Cursor 属于各自的产品及服务，本项目不代表两者官方。

[问题反馈](https://github.com/rizetngan/antigravity-harness-bridge/issues)
