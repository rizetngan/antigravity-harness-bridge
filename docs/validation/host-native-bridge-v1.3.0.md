# V1.3.0 host-native bridge: capability validation

Development branch: feat/host-native-bridge-v1.3.0, based on bdfc5ab.
Single release target V1.3.0. No release or changes to the daily installation.
Windows only. macOS is not accessed during this milestone.

## Plan A candidate

- Preserved the original 12 working-tree changes with a passing 97-test baseline.
- The consolidated repository passes **92 automated tests**, `tsc --noEmit`, and `npm run build`. It covers dual-channel model routes, the Auto picker seam, bounded history sync, project isolation, path checks, passive `@anysphere/agent-host-exec` `AgentExecProvider` registration, millisecond `ShellArgs.timeout` normalization, and native tool denial or cancellation.
- The live `agy 1.5.18` gateway probe (`scripts/probe-native-host-bridge-live.mjs`) passed with Gemini 4 Hydrogen (`LIVE_GATEWAY_HOST_BRIDGE_PASS`). It exercised the real restricted ACP Agent, bridge MCP, warmup handshake, and gateway, including concurrent Project A/B isolation and ACP session reuse after importing a simulated intervening Cursor turn.
- Sections below retain the historical experiment evidence. The earlier read router, read capability, lifecycle prototype and their probes are available through Git history at `738e5ba`.

### Windows Cursor 3.32.4 isolated copy (live GUI acceptance — 2026-11-28, Renderer v21)

| Check | Result |
| --- | --- |
| Desktop, Glass & `cursor-agent-host` patch | Passed syntax, compatibility anchors (`desktop`, `glass`, `agent-host`), all 11 Proto bindings, passive `@anysphere/agent-host-exec` `AgentExecProvider` registration (`[antigravity] registered passive AgentExecProvider on @anysphere/agent-host-exec`), and installed SHA-256 checks |
| Candidate VSIX install (`antigravity-cursor-1.3.0.vsix`) | Passed in the isolated profile (`E:\Cursor-Antigravity-Test\v124-acceptance`) |
| Antigravity service after full restart | Management panel showed ACP connected with 11 model families and 27 variants; `runtimeRevisions` confirmed `desktop=21`, `glass=21`, `expected=21`, `outdated=false` |
| Native conversation model picker (Desktop & Glass) | On the Cursor Free test account, enabling Cursor's official BYOK toggle (`Settings → Models → API Keys → OpenAI API Key`, `useOpenAIKey`) unlocked the native picker without bypassing any host lock; all Antigravity models appeared first alongside Cursor native models and `Auto` |
| Native `read_file` & dirty unsaved editor buffer | Passed in IDE: read `sentinel.txt` including live unsaved line `UNSAVED_LIVE_CHECK` (tab marked dirty `●`, not saved to disk) |
| Native `.cursorignore` enforcement | Passed in IDE: reading `ignored-secret.txt` was immediately denied by Cursor (`Read permission denied in Cursor.`) |
| Native `edit_file` / `write_file` + Diff / Undo / Keep | Passed in IDE: appended `V130_OK` to `sentinel.txt` with Cursor's native inline diff (`sentinel.txt +1`) and bottom `> 1 File  Undo  Keep  Review` bar |
| Native `run_terminal_command` approval (Allow & Skip) | Passed in IDE: triggered Cursor's real native `Pending approval` (`Skip` / `Run`, `Shell allowlist is empty`). Clicking `Run` on `echo CURSOR_NATIVE_SHELL` streamed `CURSOR_NATIVE_SHELL` in the native shell card with `Exit code: 0` (after fixing `ShellArgs.timeout` to milliseconds). Clicking `Skip` on `echo REJECT_TEST` rendered `Skipped echo` and aborted execution without bypass |
| Native `list_directory` & `grep_search` | Passed in IDE: listed workspace respecting `.cursorignore` and matched `.\sentinel.txt:2: V130_OK` |
| Standalone Agents (`--glass --new-window`) window | Passed: read `sentinel.txt` and executed `echo GLASS_OK` through native approval (`Exit code: 0`, output `GLASS_OK`) |
| Cursor-native model execution | Excluded from live acceptance for the current Free test account at the user's request; unit tests verify native pass-through |
| `Restore Cursor` reversible recovery | Passed: `restore()` restored Desktop (`7790e8debe902d9e...`), Glass (`1d8dfc175b04bad8...`), `cursor-agent-host/dist/main.js` (`e8d9f72ea25cac6a...`), and `product.json` (`7f5f5fa6d202be19...`) to exact original SHA-256 hashes with zero bridge markers (`hasMarkers: false`) |

