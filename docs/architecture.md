# 架构说明：从 Cursor 插件到多 Harness Bridge

## 1. 核心判断

项目的上游已经有标准协议：Google Antigravity CLI 提供官方 agy acp，以 ACP v1 / JSON-RPC over stdio 对外提供 Agent 服务。

因此不应该为每一个 ACP 客户端重新写一套连接逻辑。真正需要建设的是：

1. 对 ACP 客户端：直接复用官方 agy acp。
2. 对非 ACP 客户端或需要原生模型选择器、对话接管、上下文映射的客户端：通过统一核心加宿主适配器接入。
3. 把 Cursor 当前实现中的通用能力抽离，避免未来每增加一个客户端就复制一套 ACP 进程、模型目录和会话逻辑。

## 2. Cursor 适配器与 V1.4.0 正式版

![当前 Cursor 适配器架构](images/current-cursor-flow.jpg)

当前代码主要由以下部分构成：

| 当前模块 | 职责 | 后续归属 |
|---|---|---|
| src/acp/AntigravityAcpProcess.ts | 启动和管理 agy acp，处理 ACP 连接 | upstream/antigravity-acp |
| src/acp/AcpClientHandlers.ts、handlers/ | 文件、终端、权限等 ACP 处理器 | core + upstream |
| src/gateway/AntigravityGateway.ts | 服务生命周期、模型目录、共享 Gateway、会话协调 | 拆分为 core/runtime 与 platform/gateway |
| src/gateway/runAdapter.ts | 把 Cursor 单次 Agent 执行交给 ACP | adapters/cursor |
| src/acp/HostAgentPool.ts、hostToolMcpServer.mjs | 为提供宿主工具的对话启动受限 ACP Agent，以 MCP 转发宿主调用 | upstream/antigravity-acp |
| src/core/HostToolDispatcher.ts | 绑定当次 Cursor 对话、ACP 会话与项目路径，拒绝失效或重复调用 | core |
| src/catalog/modelCatalog.ts | 将 ACP 模型与参数整理成可供宿主使用的目录 | core/catalog |
| src/session/SessionStore.ts | Cursor 对话 ID 与 ACP Session ID 的映射 | core/session |
| src/context/CursorConversationReader.ts | 读取 Cursor 原生历史与 Agent 执行记录 | adapters/cursor/context |
| src/context/ContextSnapshot.ts、NativeHistory.ts | 上下文裁剪、排序和校验 | core/context |
| src/cursor/compat.ts、agentHostExec.ts | Cursor Workbench 模型注入、执行拦截、被动 `@anysphere/agent-host-exec` 注册与 SHA-256 恢复 | adapters/cursor/workbench |
| src/ui/、src/renderer/ | Cursor 原生管理面板与界面事件 | adapters/cursor/ui |

目前的生产实现服务于 Cursor。通用 Harness SDK 仍在后续规划中。

## 3. 目标多客户端架构

![目标多 Harness 架构](images/target-harness-architecture.jpg)

### 上游：Antigravity Runtime

保持官方 CLI 作为唯一上游：

- 账号登录与凭据由 Antigravity CLI 管理。
- 模型列表及可用参数从 ACP 动态发现。
- Agent 执行、工具编排、会话、权限请求由 ACP 负责。
- 不提取 OAuth Token，不绕过账号或订阅体系。

### 核心：Bridge Core

从当前 Cursor 插件中抽出一组宿主无关能力：

| 核心服务 | 输入 | 输出 |
|---|---|---|
| Runtime Manager | ACP 进程、连接状态 | 统一启动、停止、重连和健康状态 |
| Model Registry | ACP availableModels 与配置选项 | 标准模型目录、能力和参数 |
| Session Manager | Host Session、ACP Session | 会话映射、恢复和关闭 |
| Event Normalizer | ACP 通知和工具事件 | 标准文本、工具、Diff、权限、完成事件 |
| Context Broker | 宿主提供的可见历史 | 有边界的上下文快照与增量 |
| Permission Broker | 宿主权限能力与 ACP 请求 | 明确的 Allow / Deny / Cancel 决策 |
| Capability Registry | 宿主和 ACP 能力 | 可用功能声明，避免虚假支持 |
| Lifecycle & Recovery | 宿主安装状态 | 版本校验、备份、恢复和清理 |

Bridge Core 不直接读取某个客户端的数据库，也不包含 Cursor Workbench 私有补丁。

### 下游：两类接入

**A. ACP-native client**

客户端直接启动 agy acp。Bridge 可以提供配置检测、安装向导和连接诊断，但不应再包一层协议代理，除非共享管理、远程接入等功能确实带来价值。

**B. Native host adapter**

当客户端没有 ACP 客户端能力，或者需要更深的原生集成时，适配器把宿主 API 转换为 Bridge Core 的标准接口。Cursor 是第一个适配器。

## 4. 两条链路不能混为一谈

