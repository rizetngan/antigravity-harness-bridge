<div align="center">

<img src="docs/images/antigravity-logo.png" width="92" alt="Antigravity Agent Bridge">

# Antigravity Agent Bridge

**Make Google Antigravity the model engine behind Cursor's native Agent workflow.**

Native model picker · Multimodal image input · Native tool execution · Native approvals and recovery

[![Release](https://img.shields.io/github/v/release/rizetngan/antigravity-harness-bridge?label=release)](https://github.com/rizetngan/antigravity-harness-bridge/releases/latest) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4) ![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-555) ![ACP](https://img.shields.io/badge/Agent%20protocol-ACP-4285F4) [![License: MPL-2.0](https://img.shields.io/badge/License-MPL--2.0-blue.svg)](LICENSE)

English · [简体中文](README.zh-CN.md)

[Download](#download) · [Highlights](#highlights) · [Compatibility](#compatibility) · [Quick start](#quick-start) · [Agent installation](#agent-assisted-installation)

</div>

<p align="center">
<img src="docs/images/v140-readme-hero.svg" width="100%" alt="Antigravity Agent Bridge v1.4.0 architecture: Cursor native Agent connected to the official Antigravity CLI through ACP">
</p>

<p align="center">
<img src="docs/images/v140-native-picker-badges.webp" width="48%" alt="Actual Cursor native model picker showing Antigravity model source badges in v1.4.0">
<br><sub>Actual V1.4.0 model picker · Antigravity source badges and available model families</sub>
</p>

Antigravity Agent Bridge is a native Cursor adapter built around Google's official Antigravity CLI and Agent Client Protocol (ACP). It brings the models available to your signed-in Antigravity account into Cursor's native model picker. Antigravity handles inference and upstream Agent orchestration; Cursor remains the editor, conversation surface, native tool host, approval UI and code review experience.

**No IDE switching. No separate chat window. No manual copy-and-paste of code or context between tools.**

## Download

**V1.4.2 stable** · Windows x64 / macOS Apple Silicon

- [Download V1.4.2 VSIX](https://github.com/rizetngan/antigravity-harness-bridge/releases/download/v1.4.2/antigravity-cursor-1.4.2.vsix)
- [V1.4.0 release notes](https://github.com/rizetngan/antigravity-harness-bridge/releases/tag/v1.4.0)
- [All releases](https://github.com/rizetngan/antigravity-harness-bridge/releases)

SHA-256: use the asset digest shown on the GitHub Release page.

The adapter requires Cursor and the separately installed [official Google Antigravity CLI (agy)](https://antigravity.google/docs/getting-started?tab=cli). The Antigravity desktop app is not the CLI. A working CLI and its official sign-in are reused; installing the extension does not reinstall or upgrade a working CLI.

## Highlights

### 1. Antigravity models in Cursor's native picker

- Antigravity models coexist with Cursor's native models and Auto.
- Clean model names with a native Antigravity source badge.
- Models and supported Thinking options are discovered dynamically through ACP.
- Returned Gemini 4 families are prioritized in this order: Neon → Carbon → Argon → Hydrogen.
- Strict model-ID routing: Antigravity turns use official ACP; Cursor models and Auto retain Cursor's native execution route.
- No silent fallback to a Cursor-billed model. Unavailable upstream models produce a visible error.

### 2. Keep Cursor's native Agent tools and approvals

Antigravity does more than return assistant text. Supported tool operations are delegated to the originating Cursor native execution context:

| User action | Native Cursor experience |
| --- | --- |
| Read files | Uses the current editor context, including unsaved buffers, and respects Cursor Ignore / administrative policies |
| Edit files | Native inline Diff with Undo, Keep and Review |
| Run terminal commands | Native Pending approval with Run or Skip |
| Search and browse | Native workspace grep_search and list_directory |
| Standalone Agents | Same adapter capability in IDE and Agents / Glass windows |

A host denial or cancellation is respected. The adapter does not bypass approval or silently switch to another execution path.

### 3. Paste an image and let the model understand it

V1.4.0 forwards Cursor image attachments as native ACP image content blocks:

- Supports mixed text-and-image turns and image-only turns.
- Reads Cursor inline image data and blobStore attachments.
- Keeps the attachment visible in Cursor's native conversation.
- Sends images only to ACP models that explicitly advertise image input.
- Supports PNG, JPEG, WebP and GIF; up to 10 images per message, 10 MB per image, and 16 MB total Base64 payload.

Image support depends on the selected model and the signed-in account. Unsupported models, unreadable attachments and oversized images are rejected with a clear error before sending.

~~~mermaid
flowchart LR
  A[Paste image in Cursor] --> B[Read native attachment]
  B --> C[Validate type and size]
  C --> D[ACP image content]
  D --> E[Antigravity multimodal understanding]
  E --> F[Native Cursor conversation]
~~~

### 4. One workflow for conversations and model switching

- Cursor keeps the visible conversation and native Agent interface.
- The bridge maps Cursor conversations to ACP sessions and synchronizes visible context.
- Streamed model responses and supported tool events return to the native transcript.
- Switching model sources does not require manual transcript copying.
- After enabling or restoring the integration, use the panel's Restart Cursor action to apply the change.

### 5. Reversible, integrity-checked integration

- Checks Cursor Workbench structure and compatibility before enabling.
- Backs up affected resources and records SHA-256 hashes.
- Detects changes made by other extensions and supports verifiable coexistence.
- Restore removes only identifiable bridge changes and preserves unrelated configuration and verifiable third-party edits.
- A standalone recovery entry remains available if the extension panel cannot be opened.

This is not a Cursor fork or an OpenAI API proxy. It is an opt-in, version-aware Workbench adapter for Cursor's native Agent workflow, preserving the permission boundaries of both Cursor and ACP.

## Product screenshots

The V1.4.0 model-picker capture appears under Highlights above. The gallery below preserves real UI captures from earlier acceptance baselines; these show the established native Cursor workflow and are not presented as screenshots of V1.4.0's newly added image-input or restart UI.

<table>
<tr>
<td width="50%">
<img src="docs/images/windows-native-chat.png" width="100%" alt="Windows Cursor native chat and workspace">
<p><sub><strong>Windows · Native Agent workflow</strong><br>Cursor workspace and Antigravity response in the native chat surface.</sub></p>
</td>
<td width="50%">
<img src="docs/images/macos-native-picker.png" width="100%" alt="macOS Cursor native picker showing Antigravity models">
<p><sub><strong>macOS · Antigravity model picker</strong><br>Available Antigravity models and Thinking depth in Cursor's native picker. Earlier V1.2.0 acceptance baseline.</sub></p>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/images/macos-cursor-picker.png" width="100%" alt="macOS Cursor native models and Antigravity models together">
<p><sub><strong>macOS · Native model coexistence</strong><br>Cursor models, Auto and Antigravity models in the same picker; captured after stopping the Antigravity service.</sub></p>
</td>
<td width="50%">
<img src="docs/images/macos-native-chat.png" width="100%" alt="macOS native Cursor chat using Antigravity">
<p><sub><strong>macOS · Native conversation</strong><br>A real response from Gemini 4 Hydrogen Low in Cursor's native chat.</sub></p>
</td>
</tr>
<tr>
<td colspan="2" align="center">
<img src="docs/images/macos-management.png" width="180" alt="Antigravity for Cursor management panel">
<p><sub><strong>macOS · Management panel</strong><br>Service status, connected account and dynamically discovered model catalogue.</sub></p>
</td>
</tr>
</table>

V1.4.0's native model-picker screenshot is shown above. Image-input and restart-UI screenshots will be added when captured from their respective live flows. Feature scope and validation evidence are documented in the [release notes](https://github.com/rizetngan/antigravity-harness-bridge/releases/tag/v1.4.0) and [validation record](docs/validation/v1.4.0.md).

## How it compares

| Approach | What it solves | Workflow |
| --- | --- | --- |
| Antigravity for Cursor | Connects Antigravity ACP to Cursor's native Agent | Native picker, tool execution, Diff and approvals |
| Two separate IDEs | Uses each product independently | Requires window switching and manual context handoff |
| Generic OpenAI-compatible API | Exposes a model request endpoint | Does not automatically provide ACP Agent, session, tool or permission semantics |
| ACP-native client | Runs official agy acp directly | Preferred for clients that already implement ACP |

The goal is not to build another model API. It is to bring Antigravity Agent capabilities into the workflow already provided by Cursor.

## Compatibility

| Platform / Cursor | Status |
| --- | --- |
| Windows x64 · Cursor 3.32.4 | Native tool execution in IDE and Agents / Glass has a documented live acceptance record; V1.4.0 owner acceptance is complete |
| Windows x64 · Cursor 3.28.7 | V1.4.0 compatibility target; adapter includes cross-version structural matching |
| macOS Apple Silicon · Cursor 3.28.7 / 3.32.4 | Earlier native model, conversation and recovery baselines were live-tested; V1.4.0 cross-platform restart logic is covered by automated tests |
| Windows ARM64, Intel Mac, Linux | No live compatibility claim |

Cursor Workbench is version-specific host implementation. After a Cursor update, inspect compatibility before applying changes. See the [client compatibility matrix](docs/client-compatibility.md) and [V1.4.0 validation record](docs/validation/v1.4.0.md).

## Quick start

### Step 1: Check the official CLI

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

Default locations: macOS ~/.local/bin/agy; Windows %LOCALAPPDATA%\agy\bin\agy.exe. Reuse an existing working CLI. If sign-in is required, launch the CLI and complete Google's official account authentication.

[Google CLI installation guide](https://antigravity.google/docs/getting-started?tab=cli)

### Step 2: Install and enable

1. Download the VSIX and choose Install from VSIX in Cursor.
2. Open the Antigravity management panel. If the CLI is missing, choose Install and Connect.
3. Complete official account sign-in if requested, then choose Enable Native Models.
4. Confirm any required OS authorization and choose Restart Cursor.
5. Select an Antigravity model and an available Thinking option in Cursor's native picker.

Before upgrading an older integration, use its Restore Cursor action, install the new VSIX and enable the integration again. Keep conversations, project files and user settings.

## Agent-assisted installation

Give this instruction to an agent that can operate the local computer, such as ChatGPT Work, Codex or Claude Code:

~~~text
Install Antigravity Agent Bridge V1.4.2 stable:
https://github.com/rizetngan/antigravity-harness-bridge

1. Check OS, CPU architecture, Cursor version and the official Google Antigravity CLI.
2. Check PATH and the official default binary locations first. Reuse a working agy installation; do not reinstall it. Run Google's official installer only when the CLI is missing.
3. Verify agy --version and agy acp --help. Let me complete official sign-in if required.
4. Download antigravity-cursor-1.4.0.vsix from GitHub Releases and verify the published SHA-256.
5. If an older Workbench integration exists, use its Restore Cursor action before upgrading. Preserve conversations, project files and user settings.
6. Install the VSIX in Cursor and open the Antigravity panel. Explain the Workbench backup and opt-in integration before enabling; let me confirm any required OS authorization.
7. Enable the integration, restart Cursor, and check the model picker, Antigravity service and account model catalogue.
8. Send a test message using an Antigravity model available to this account. If the selected model supports images, test image input too.
9. Report the installed version, SHA-256, Cursor version, CLI state and actual test results. Do not bypass Cursor or ACP permission controls.
~~~

## Recovery and troubleshooting

| Situation | Action |
| --- | --- |
| Models do not appear | Check CLI sign-in and service status, refresh the catalogue, and restart Cursor after enabling |
| Image cannot be sent | Check model image support, attachment readability, format and size limits |
| Cursor native models or Auto are unavailable | Inspect picker state; the adapter must not change native Cursor routing |
| Antigravity request fails | Check ACP connection and account model availability; no silent fallback to Cursor models |
| Integration breaks after a Cursor update | Inspect compatibility in the panel; restore or re-enable instead of manually replacing Workbench files |
| Cursor cannot launch | Use the standalone Restore Cursor recovery entry created during installation |

## Architecture and development

Google Antigravity CLI is the sole upstream. Official ACP owns Agent sessions and model execution; Cursor owns the native interface, host context and tool approvals; the local bridge handles model discovery, session mapping, event conversion and lifecycle.

- [Architecture](docs/architecture.md)
- [Client compatibility](docs/client-compatibility.md)
- [Known limitations](docs/known-limitations.md)
- [V1.4.0 validation record](docs/validation/v1.4.0.md)
- [Historical V1.3.0 native tool validation](docs/validation/host-native-bridge-v1.3.0.md)

~~~bash
git clone https://github.com/rizetngan/antigravity-harness-bridge.git
cd antigravity-harness-bridge
npm install
npm run check
npm run package:vsix
~~~

Independently maintained by [rizetngan](https://github.com/rizetngan). Antigravity and Cursor are products and services of their respective owners; this project is not affiliated with either company.

[Report an issue](https://github.com/rizetngan/antigravity-harness-bridge/issues)

## License

First-party source code is licensed under [MPL-2.0](LICENSE). Original documentation text and diagrams are licensed under [CC BY 4.0](CONTENT-LICENSE). Product screenshots, logos, trademarks and third-party materials are excluded and remain with their respective rights holders. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled runtime dependencies. The MPL grant applies from this source revision forward; earlier releases are not retroactively relicensed.


## Updates

The extension checks stable releases after startup and every six hours. Use the **Check for Updates** command for a manual check. Confirm installation of a checksum-verified VSIX. If native integration is active, restore it and restart Cursor first; re-enable it only after compatibility checks in the new version. The extension ID and local credentials are unchanged.

> **Update-enabled v1.4.2**: automatic release checks at startup and every six hours; confirm updates using the platform-specific flow.