Windows Cursor `3.32.4` live acceptance (IDE + Agents Glass) is complete. macOS regression remains pending before a cross-platform release.

## Confirmed runtime boundary

Antigravity CLI 1.5.18 negotiates ACP protocol 1. The existing bridge routes
the full Agent turn to ACP, not a raw model API. A native host tool adapter
cannot assume that ACP built-in tools invoke ACP client callbacks.

### Read callback experiment

Run: node --experimental-strip-types scripts/probe-host-read-live.mjs

A temporary project contains a randomized disk sentinel. A registered
fs/read_text_file callback returns a different synthetic editor sentinel.
The real ACP Agent was asked to read the file without shell or writes.

Observed: clientReadCallbacks=0; permissionRequests=0; disk sentinel returned.
The native client callback was not selected in this test. Do not infer that
all tools or all models always behave this way.

### Session-scoped MCP experiment

Run: node --experimental-strip-types scripts/probe-host-read-live.mjs --mcp

An isolated stdio MCP fixture exports only read_editor_buffer (no arguments,
no workspace filesystem or command tools). The ACP session receives it via
mcpServers. The first attempt cancelled the permission request and the
tool did not execute. A second experiment explicitly authorized the single
synthetic read, leaving every other tool and subsequent permission denied.

Observed: one permission request, one allow_once, one MCP tool invocation,
zero ACP read callbacks, synthetic editor sentinel returned, disk sentinel
not returned. This establishes the official MCP tool path and preserves its
permission boundary. It does not establish automatic replacement of the
upstream built-in tools.

Two early probe attempts using the same catalogue and task cwd returned
"Failed to start Antigravity conversation"; separate disposable catalogue
and task directories worked. Cause of the earlier provider error is not
established. No claim that Git is required.

## Native Cursor reader

Read-only inspection of both existing Workbench bundles and the Glass
resource provider identified the stable resource name read-executor and
agent.v1.ReadArgs. Cursor's native read executor consults current editor
models, text file encoding, and Cursor Ignore/admin block state.

Implemented a capability prototype in src/hosts/cursor/nativeRead.mjs:
bind to the originating resource accessor, require explicit local workspace,
unique resource and message type; use the native context; reject native
denial, non-text, truncation, or cancellation. The caller must independently
authorize/canonicalize the path. The helper is not yet wired to the production
renderer or gateway. No native write, terminal, approval, undo or MCP
inheritance claims.

The compatibility adapter now discovers optional ReadArgs only when unique;
its absence/ambiguity cannot block existing model and turn integration.
The ACP wrapper accepts an optional explicitly supplied session MCP list,
defaulting to the previous empty list. No user MCP config is copied.

Automated typecheck, 82 tests and build passed before the documentation
update. The native reader tests use synthetic native resource accessors,
not actual Cursor runtime execution.

## Session-bound host router and routed MCP validation

Added src/core/HostToolRouter.ts as a small host-independent routing layer.
Each active turn binds exactly one run, host conversation, ACP session,
verified local workspace and native read capability. The router requires
explicit host authorization, resolves existing regular files inside the
originating roots, rechecks the path after authorization, rejects duplicate
tool calls, and discards late results after cancellation or closure. It
does not implement file reading and does not silently fall back. Filesystem
path checks are not an OS sandbox and do not eliminate all filesystem races.

Five synthetic tests cover concurrent A/B native executors, incorrect
session and cross-root access, duplicate calls, denial, cancellation,
remote scope, and symlink/path substitution. Full check: 87 tests,
TypeScript and build passed on Windows.

Run: node --experimental-strip-types scripts/probe-host-read-live.mjs --routed-mcp

The real signed-in ACP agent invoked the session-scoped MCP fixture,
which forwarded a fixed synthetic read request to HostToolRouter and
the Cursor adapter prototype. The native executor is simulated; the
fixture does not expose a general filesystem or command tool.

Observed: one ACP permission request, one allow_once, one MCP invocation,
one host test authorization, one routed native executor call, zero ACP
read callbacks, exact editor sentinel returned, disk sentinel not returned.

This proves the routed protocol/adapter boundary with a real ACP turn,
not real Cursor editor-buffer access, native approval UI, or automatic
replacement of upstream built-in tools. Neither the router nor the native
read capability is enabled in the production gateway/renderer.

## Next acceptance gate

The attempted installation of temporary live native-read instrumentation on
the isolated copy was blocked by the execution environment. No live probe
patch was applied. The actual Cursor unsaved buffer and permission behaviors
remain unverified. Do not label this feature complete or enable the new
adapter in the normal runtime.

