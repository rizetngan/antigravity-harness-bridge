# Changelog

## Unreleased

- **Model picker clarity**: Keep Antigravity as a separate native source badge instead of appending it to every model label. Preserve Thinking depth in the picker row and keep the selected model name uncluttered.

## 1.4.0 — 2026-11-28

- **Native multimodal image input**: Forward Cursor inline and `blobStore` image attachments through official ACP `image` content blocks. Supports mixed text+image and image-only turns, preserves native chat attachments, and checks model capability, format and size before sending.
- **Native model picker polish**: Show clean model names with Cursor's native **Antigravity** source badge. Prioritize available Gemini 4 families in the order Neon → Carbon → Argon → Hydrogen while preserving Cursor models, Auto and the native default.
- **Native Agent workflow continuity**: Keep the originating Cursor host context for supported file, search and terminal operations, including native Diff review and terminal approval.
- **Faster enablement and one-click restart**: Avoid redundant Workbench scans and provide cross-platform **Restart Cursor** after both enablement and restore on Windows and macOS.
- **Cursor compatibility improvements**: Generalize minified logger matching for Cursor 3.28.7 and 3.32.4 so passive `@anysphere/agent-host-exec` registration can follow the supported host structure.
- **Release documentation**: Refresh bilingual product positioning, installation instructions, compatibility boundaries and the V1.4.0 validation record.

## 1.3.0 (Windows 3.32.4 live-verified candidate)

- **Dual-channel model coexistence**: Sort Antigravity models first in the native picker while preserving Cursor models, `Auto`, and native default selection.
- **Strict model-ID routing**: Route each turn by its model ID prefix (`antigravity/*` → Antigravity ACP; everything else → Cursor native execution chain). Stopping or losing the Antigravity service leaves Cursor turns available and surfaces an error for Antigravity turns without silent fallback.
- **Native Cursor tool execution & approval over official `agy acp`**:
  - Run a restricted custom ACP main agent (`--agent cursor-host-bridge`) with bridge-only eager MCP tools (`read_file`, `write_file`, `edit_file`, `delete_file`, `run_terminal_command`, `grep_search`, `list_directory`, `read_lints`) bound to the originating local Cursor session and workspace roots.
  - Register a reversible passive `AgentExecProvider` on Cursor 3.32.4's `@anysphere/agent-host-exec` (`extensions/cursor-agent-host/dist/main.js`, backed up and SHA-256 restored with Workbench) so native `resourceAccessor` executors work under `local_loop ON` in both Desktop IDE and Agents (Glass) windows.
  - Execute workspace reads (including unsaved editor buffers and `.cursorignore` enforcement), edits (native inline Diff + `Undo / Keep / Review`), terminal commands (native `Pending approval` / `Run` / `Skip` + streaming stdout), directory listing, grep search, and diagnostics through Cursor's own executors.
- **Bounded cross-provider continuity**: Resume the mapped ACP session after switching providers when its visible history can be verified, importing only the added Cursor turns.
- **Validation**: 92 automated tests, `tsc --noEmit`, build, live `agy 1.5.18` gateway probe, and real Windows Cursor `3.32.4` IDE + Agents (Glass) GUI acceptance (dirty buffer read, `.cursorignore`, edit Diff/Undo, shell Allow & Skip, `ls`, `grep`, and exact SHA-256 `Restore Cursor`) passed. macOS regression is pending. See the [validation record](docs/validation/host-native-bridge-v1.3.0.md).

## 1.2.4 - Native session workspace (candidate)

- Inherit the current Cursor native Agent Host workspace paths and resolved local/remote execution route instead of the gateway window.
- Preserve native worktree and ordered multi-root selection, bind ACP sessions and tool callback roots to the current conversation, and resolve relative paths against its cwd.
- Recreate only the ACP session when its execution scope changes, importing the existing visible history.
- Keep ordinary no-project chat and do not substitute unrelated local directories for unknown or remote environments.
- Recover the existing authenticated shared gateway when its owning IDE or Glass window closes; preserve the user pause state.
- Diagnose outdated embedded Workbench renderer revisions after VSIX upgrades without blocking normal use.
- No new project UI, gateway per project, or changes to model selection and service controls.


## 1.2.3 - Compatibility resilience

