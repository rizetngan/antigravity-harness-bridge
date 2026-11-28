import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ClientApp, RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";
import { AntigravityAcpProcess, type AcpClientHandlerRegistrar } from "./AntigravityAcpProcess.ts";
import type { HostToolName } from "../core/HostToolDispatcher.ts";
import { resolveNodeExecutable } from "../platform.ts";

const execFileAsync = promisify(execFile);

export const HOST_BRIDGE_AGENT_NAME = "cursor-host-bridge";
export const HOST_BRIDGE_MCP_SERVER_NAME = "cursor_host";
const WORKER_IDLE_TTL_MS = 15 * 60 * 1000;

export interface HostBridgeWorker {
  readonly bindingId: string;
  readonly bindingToken: string;
  readonly conversationId: string;
  readonly toolSignature: string;
  readonly tools: readonly HostToolName[];
  readonly acp: AntigravityAcpProcess;
  readonly bootstrapDir: string;
  readonly warmedSessions: Set<string>;
  activeRuns: number;
  lastUsedAt: number;
}

class RestrictedBridgeHandlers implements AcpClientHandlerRegistrar {
  private readonly allowedTools: ReadonlySet<string>;
  private readonly isActive: () => boolean;

  constructor(allowedTools: readonly HostToolName[], isActive: () => boolean) {
    this.allowedTools = new Set(allowedTools);
    this.isActive = isActive;
  }

  register(app: ClientApp): void {
    app.onRequest("session/request_permission", ({ params }) =>
      this.handlePermission(params),
    );
    // Explicitly refuse all ACP-native fs/terminal callbacks; this worker must
    // delegate exclusively through Cursor's native host executors.
    for (const method of [
      "fs/read_text_file",
      "fs/write_text_file",
      "terminal/create",
      "terminal/output",
      "terminal/wait_for_exit",
      "terminal/kill",
      "terminal/release",
    ] as const) {
      app.onRequest(method, () => {
        throw new Error("Restricted Cursor host-bridge ACP worker does not expose direct client fs/terminal callbacks.");
      });
    }
  }

  private handlePermission(params: RequestPermissionRequest): RequestPermissionResponse {
    if (!this.isActive()) {
      return { outcome: { outcome: "cancelled" } };
    }
    const candidates = [
      (params.toolCall as Record<string, any> | undefined)?.name,
      params.toolCall?.title,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);

    const matched = candidates.some((candidate) => {
      for (const tool of this.allowedTools) {
        const prefixed = `mcp_${HOST_BRIDGE_MCP_SERVER_NAME}_${tool}`;
        if (
          candidate === prefixed ||
          candidate === `${HOST_BRIDGE_MCP_SERVER_NAME}/${tool}` ||
          candidate === tool ||
          candidate.includes(prefixed)
        ) {
          return true;
        }
      }
      return false;
    });

    if (!matched) {
      return { outcome: { outcome: "cancelled" } };
    }

    const allowOnce = params.options.find((option) => option.kind === "allow_once");
    if (!allowOnce) {
      return { outcome: { outcome: "cancelled" } };
    }
    return { outcome: { outcome: "selected", optionId: allowOnce.optionId } };
  }
}

export function buildHostBridgeAgentMarkdown(input: {
  nodePath: string;
  mcpScriptPath: string;
  configPath: string;
  tools: readonly HostToolName[];
}): string {
  const toolFlags: Record<string, { eager: true }> = {};
  for (const tool of input.tools) {
    toolFlags[tool] = { eager: true };
  }
  const serverConfig = {
    name: HOST_BRIDGE_MCP_SERVER_NAME,
    command: input.nodePath,
    args: [input.mcpScriptPath, input.configPath],
    enabledTools: [...input.tools],
    tools: toolFlags,
  };
  return [
    "---",
    `name: ${HOST_BRIDGE_AGENT_NAME}`,
    "description: Delegates workspace tool operations exclusively to Cursor's native tool executors and approval system.",
    "mainAgent: true",
    "subagent: false",
    "tools:",
    "  - send_message",
    "commandExecutionPolicy: off",
    "inheritMcp: false",
    "inheritCustomizations: false",
    "mcpServers:",
    `  - ${JSON.stringify(serverConfig)}`,
    "---",
    "You are running inside Cursor as the model backend. Cursor owns the workspace, editor buffers, diffs, terminal, and user permissions.",
    "Always use the cursor_host MCP tools (read_file, edit_file, write_file, delete_file, run_terminal_command, grep_search, list_directory, read_lints) whenever you need to inspect or modify the workspace or run commands.",
    "If the user rejects or cancels a tool operation in Cursor, respect that refusal immediately and do not attempt to bypass it or fabricate results.",
  ].join("\n");
}

