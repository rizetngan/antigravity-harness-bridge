# 客户端兼容性矩阵

本矩阵区分项目实际验证、版本兼容目标与 Google 官方 ACP 接入路径。官方支持 ACP 不等于本项目已经为该客户端完成实机验收。

## Antigravity for Cursor

| 平台 / 客户端 | 状态 | 证据与说明 |
|---|---|---|
| Windows x64 · Cursor 3.32.4 | 已有原生工具链实机验收 | V1.3.0 隔离安装覆盖 IDE 与 Agents / Glass；文件读取、Cursor Ignore、Diff、终端审批、搜索、恢复均有逐项记录。V1.4.0 已由项目负责人完成手动验收 |
| Windows x64 · Cursor 3.28.7 | V1.4.0 兼容目标 | 适配器对 minified logger 结构采用跨版本匹配；不将结构测试等同于每个构建的完整 GUI 回归 |
| macOS Apple Silicon · Cursor 3.28.7 | 历史版本实机基线 | 已有原生模型、ACP 对话与恢复验收记录；V1.4.0 的跨平台重启路径有自动化覆盖 |
| macOS Apple Silicon · Cursor 3.32.4 | 历史版本实机基线 | 已有 V1.2.1 原生对话、启停、会话连续性与资源恢复记录；不将历史基线等同于 V1.4.0 新增原生工具链的完整回归 |
| Windows ARM64 / Intel Mac / Linux | 未验证 | 暂不承诺兼容 |

### V1.4.0 版本能力

- 原生图片附件透传：以当前 ACP 初始化能力及模型 supportedInputTypes 为准。
- 原生模型选择器：清晰模型名、Antigravity 来源徽章、Gemini 4 系列优先排序。
- Windows / macOS 启用与恢复后的一键重启。
- Cursor 3.28.7 与 3.32.4 结构匹配兼容改进。

## ACP-native 客户端

对已实现 ACP client 角色的客户端，优先使用 Google 官方 agy acp 直连，不必重复开发协议适配器。

| 客户端 | 官方接入路径 | 当前项目状态 | 备注 |
|---|---|---|---|
| Zed | agent_servers 注册 agy acp | 官方 ACP 路径 | 本仓库未对 Zed 进行完整实机验收 |
| JetBrains IDEs | AI Assistant / ACP 配置 | 官方 ACP 路径 | 按 Google 与 JetBrains 当前文档配置 |
| Android Studio | ACP Registry | 官方 ACP 路径 | 以官方 Registry 指引为准 |
| Xcode | Settings → Intelligence → Agents | 官方 ACP 路径 | 配置 agy，参数 acp |
| VS Code | 社区 ACP Client 扩展 | 社区扩展路径 | VS Code 本身不等同于原生 ACP 客户端 |
| 其他 ACP clients | 启动 agy acp | 按客户端验证 | 客户端必须实现 ACP client 角色 |

## 非 ACP Harness

| 类型 | 当前状态 | 适配策略 |
|---|---|---|
| 具有公开 Provider / Agent 插件 API 的客户端 | 待评估 | 实现轻量 Native Adapter |
| 仅支持 MCP 工具的客户端 | 不等同于 Agent 接入 | MCP 可扩展工具，不替代模型、会话和 Agent 执行协议 |
| 只接受 OpenAI-compatible API 的客户端 | 待评估 / 独立模式 | 单独评估 ACP 语义损失，不作为默认方案 |
| 具有私有模型选择器或内部执行协议的客户端 | 高成本候选 | 先验证内部兼容层是否值得维护 |

## 模型可见性

模型目录由当前账号的 ACP 响应动态提供。实际可见性和可用性取决于：

- Antigravity 账号当前可用的模型；
- ACP 返回的模型及配置选项；
- 客户端对模型选择和参数的支持；
- 所选模型是否声明图片等多模态输入能力。

不能仅凭“客户端支持 ACP”推断它一定能显示账号中的全部模型或第三方模型。

## 官方参考

- [Antigravity CLI ACP](https://antigravity.google/docs/cli/acp)
- [Google — Other editors (ACP)](https://antigravity.google/docs/ide/extensions/acp)
- [Agent Client Protocol](https://agentclientprotocol.com/)
