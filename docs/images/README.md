# 图片与截图说明

本目录包含项目架构图、流程图和真实产品界面截图。截图均标注实际验收版本，不把历史截图伪装成当前版本截图。

## 架构图

- current-cursor-flow.svg / current-cursor-flow.jpg — Cursor 原生适配器的当前实现结构。
- target-harness-architecture.svg / target-harness-architecture.jpg — 多 Harness 目标架构，属于路线图，不代表已交付能力。
- client-connection-modes.svg / client-connection-modes.jpg — ACP 直连与宿主原生适配器的选择方式。
- roadmap.svg / roadmap.jpg — 项目阶段路线。

## 真实界面截图

| 文件 | 来源与说明 |
| --- | --- |
| windows-3324-native-continuity.png | Windows x64、Cursor 3.32.4 原生会话连续性实机画面，来自 V1.2.1 验收基线 |
| windows-native-chat.png | Windows Cursor 原生聊天实机画面，展示 Antigravity 模型真实回复 |
| macos-native-picker.png | macOS Apple Silicon 原生模型选择器实机画面，来自 V1.2.0 验收 |
| macos-cursor-picker.png | 停止 Antigravity 服务后，Cursor 原生模型目录恢复的实机画面 |
| macos-management.png | macOS 管理面板实机画面，捕获时显示账号连接与模型目录状态 |
| macos-native-chat.png | macOS 原生聊天实机画面，展示 Gemini 4 Hydrogen Low 的真实回复 |
| v140-native-picker-badges.webp | V1.4.0 原生模型选择器截图：Gemini 4 系列优先展示、模型名称与 Thinking 深度清晰排列，Antigravity 来源徽章独立显示 |

历史截图用于证明已有原生 Cursor 工作流的实际形态；v140-native-picker-badges.webp 是本次补入的 V1.4.0 模型选择器展示图。图片输入与重启体验的专属截图尚待对应真实操作流程采集，V1.4.0 的具体功能和验收范围以 [V1.4.0 验收记录](../validation/v1.4.0.md) 为准。