### Agent Runtime 接入

完整 Agent 体验至少需要处理：

- 文本流式输出；
- 工具调用与工具结果；
- 文件 Diff / 编辑结果；
- 权限请求及决策；
- Session 创建、恢复、取消和关闭；
- 模型与推理参数；
- Workspace 和上下文；
- 错误与中断状态。

### Model API 接入

把 ACP 转成 OpenAI-compatible Chat Completions / Responses，只能视为独立的模型接口兼容模式。它不自动具备完整 Agent 语义，也不等于宿主原生 Agent Harness 集成。

因此，不把 OpenAI-compatible API proxy 作为主架构。如果将来确有只接受模型 API 的客户端，再单独定义受限能力模式，明确它无法完整保留哪些 Agent 能力。

## 5. 事件与上下文边界

Bridge Core 应统一以下事件：

- assistant.delta
- tool.started / tool.updated / tool.completed
- permission.requested / permission.resolved
- diff.updated
- session.state
- turn.completed / turn.cancelled / turn.failed
- model.catalogue.updated
- runtime.error

上下文规则：

1. 只传输宿主可见、用户有权使用的内容。
2. 排除隐藏推理、系统提示词和内部思考块。
3. 保留消息顺序和必要的工具摘要。
4. 使用增量与长度预算，不能无边界复制整个对话。
5. 图片、文件和多模态附件按宿主与 ACP 能力显式协商；不支持时明确提示。

## 6. 权限与工具归属

Antigravity 是上游 Agent 时，工具执行与权限流程优先由 Antigravity ACP 负责。宿主如果要向 Agent 提供 IDE 工具，可以在 ACP 支持范围内通过客户端 MCP 能力传入。

V1.4.0 延续 V1.3.0 建立的原生 Host Adapter 链路。对可委托的本地工具使用受限 ACP Agent（`--agent cursor-host-bridge` + 仅转发协议的 eager MCP）；MCP 调用绑定当次对话与已验证工作区，并通过可逆注册于 `@anysphere/agent-host-exec` 的被动 `AgentExecProvider` 交由发起对话的 Cursor 原生执行上下文处理。Cursor 保留 `.cursorignore`、未保存缓冲区读取、原生终端审批（`Run / Skip`）和行内 Diff / `Undo / Keep`。宿主拒绝或取消后，本次调用立即结束且不绕过。Windows Cursor `3.32.4` IDE 与 Agents（Glass）窗口的实机记录见[历史验收记录](validation/host-native-bridge-v1.3.0.md)。

V1.4.0 新增图片附件透传：从 Cursor 当前消息的内联数据或 `blobStore` 读取图片，按 ACP 原生 image content block 发送；仅对明确声明图片输入能力的模型开放，并限制格式、数量和大小。模型目录、图片能力与 Thinking 参数均以 ACP 当前返回值为准。

## 7. Cursor 当前接入方式

Cursor 的公共扩展 API 目前没有提供通用的原生第三方模型供应商注册入口。当前实现因此使用版本限定的 Workbench 兼容适配器：

- 注入动态模型目录，在选择器展示层显示 Antigravity 来源徽章、优先排列可用 Gemini 4 系列，并保留 Cursor 原生模型、Auto 与默认选择
- 按模型 ID 分流，Antigravity 请求使用 ACP，Cursor 模型和 Auto 使用宿主原生执行链
- 将 Cursor 当前消息的内联图片和 blobStore 附件转换为 ACP image content block，仅向声明支持图片输入的模型发送
- 用可见历史摘要校验已同步的 Cursor 轮次，继续 ACP 会话时只导入新增轮次
- 把 ACP 结果写回 Cursor 原生对话结构；
- 备份、哈希校验和恢复原始 Workbench 文件。

该适配器保持独立。Cursor 更新后必须重新验证结构锚点、哈希、Desktop / Glass 资源和完整恢复流程。

## 8. 建议的代码边界

不急于拆成多个 npm package。先在现有仓库内建立清晰模块边界，等第二个真实适配器通过验收后再考虑 workspace monorepo。

~~~text
src/
  core/
    contracts/
    catalog/
    session/
    events/
    context/
    permissions/
  upstream/
    antigravity-acp/
  adapters/
    cursor/
      workbench/
      context/
      ui/
    <host-id>/
  platform/
    process/
    storage/
    logging/
  cli/
~~~

迁移原则：先定义接口和测试，再移动实现；每次只抽离一条职责链，保证 V1.2.0 Cursor 行为不回退。

## 9. 官方协议参考

- [Google Antigravity CLI — ACP](https://antigravity.google/docs/cli/acp)
- [Google Antigravity — Other editors (ACP)](https://antigravity.google/docs/ide/extensions/acp)
- [Agent Client Protocol](https://agentclientprotocol.com/)
- [JetBrains ACP overview](https://www.jetbrains.com/acp/)