- Recover clean host updates without rolling back a newer Cursor; merge only bridge-owned product checksum fields and preflight conflicts before recovery writes.
- Avoid repeated CLI version probes and stale install locks. Sign-in and model refresh no longer depend on unrelated panel state. Allow confirmed local enablement while offline, keeping the provider paused until explicitly started.
- Prefer the host bundled Node helper for administrator install and independent recovery, with system Node fallback.
- Fresh installations can use an available loopback port if the preferred port is occupied; retain existing endpoint and authenticated profile isolation.
- Enable ordinary empty-window conversations without granting bridge filesystem/terminal roots.
- Preserve native routing, model account authorization, transcript checkpoint integrity and existing provider switching.


## 1.2.2 — Windows path compatibility fix

- Normalize Windows installation and profile identity across drive-letter case, directory case, separators and trailing slashes, without changing paths used for file I/O.
- Reuse matching legacy journals and gateway endpoints so an existing patch can continue working and be restored after an upgrade.
- Compare restore and session paths using platform-aware path semantics. Keep the checks that protect actual Workbench writes and original-file recovery.
- Regression coverage for Windows path variants, old journal reuse, case-varied restore, and PowerShell argument passing with spaces and apostrophes.



## 1.2.1 — CLI onboarding and multi-version compatibility

- Detect the official Antigravity CLI and ACP support before enabling native models.
- Install the official CLI only when missing, from Google's installer; reuse an existing working executable. Windows setup keeps the CLI in its official per-user directory without rewriting PATH or shell aliases.
- Guide official sign-in, refresh models automatically when the login terminal exits, and check account model access before patching Workbench.
- Show distinct missing, installing, login-required and error states; allow recheck after manual installation. Verify the official sign-in command and only close its terminal after a successful login.
- Request full Cursor quit/reopen after initial integration or recovery, rather than just reloading the window.
- Preserve the V1.2.0 renderer, provider switching and model routing.
- Multi-version compatibility: discover the model availability guard through stable native properties and local bindings rather than minified identifiers. Require every native picker/Agent seam before modifying resources and report missing or ambiguous seams.
- Add a read-only-source compatibility matrix probe for syntax, patch installation and byte-exact restore on isolated resource copies.
- Validation: 54 tests per platform; clean CLI installation and real-resource syntax, install and exact restore checks passed on both platforms for Cursor 3.28.7 and 3.32.4. Windows 3.32.4 native Hydrogen Low chat passed, including Stop/Start and same-conversation follow-up. macOS V1.2.1 gateway returned MAC_V121_GATEWAY_OK; macOS 3.32.4 also passed live native Hydrogen Low chat, Stop/Start, model and effort recovery, and same-conversation follow-up using the released VSIX. Model execution uses the official Antigravity account; host picker policy is unchanged.

## 1.2.0 — Windows + macOS

### Added
- Windows x64 support, official agy.exe discovery and PowerShell login, including custom-drive Cursor installs.
- Windows UAC-protected compatibility installer and standalone Restore Cursor.cmd; existing macOS recovery remains available.
- Exclusive provider switching: Start Service shows Antigravity models only; Stop Service restores Cursor's native picker without restarting Cursor.
- Clear model labels: Gemini 4 Hydrogen·Antigravity, with native reasoning-depth selection.

### Fixed
- Windows application-directory write detection and stale Workbench loading after a compatibility update.
- Explicit stop versus transient disconnect: the ACP process stops, while a lightweight authenticated local control endpoint communicates the paused state. Disconnects do not silently route to Cursor models.
- Preserve the original native catalogue and existing conversation history; use Cursor's native parameter validation and preferences.

### Verified
- Cursor 3.28.7 on Windows x64 and macOS Apple Silicon; official Antigravity CLI 1.5.18.
- 45 automated tests per platform, real-resource patch/restore and lifecycle probes passed.
- Both native model pickers switched between the two providers, listed all 11 available model families (27 variants at test time), and returned successful real Gemini 4 Hydrogen Low chat responses.
- A full Cursor quit/relaunch may be needed after initial installation or compatibility updates. Routine Start/Stop needs neither restart nor elevation.

## 1.1.2 — 2026-11-27

### Added
- Native management panel entry in the Activity Bar and bottom status bar.
- Cross-window service management through one authenticated local gateway.
- Live shared status synchronization across Cursor windows.

### Fixed
- Refreshing the live Antigravity model catalogue from a window borrowing the shared gateway.
- Sign-in and reconnect controls being incorrectly disabled in secondary windows.
- Starting and stopping the shared ACP service from any Cursor window.
- Stale per-window paused state preventing a window from attaching to an already-running service.

### Safety
- Active Agent runs remain protected from destructive service controls.
- The Workbench adapter remains version-checked, backed up, hash-verified, and reversible.
