import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ClientApp, RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";
import { AntigravityAcpProcess, type AcpClientHandlerRegistrar, type AcpExit, type AntigravityAcpOptions } from "./AntigravityAcpProcess.ts";
import type { HostToolName, HostToolTurnIdentity } from "../core/HostToolDispatcher.ts";
import { resolveNodeExecutable } from "../platform.ts";

const execFileAsync = promisify(execFile);

export const HOST_BRIDGE_AGENT_NAME = "cursor-host-bridge";
export const HOST_BRIDGE_MCP_SERVER_NAME = "cursor_host";
const WORKER_IDLE_TTL_MS = 15 * 60 * 1000;

export interface HostBridgeWorker {
  readonly workerId: string;
  bindingToken: string;
  turnBinding?: Readonly<HostToolTurnIdentity>;
  mcpGeneration?: number;
  sessionId?: string;
  readonly conversationId: string;
  readonly toolSignature: string;
  readonly tools: readonly HostToolName[];
  readonly acp: AntigravityAcpProcess;
  readonly bootstrapDir: string;
  readonly warmedSessions: Map<string, number>;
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
  private readonly byWorker = new Map<string, HostBridgeWorker>();
  private readonly acquiring = new Map<string, Promise<HostBridgeWorker>>();
  private disposing?: Promise<void>;
  private readonly baseDir: string;
  private readonly appRoot?: string;
  private readonly mcpScriptPath: string;
  private readonly gatewayBaseUrl: () => string;
  private readonly dataDirectories?: AntigravityAcpOptions["dataDirectories"];
  private readonly onExit?: (worker: HostBridgeWorker, event: AcpExit) => void;
  private sweepTimer?: ReturnType<typeof setInterval>;