export class HostAgentPool {
  private readonly byConversation = new Map<string, HostBridgeWorker>();
  private readonly byBinding = new Map<string, HostBridgeWorker>();
  private readonly baseDir: string;
  private readonly appRoot?: string;
  private readonly mcpScriptPath: string;
  private readonly gatewayBaseUrl: () => string;
  private sweepTimer?: ReturnType<typeof setInterval>;

  constructor(options: {
    storageDirectory: string;
    appRoot?: string;
    mcpScriptPath: string;
    gatewayBaseUrl: () => string;
  }) {
    this.baseDir = path.join(options.storageDirectory, "host-agents");
    this.appRoot = options.appRoot;
    this.mcpScriptPath = options.mcpScriptPath;
    this.gatewayBaseUrl = options.gatewayBaseUrl;
    this.sweepTimer = setInterval(() => {
      void this.evictIdle().catch(() => undefined);
    }, 60_000);
    this.sweepTimer.unref?.();
  }

  getByBinding(bindingId: string): HostBridgeWorker | undefined {
    return this.byBinding.get(bindingId);
  }

  async acquire(conversationId: string, tools: readonly HostToolName[]): Promise<HostBridgeWorker> {
    const sorted = [...tools].sort();
    const signature = sorted.join(",");
    const existing = this.byConversation.get(conversationId);
    if (existing && existing.toolSignature === signature) {
      try {
        await existing.acp.start();
        existing.lastUsedAt = Date.now();
        return existing;
      } catch {
        await this.destroyWorker(existing);
      }
    } else if (existing && existing.activeRuns === 0) {
      await this.destroyWorker(existing);
    }

    const bindingId = randomUUID();
    const bindingToken = randomBytes(32).toString("base64url");
    const bootstrapDir = path.join(this.baseDir, bindingId);
    const agentDir = path.join(bootstrapDir, ".agents", "agents", HOST_BRIDGE_AGENT_NAME);
    await fs.mkdir(agentDir, { recursive: true });
    await initGitMarker(bootstrapDir);

    const endpointUrl = `${this.gatewayBaseUrl()}/internal/host-tool/${encodeURIComponent(bindingId)}`;
    const configPath = path.join(bootstrapDir, "host-tool-config.json");
    await fs.writeFile(
      configPath,
      JSON.stringify({ endpoint: endpointUrl, token: bindingToken, tools: sorted }),
      { encoding: "utf8", mode: 0o600 },
    );
    const agentMd = buildHostBridgeAgentMarkdown({
      nodePath: resolveNodeExecutable(this.appRoot),
      mcpScriptPath: this.mcpScriptPath,
      configPath,
      tools: sorted,
    });
    await fs.writeFile(path.join(agentDir, "agent.md"), agentMd, { encoding: "utf8", mode: 0o600 });

    let workerRef: HostBridgeWorker | undefined;
    const handlers = new RestrictedBridgeHandlers(sorted, () => Boolean(workerRef && workerRef.activeRuns > 0));
    const acp = new AntigravityAcpProcess(handlers, {
      cwd: bootstrapDir,
      agentName: HOST_BRIDGE_AGENT_NAME,
      clientCapabilities: {},
    });

    const worker: HostBridgeWorker = {
      bindingId,
      bindingToken,
      conversationId,
      toolSignature: signature,
      tools: sorted,
      acp,
      bootstrapDir,
      warmedSessions: new Set(),
      activeRuns: 0,
      lastUsedAt: Date.now(),
    };
    workerRef = worker;

    try {
      await acp.start();
    } catch (error) {
      acp.dispose();
      await fs.rm(bootstrapDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }

    this.byConversation.set(conversationId, worker);
    this.byBinding.set(bindingId, worker);
    return worker;
  }

  async destroyWorker(worker: HostBridgeWorker): Promise<void> {
    if (this.byConversation.get(worker.conversationId) === worker) {
      this.byConversation.delete(worker.conversationId);
    }
    this.byBinding.delete(worker.bindingId);
    worker.acp.dispose();
    await fs.rm(worker.bootstrapDir, { recursive: true, force: true }).catch(() => undefined);
  }

  async evictIdle(): Promise<void> {
    const now = Date.now();
    for (const worker of [...this.byBinding.values()]) {
      if (worker.activeRuns === 0 && now - worker.lastUsedAt > WORKER_IDLE_TTL_MS) {
        await this.destroyWorker(worker);
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    const workers = [...this.byBinding.values()];
    this.byConversation.clear();
    this.byBinding.clear();
    for (const worker of workers) {
      worker.acp.dispose();
    }
    await fs.rm(this.baseDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function initGitMarker(directory: string): Promise<void> {
  try {
    await execFileAsync("git", ["init", "-q", directory], { windowsHide: true, timeout: 10_000 });
  } catch {
    // Fallback if git is not in PATH: create minimal .git marker directory so agy discovers workspace-local .agents.
    await fs.mkdir(path.join(directory, ".git"), { recursive: true });
  }
}