Before production integration, prove native read in actual IDE and Glass
synthetic projects, then bind the MCP/ACP tool request to the same active
originating native session with cancellation and authorization. Validate
real native approvals before any write/terminal delegation. Confirm upstream
built-in-tool control using supported official mechanisms; if unavailable,
expose that limitation and do not promise a pure model provider.

Existing candidate code and V1.2.4 branch remain the fallback development
baseline. No new production release.

## Cursor native approval lifecycle

Read-only inspection of the Windows Desktop and Glass 3.32.4 Workbench
confirmed the native ReadArgs, ReadResult, ReadToolCall and
ToolCallStarted/CompletedUpdate message shapes. The native read executor
checks Cursor Ignore/admin-block, consults editor models and text file
encoding, and delegates when necessary. The native decisions service
requires an existing tool-call bubble of READ_FILE/READ_FILE_V2 with the
same tool call ID. Generic MCP event mapping in runAdapter.ts is not a
native read approval route.

Added an experimental Cursor-specific lifecycle helper, requiring a
caller-supplied, verified native approval callback. It emits the read
card before requesting approval, executes only following approval, and
settles the same call ID with success or a sanitized error. It rejects
cancellation and does not downgrade a denial to a disk read. The native
read helper also rejects redacted/truncated results and observes
request-scoped cancellation. These are mocked lifecycle tests, not
confirmation that a live Cursor approval card is reachable through the
current Bridge strategy.

No changes to production event mapping, permissions, tool execution,
installed Cursor resources or Mac. The previously blocked live probe
remains an acceptance blocker; no alternate installation was attempted.
Next gate: obtain an authorized isolated host test of actual native
interaction, verify approval callback binding and card lifecycle in
Desktop/Glass, and only then enable routing in the normal runtime.


## Windows Glass baseline and official custom-agent policy experiment

2026-11-28, Windows, existing isolated Cursor 3.32.4 candidate
(Renderer 18, V1.2.4 internal baseline). The standalone Cursor Agents
window selected Project A / This PC and Gemini 4 Hydrogen Low
(Antigravity), then sent a native read-only chat prompt. The visible
reply returned the exact synthetic CURSOR_NATIVE_A sentinel, with the
native transcript reporting 2 seconds. This establishes the baseline
Glass conversation and local project read. It does not establish the
new native executor, approval lifecycle, or independent A/B concurrent
execution. Opening Project B did not yield a confirmed usable second
IDE window during this run. Project B UI routing remains unverified.

Google documentation:
- https://antigravity.google/docs/ide/extensions/acp/
- https://antigravity.google/docs/cli/commands/agents
- https://antigravity.google/docs/build-plugins/
- https://antigravity.google/docs/subagents?tab=cli

The installed CLI 1.5.18 exposes the official --agent flag. The
documentation describes custom main agents and a built-in tool
allowlist, and controls for inherited MCP/customizations. Do not
assume that a custom main agent automatically exposes ACP session MCP.

Run the disposable read-only fixture:
- node --experimental-strip-types scripts/probe-host-agent-policy-live.mjs
- node --experimental-strip-types scripts/probe-host-agent-policy-live.mjs --mcp
- node --experimental-strip-types scripts/probe-host-agent-policy-live.mjs --mcp --inherit-mcp

Each experiment uses a unique temporary Git project and workspace-local
agent.md, tools=[send_message], commandExecutionPolicy=off,
inheritCustomizations=false, and the normal official signed-in ACP
process. No user global configuration changes. Only synthetic data and
the explicitly identified single fixture read may receive allow_once;
all other permission requests are cancelled. No shell/write capability
is supplied by the ACP client. No raw token or private data is logged.

Observed on actual ACP:
- Local CLI agents listing gave no discovery output in two attempts,
  but direct ACP --agent selection did load the custom instruction
  in all three real runs (random identity marker matched).
- With no MCP: requesting built-in file read returned UNAVAILABLE;
  zero tool calls, zero permission requests, no disk sentinel.
- With an explicit ACP session MCP server and inheritMcp=false:
  custom identity matched, built-in read returned UNAVAILABLE,
  MCP tool calls=0, approvals=0, editor sentinel not returned.
- With the same explicit MCP server and inheritMcp=true: same
  negative MCP result and no disk sentinel.
- These experiments are behavioral evidence for the selected fixture
  only, not proof of universal tool enforcement. The current custom
  agent configuration does not demonstrate the required combined
  native-tool route.