  constructor(options: {
    storageDirectory: string;
    appRoot?: string;
    mcpScriptPath: string;
    gatewayBaseUrl: () => string;
    dataDirectories?: AntigravityAcpOptions["dataDirectories"];
    onExit?: (worker: HostBridgeWorker, event: AcpExit) => void;
  }) {
    this.baseDir = path.join(options.storageDirectory, "host-agents");
    this.appRoot = options.appRoot;
    this.mcpScriptPath = options.mcpScriptPath;
    this.gatewayBaseUrl = options.gatewayBaseUrl;
    this.onExit = options.onExit;
    this.dataDirectories = options.dataDirectories;
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      void this.evictIdle().catch(() => undefined);
    }, 60_000);
    this.sweepTimer.unref?.();
  }

  getWorker(workerId: string): HostBridgeWorker | undefined {
    return this.byWorker.get(workerId);
  }

  async acquire(conversationId: string, tools: readonly HostToolName[]): Promise<HostBridgeWorker> {
    if (this.disposing) throw new Error("Cursor host worker pool is stopping.");
    if (this.acquiring.has(conversationId) || this.byConversation.get(conversationId)?.activeRuns) {
      throw new Error("This Cursor conversation already has an active host worker turn.");
    }
    this.ensureSweepTimer();
    const acquisition = this.prepareWorker(conversationId, [...tools].sort());
    this.acquiring.set(conversationId, acquisition);
    try {
      const worker = await acquisition;
      if (this.disposing) throw new Error("Cursor host worker pool is stopping.");
      worker.activeRuns = 1;
      return worker;
    } finally {
      this.acquiring.delete(conversationId);
    }
  }

  release(worker: HostBridgeWorker): void {
    worker.activeRuns = 0;
    worker.lastUsedAt = Date.now();
  }

  private configPath(worker: HostBridgeWorker): string {
    return path.join(worker.bootstrapDir, "host-tool-config.json");
  }

  private configContent(worker: HostBridgeWorker): string {
    return JSON.stringify({
      endpoint: `${this.gatewayBaseUrl()}/internal/host-tool/${encodeURIComponent(worker.workerId)}`,
      token: worker.bindingToken,
      tools: worker.tools,
      turnScoped: true,
    });
  }

  private agentPath(worker: HostBridgeWorker): string {
    return path.join(worker.bootstrapDir, ".agents", "agents", HOST_BRIDGE_AGENT_NAME, "agent.md");
  }

  private agentContent(worker: HostBridgeWorker): string {
    return buildHostBridgeAgentMarkdown({
      nodePath: resolveNodeExecutable(this.appRoot),
      mcpScriptPath: this.mcpScriptPath,
      configPath: this.configPath(worker),
      tools: worker.tools,
    });
  }

  private async prepareWorker(conversationId: string, tools: HostToolName[]): Promise<HostBridgeWorker> {
    const signature = tools.join(",");
    const existing = this.byConversation.get(conversationId);
    if (existing?.toolSignature === signature) {
      if (existing.acp.isRunning()) return existing;
      const config = await fs.readFile(this.configPath(existing), "utf8").catch(() => undefined);
      const agent = await fs.readFile(this.agentPath(existing), "utf8").catch(() => undefined);
      if (config === this.configContent(existing) && agent === this.agentContent(existing)) {
        // Old MCP processes must never be able to authenticate to a new ACP generation.
        existing.bindingToken = randomBytes(32).toString("base64url");
        try {
          await fs.writeFile(this.configPath(existing), this.configContent(existing), { encoding: "utf8", mode: 0o600 });
          if (this.disposing) throw new Error("Cursor host worker pool is stopping.");
          await existing.acp.start();
          return existing;
        } catch (error) {
          await this.destroyWorker(existing);
          throw error;
        }
      }
    }
    if (existing) await this.destroyWorker(existing);
    if (this.disposing) throw new Error("Cursor host worker pool is stopping.");

    const workerId = randomUUID();
    // agy persists the custom agent's MCP launch arguments with its session.
    // Recreate the same config path after a stop or eviction, with fresh credentials.
    const bootstrapKey = createHash("sha256").update(JSON.stringify([conversationId, signature])).digest("hex");
    const bootstrapDir = path.join(this.baseDir, bootstrapKey);
    const handlers = new RestrictedBridgeHandlers(tools, () => Boolean(worker.turnBinding));
    const acp = new AntigravityAcpProcess(handlers, {
      cwd: bootstrapDir,
      dataDirectories: this.dataDirectories,
      agentName: HOST_BRIDGE_AGENT_NAME,
      clientCapabilities: {},
    });
    const worker: HostBridgeWorker = {
      workerId,
      bindingToken: randomBytes(32).toString("base64url"),
      conversationId,
      toolSignature: signature,
      tools,
      acp,
      bootstrapDir,
      warmedSessions: new Map(),
      activeRuns: 0,
      lastUsedAt: Date.now(),
    };
    acp.onExit((event) => {
      this.onExit?.(worker, event);
      worker.turnBinding = undefined;
      worker.mcpGeneration = undefined;
      worker.sessionId = undefined;
      worker.warmedSessions.clear();
    });

    try {
      const agentPath = this.agentPath(worker);
      await fs.mkdir(path.dirname(agentPath), { recursive: true, mode: 0o700 });
      await initGitMarker(bootstrapDir);
      await fs.writeFile(this.configPath(worker), this.configContent(worker), { encoding: "utf8", mode: 0o600 });
      await fs.writeFile(agentPath, this.agentContent(worker), { encoding: "utf8", mode: 0o600 });
      if (this.disposing) throw new Error("Cursor host worker pool is stopping.");
      this.byConversation.set(conversationId, worker);
      this.byWorker.set(workerId, worker);
      await acp.start();
      return worker;
    } catch (error) {
      await this.destroyWorker(worker);
      throw error;
    }
  }

  private async destroyWorker(worker: HostBridgeWorker): Promise<void> {
    if (this.byConversation.get(worker.conversationId) === worker) {
      this.byConversation.delete(worker.conversationId);
    }
    this.byWorker.delete(worker.workerId);
    worker.acp.dispose();
    await fs.rm(worker.bootstrapDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined);
  }

  async evictIdle(): Promise<void> {
    const now = Date.now();
    for (const worker of [...this.byWorker.values()]) {
      if (!this.acquiring.has(worker.conversationId) && worker.activeRuns === 0 &&
          now - worker.lastUsedAt > WORKER_IDLE_TTL_MS) {
        await this.destroyWorker(worker);
      }
    }
  }

  dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    const disposing = this.disposeWorkers().finally(() => { this.disposing = undefined; });
    this.disposing = disposing;
    return disposing;
  }

  private async disposeWorkers(): Promise<void> {
    const acquisitions = [...this.acquiring.values()];
    const removals = [...this.byWorker.values()].map((worker) => this.destroyWorker(worker));
    await Promise.allSettled([...acquisitions, ...removals]);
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