Retain the existing baseline runtime and the separately tested router.
Investigate supported custom-agent MCP declarations and exact tool
selection semantics before enabling any restricted agent in production.
The previously blocked live Cursor native-read instrumentation is still
unverified; no alternate patch installation attempted. Do not publish
V1.3.0 until the actual native host executor/approval and upstream
tool routing have been established. No Mac or daily installation
modifications in this round.


## Eager MCP under the restricted main agent

Official documentation, checked 2026-11-28:
- https://antigravity.google/docs/mcp/ (tool loading, eager configuration)
- https://antigravity.google/docs/subagents?tab=cli (agent mcpServers)
- https://antigravity.google/docs/build-plugins (built-in tool allowlist)

On-demand MCP discovery normally uses the built-in schema-reading and
call_mcp_tool path; eager tools are declared directly to the model.
This is a plausible explanation of the earlier negative tests, not a
proof of the internal cause. On actual Windows agy 1.5.18:

- --workspace-eager: temporary .agents/mcp_config.json with one enabled
  eager tool and inheritMcp=true. Custom identity matched; built-in read
  unavailable with zero calls; server started once, tools/list once,
  one permission request/allow_once, one MCP call, exact editor sentinel.
- --agent-eager: same eager configuration declared directly in agent.md
  mcpServers, inheritMcp=false, no workspace MCP config or session MCP
  list. Same successful counts and exact editor sentinel.
- --agent-eager --separate-project: initial nested-project experiment
  made one authorized MCP call but final reply was not the exact sentinel.
  The final, stricter sibling-directory experiment uses a disposable
  bootstrap project containing agent.md and a separate disposable task
  Git project without agent config. Custom identity matched, built-in
  read returned UNAVAILABLE with zero calls, server started once,
  tools/list once, one permission request/allow_once, one MCP call,
  exact editor sentinel returned and no disk sentinel in reply.

The direct agent declaration in a separate bootstrap directory is the
preferred experimental design. It does not need to write agent/MCP
configuration into the task project or user global configuration.
Do not use inheritMcp=true in production merely to expose bridge tools.
These results establish only the synthetic read tool path and observed
built-in read restriction; they do not certify all tools or model
variants, session reloading, concurrent routing, real Cursor native
execution or permission UI. No production integration or host patch was
attempted. Before integrating, validate the actual host callback using an
authorized test setup, retain native permission enforcement, and validate
tool/session lifecycle and cross-window isolation. Keep the single
V1.3.0 release gate. No Mac or daily installation changes.

## Restricted ACP to shared host router: parallel live experiment

Run: node --experimental-strip-types scripts/probe-host-agent-policy-live.mjs --parallel-routed

Two independent official signed-in ACP processes use separate disposable
bootstrap and task projects, each with a custom restricted main agent,
one eager read-only MCP fixture, and a unique endpoint bound to the
originating synthetic host session. Both route through the same
HostToolRouter instance and existing native read/approval lifecycle
prototype. The host executor and host authorization are simulated, not
actual Cursor. All non-fixture permission requests are cancelled; no
arbitrary file or command tool is exposed.

2026-11-28 Windows, agy 1.5.18:
- Both custom identities matched. Both built-in reads returned
  UNAVAILABLE with zero tool calls or permission requests.
- Each eager MCP server started once, listed tools once, invoked one
  tool after one explicit upstream allow_once, and routed to exactly
  one synthetic native executor after one synthetic host approval.
- Each native lifecycle emitted start and completion with the same
  call ID and canonical fixture path.
- First run: both model replies contained their correct editor sentinel
  but failed the exact-text-only assertion. No disk sentinel appeared.
- Second run: both routed fixture checks passed, including explicit
  cross-session checks for the other editor/disk sentinel. Neither
  reply was strictly equal to its editor sentinel. Semantic isolation
  passes; exact-text output remains unpassed. Do not conflate these.
- The experiment uses one ACP process per binding, not a proof of
  multiplexing arbitrary sessions through one production ACP process.

Cursor's published extension API reference
(https://prod.cursor.com/docs/extension-api, checked 2026-11-28)
documents registration of MCP servers and plugin paths. It does not
document a callable native executor/approval API for an originating
Agent conversation. This does not establish absence of all internal
interfaces. The earlier live test patch was blocked by the execution
environment and has not been retried or circumvented.

(Historical note for the earlier pre-Plan-A experiment above: that probe alone did not close the release gate. Subsequent Plan A implementation, passive `@anysphere/agent-host-exec` `AgentExecProvider` registration, and the 2026-11-28 Windows Cursor `3.32.4` IDE + Agents/Glass live acceptance recorded at the top of this document completed Windows acceptance. macOS regression remains pending.)
