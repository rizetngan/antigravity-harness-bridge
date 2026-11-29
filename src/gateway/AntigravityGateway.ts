import type * as vscode from "vscode";
import { sessionWorkspace, workspaceIdentity, type SessionWorkspace } from "./workspacePolicy.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import { existsSync, promises as fs } from "node:fs";
import { homedir } from "node:os";
import { isCursorResources, platformPaths, pathIdentity, samePath } from "../platform.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AntigravityAcpProcess, type AntigravityCatalogue, type AntigravityAcpOptions } from "../acp/AntigravityAcpProcess.js";
import { AcpClientHandlers } from "../acp/AcpClientHandlers.js";
import { HostAgentPool, HOST_BRIDGE_MCP_SERVER_NAME, type HostBridgeWorker } from "../acp/HostAgentPool.ts";
import { HostToolDispatcher, HOST_TOOL_NAMES, isHostToolName, normalizeHostTools, type HostToolOutcome } from "../core/HostToolDispatcher.ts";
import { buildCursorModelDefinitions, resolveAcpModelSelection } from "../catalog/modelCatalog.js";
import { CursorConversationReader, type CursorConversationSnapshot } from "../context/CursorConversationReader.js";
import { buildContextSnapshot } from "../context/ContextSnapshot.js";
import { parseNativeHistory, nativeSnapshot, nativeHistoryCursor, nativeHistoryDelta } from "../context/NativeHistory.js";
import { SessionStore, type CursorAcpSessionRecord } from "../session/SessionStore.js";
import { gatewayLocation, readGatewayPort, persistGatewayPort } from "./location.js";
import { lock } from "proper-lockfile";
import { CursorCompatibility } from "../cursor/compat.js";
import {
  adaptSessionUpdate,
  buildCheckpointData,
  buildPromptBlocks,
  buildPromptText,
  IMAGE_ONLY_PROMPT,
  getConversationId,
  getCustomSystemPrompt,
  getRunRequest,
  getSelectedModelId,
  getThinkingEffort,
  getUserMessage,
  getUserText,
  getRequestedMode,
  validatePromptImages,
  withoutCurrentUserMessage,
} from "./runAdapter.js";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const IDLE_INPUT_WINDOW_MS = 250;

interface PendingHostTool {
  resolve: (outcome: HostToolOutcome) => void;
  reject: (error: Error) => void;
}

interface ActiveRun {
  sessionId: string;
  acp: AntigravityAcpProcess;
  cancelled: boolean;
  delegatedHostTools: boolean;
  pendingInputs: Array<{ userMessage: Record<string, any>; text: string }>;
  pendingHostTools: Map<string, PendingHostTool>;
  nativeToolSteps: Map<string, Record<string, any>>;
  cancelController: AbortController;
}

interface GatewayConfig {
  url: string;
  token: string;
}

class AsyncQueue<T> implements AsyncIterable<T> {
  private values: T[] = [];
  private waiters: Array<{
    resolve: (value: IteratorResult<T>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private ended = false;
  private failure?: unknown;

  push(value: T): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve({ value, done: false });
    else this.values.push(value);
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ value: undefined as T, done: true });
  }

  fail(error: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.failure = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.values.length) return { value: this.values.shift() as T, done: false };
    if (this.failure) throw this.failure;
    if (this.ended) return { value: undefined as T, done: true };
    return new Promise<IteratorResult<T>>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.next() };
  }
}

export class AntigravityGateway {
  private readonly acp: AntigravityAcpProcess;
  private readonly hostTools = new HostToolDispatcher();
  private readonly hostAgents: HostAgentPool;
  private readonly reader: CursorConversationReader;
  private readonly output: vscode.OutputChannel;
  private readonly storageDirectory: string;
  private port: number;
  private readonly appRoot?: string;
  private readonly sessions: SessionStore;
  private readonly profileId: string;
  private borrowedGateway = false;
  private participated = false;
  private maintenance?: Promise<void>;
  private paused = true;
  private borrowedConnected = false;
  private borrowedVariants = 0;
  private borrowedActive = 0;
  private borrowedConnecting = false;
  private borrowedError?: string;
  private readonly onRemoteStop?: () => Promise<void>;
  private stopping = false;
  private preparingRuns = 0;
  private readonly inFlightConversations = new Map<string, string>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private server?: Server;
  private token = "";
  private catalogue?: AntigravityCatalogue;
  private models: ReturnType<typeof buildCursorModelDefinitions> = [];
  private catalogueRefreshPromise?: Promise<ReturnType<typeof buildCursorModelDefinitions>>;
  private catalogueRetryAt = 0;
  private catalogueError?: string;
  private lastCatalogErrorLoggedAt = 0;
  private revision = 1;
  private catalogRequestCount = 0;
  private runRequestCount = 0;
  private disposed = false;

  constructor(
    output: vscode.OutputChannel,
    profileStorage?: string,
    appRoot?: string,
    onRemoteStop?: () => Promise<void>,
    mcpScriptPath?: string,
    isolatedProbe?: { directory: string; acpDirectories: AntigravityAcpOptions["dataDirectories"] },
  ) {
    this.onRemoteStop = onRemoteStop;
    this.appRoot = appRoot;
    this.output = output;
    const location = gatewayLocation(platformPaths().support, appRoot);
    this.storageDirectory = isolatedProbe?.directory ?? location.directory;
    this.acp = new AntigravityAcpProcess(new AcpClientHandlers(), { dataDirectories: isolatedProbe?.acpDirectories });
    this.acp.onExit(({ generation, reason }) => {
      this.hostDiagnostic("acp", reason === "disposed" ? "acp_disposed" : "acp_exited", { acpGeneration: generation });
    });
    this.port = isolatedProbe ? 0 : location.port;
    this.reader = new CursorConversationReader(profileStorage ? path.join(path.dirname(profileStorage), "state.vscdb") : path.join(location.directory, "state.vscdb"));
    this.profileId = profileStorage ? createHash("sha256").update(pathIdentity(profileStorage)).digest("hex").slice(0, 20) : "probe";
    this.sessions = new SessionStore(profileStorage ? path.join(profileStorage, "acp-sessions") : this.storageDirectory);
    this.hostAgents = new HostAgentPool({
      storageDirectory: this.storageDirectory,
      appRoot: this.appRoot,
      mcpScriptPath: mcpScriptPath ?? resolveDefaultMcpScriptPath(),
      gatewayBaseUrl: () => `http://${HOST}:${this.port}`,
      dataDirectories: isolatedProbe?.acpDirectories,
      onExit: (worker, { generation, reason }) => {
        this.hostDiagnostic("acp", reason === "disposed" ? "acp_disposed" : "acp_exited", {
          conversationId: worker.conversationId,
          sessionId: worker.sessionId,
          bindingId: worker.turnBinding?.bindingId,
          acpGeneration: generation,
        });
      },
    });
  }

  get running(): boolean { return !this.paused && Boolean(this.server || this.borrowedGateway); }

  async isPaused(): Promise<boolean> {
    try { await fs.access(path.join(this.storageDirectory, "service-paused")); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  }

  private async setPaused(paused: boolean): Promise<void> {
    await fs.mkdir(this.storageDirectory, { recursive: true });
    const marker = path.join(this.storageDirectory, "service-paused");
    if (paused) await fs.writeFile(marker, String(Date.now()), { mode: 0o600 });
    else await fs.rm(marker, { force: true });
  }

  async attachExisting(): Promise<boolean> {
    await fs.mkdir(this.storageDirectory, { recursive: true });
    this.port = readGatewayPort(this.storageDirectory, this.port);
    this.token = await this.loadOrCreateToken();
    if (!(await this.existingGatewayIsHealthy())) { this.token = ""; return false; }
    this.borrowedGateway = true;
    this.participated = true;
    this.output.appendLine("Attached to the shared Antigravity gateway already running in another Cursor window.");
    await this.syncRemoteStatus();
    return this.borrowedGateway;
  }

  get panelStatus() {
    return {
      running: this.running,
      connecting: this.borrowedGateway ? this.borrowedConnecting : Boolean(this.catalogueRefreshPromise),
      connected: this.borrowedGateway ? this.borrowedConnected : Boolean(this.catalogue),
      error: (this.borrowedGateway ? this.borrowedError : this.catalogueError) ? (/authentication required|please sign in|not signed in/i.test((this.borrowedGateway ? this.borrowedError : this.catalogueError) ?? "") ? "login" : "connection") : undefined,
      models: this.models.map(model => ({ name: model.name, efforts: model.reasoning?.effortValues ?? [] })),
      variants: this.borrowedGateway ? this.borrowedVariants : this.catalogue?.availableModels.length ?? 0,
      active: this.activeRuns.size + this.preparingRuns + (this.borrowedGateway ? this.borrowedActive : 0),
      borrowed: this.borrowedGateway,
    };
  }

  async stop(): Promise<void> {
    if (this.borrowedGateway) {
      const result = await this.remoteControl("stop");
      if (!result.accepted) throw new Error(result.error ?? "Unable to stop shared service.");
      await this.syncRemoteStatus();
      if (this.running) throw new Error("Shared service has not stopped.");
      return;
    }
    if (this.stopping) throw new Error("Antigravity service is already stopping or reconnecting.");
    if (this.activeRuns.size || this.preparingRuns) throw new Error("Finish or cancel the current Antigravity task first.");
    this.stopping = true;
    try {
      await this.setPaused(true);
      this.paused = true;
      if (this.catalogueRefreshPromise) await this.catalogueRefreshPromise.catch(() => undefined);
      await this.hostAgents.dispose();
      this.acp.dispose();
      this.catalogue = undefined;
      this.models = [];
      this.catalogueError = undefined;
      this.catalogueRetryAt = 0;
      await this.sessions.dispose();
      // Keep the authenticated local control listener alive so every renderer
      // can distinguish an explicit stop from a transient disconnection.
      this.revision += 1;
      this.output.appendLine("Antigravity ACP stopped; Cursor model mode restored.");
    } finally { this.stopping = false; }
  }

  async start(paused = false, allowAlternatePort = false, preserveIntent = false): Promise<GatewayConfig> {
    if (this.disposed || this.stopping) throw new Error("Antigravity service is stopping or disposed.");
    if (this.borrowedGateway) {
      if (await this.existingGatewayIsHealthy()) {
        if (!preserveIntent && !paused) await this.remoteControl("start");
        await this.syncRemoteStatus();
        return this.config();
      }
      this.borrowedGateway = false;
      this.borrowedConnected = false;
      this.borrowedVariants = 0;
      this.borrowedActive = 0;
      this.borrowedConnecting = false;
      this.borrowedError = undefined;
      this.models = [];
      this.token = "";
    }
    if (this.server && this.token) {
      if (preserveIntent) return this.config();
      await this.setPaused(paused);
      this.paused = paused;
      this.revision += 1;
      return this.config();
    }
    await fs.mkdir(this.storageDirectory, { recursive: true });
    // Serialize initial token/endpoint selection across windows. Normal start/stop
    // of the same listener never needs this lock.
    const release = await lock(this.storageDirectory, {
      lockfilePath: path.join(this.storageDirectory, "gateway-start.lock"),
      stale: 600_000, update: 30_000,
      retries: { retries: 6, minTimeout: 100, maxTimeout: 500 },
    });
    try {
      if (this.disposed || this.stopping) throw new Error("Antigravity service is stopping or disposed.");
      if (this.server && this.token) {
        if (preserveIntent) return this.config();
        await this.setPaused(paused);
        this.paused = paused;
        this.revision += 1;
        return this.config();
      }
      this.port = readGatewayPort(this.storageDirectory, this.port);
      this.token = await this.loadOrCreateToken();
      const server = createServer((request, response) => {
        void this.handleRequest(request, response);
      });
      const listen = (port: number) => new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
          server.off("listening", onListening); reject(error);
        };
        const onListening = () => {
          server.off("error", onError); resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, HOST);
      });
      try {
        try { await listen(this.port); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
          const health = await this.readExistingGatewayHealth();
          if (health?.profileId === this.profileId && health.ok === true) {
            this.borrowedGateway = true;
            this.participated = true;
            if (!preserveIntent && !paused) await this.remoteControl("start");
            await this.syncRemoteStatus();
            this.output.appendLine("Reusing the authenticated ACP gateway started by another window of this profile.");
            return this.config();
          }
          // A working bridge belonging to another profile remains isolated.
          // An installed Workbench embeds its endpoint; never relocate it silently.
          if (health?.ok === true || !allowAlternatePort || !this.appRoot ||
              await new CursorCompatibility(this.appRoot, this.storageDirectory, "").hasInstalledMarkers()) throw error;
          await listen(0);
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Unable to obtain the local gateway port.");
          // Do not reuse the token sent to an unrelated occupant during the health probe.
          this.token = randomBytes(32).toString("base64url");
          await fs.writeFile(path.join(this.storageDirectory, "bridge-token"), this.token, { mode: 0o600 });
          await persistGatewayPort(this.storageDirectory, address.port);
          this.port = address.port;
          this.output.appendLine("Preferred local port occupied; assigned an available port for the new integration.");
        }
        if (this.port === 0) {
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Unable to obtain the isolated gateway port.");
          this.port = address.port;
        }
        // On ownership transfer, read the last explicit user intent. Do not
        // rewrite it or turn a paused integration back on.
        if (preserveIntent) paused = await this.isPaused();
        else await this.setPaused(paused);
        this.paused = paused;
        this.server = server;
        this.participated = true;
        this.output.appendLine("Local ACP gateway listening at http://" + HOST + ":" + this.port);
      } catch (error) {
        server.close();
        throw error;
      }
      return this.config();
    } finally { await release(); }
  }

  async refreshCatalogue(force = false): Promise<ReturnType<typeof buildCursorModelDefinitions>> {
    if (this.stopping || this.disposed || !this.running) throw new Error("Antigravity service is stopped.");
    if (this.borrowedGateway) {
      try {
        const result = force
          ? await this.remoteControl("refresh")
          : await this.remoteGet("/catalog") as { models: ReturnType<typeof buildCursorModelDefinitions>; variants?: number };
        this.applyBorrowedState(result);
        return this.models;
      } catch (error) {
        this.borrowedConnected = false;
        this.borrowedError = safeError(error);
        throw error;
      }
    }
    if (!force && this.catalogue) return this.models;
    if (this.catalogueRefreshPromise) return this.catalogueRefreshPromise;
    if (!force && this.catalogueError && Date.now() < this.catalogueRetryAt) {
      throw new Error(this.catalogueError);
    }

    const refresh = (async () => {
      try {
        const cwd = defaultWorkspaceDirectory();
        try {
          await this.acp.start();
        } catch (error) {
          this.hostDiagnostic("acp", "acp_not_started", { acpGeneration: this.acp.getGeneration() });
          throw error;
        }
        const catalogue = await this.acp.getCatalogue(cwd);
        const models = buildCursorModelDefinitions(catalogue);
        this.catalogue = catalogue;
        this.models = models;
        this.catalogueError = undefined;
        this.catalogueRetryAt = 0;
        this.revision += 1;
        this.output.appendLine(
          `Antigravity catalogue refreshed · ${catalogue.availableModels.length} variants · ${models.length} model families`,
        );
        return models;
      } catch (error) {
        const message = safeError(error);
        this.catalogueError = message;
        this.catalogueRetryAt = Date.now() + (
          /authentication required|please sign in|not signed in/i.test(message) ? 30_000 : 5_000
        );
        throw error;
      }
    })();

    this.catalogueRefreshPromise = refresh;
    try {
      return await refresh;
    } finally {
      if (this.catalogueRefreshPromise === refresh) this.catalogueRefreshPromise = undefined;
    }
  }

  async reconnect(): Promise<ReturnType<typeof buildCursorModelDefinitions>> {
    if (!this.running || this.stopping) throw new Error("Antigravity service is not running.");
    if (this.borrowedGateway) {
      const result = await this.remoteControl("reconnect");
      this.applyBorrowedState(result);
      return this.models;
    }
    if (this.activeRuns.size || this.preparingRuns) {
      throw new Error("Antigravity 正在执行任务，请等待当前任务结束后再重新连接。");
    }
    this.stopping = true;
    try {
      if (this.catalogueRefreshPromise) await this.catalogueRefreshPromise.catch(() => undefined);
      await this.hostAgents.dispose();
      this.acp.dispose();
      this.catalogue = undefined;
      this.models = [];
      this.catalogueError = undefined;
      this.catalogueRetryAt = 0;
      this.lastCatalogErrorLoggedAt = 0;
    } finally {
      this.stopping = false;
    }
    return this.refreshCatalogue(true);
  }

  getConfig(): GatewayConfig {
    if (!this.running || !this.token) throw new Error("Antigravity gateway has not started.");
    return this.config();
  }

  // The shared listener belongs to an extension host, not a window type.
  // Recover it if that host exits while another participating window is open.
  // Never choose another port, change account/profile, or override user pause.
  maintainSharedGateway(): Promise<void> {
    if (this.maintenance) return this.maintenance;
    if (!this.participated || this.disposed || this.stopping) return Promise.resolve();
    this.maintenance = (async () => {
      await this.syncRemoteStatus();
      if (this.disposed || this.stopping || this.server || this.borrowedGateway) return;
      try {
        await this.start(await this.isPaused(), false, true);
        this.output.appendLine("Shared ACP gateway recovered after its previous window closed.");
        if (this.running && !this.borrowedGateway) void this.refreshCatalogue().catch(() => undefined);
      } catch { /* a closing or competing host may still own the port; retry on next tick */ }
    })().finally(() => { this.maintenance = undefined; });
    return this.maintenance;
  }

  async syncRemoteStatus(): Promise<void> {
    if (!this.borrowedGateway || this.stopping || this.disposed) return;
    try {
      const status = await this.remoteGet("/status") as {
        running: boolean; connected: boolean; models: ReturnType<typeof buildCursorModelDefinitions>;
        variants: number; active: number; connecting: boolean; error?: string;
      };
      this.paused = !status.running;
      this.applyBorrowedState(status);
    } catch (error) {
      this.borrowedConnected = false;
      this.borrowedVariants = 0;
      this.borrowedActive = 0;
      this.borrowedConnecting = false;
      this.borrowedError = safeError(error);
      if (/ECONNREFUSED|fetch failed|service is stopped/i.test(this.borrowedError)) {
        this.borrowedGateway = false;
        this.models = [];
        this.token = "";
      }
    }
  }

  private applyBorrowedState(result: {
    models?: ReturnType<typeof buildCursorModelDefinitions>;
    variants?: number; active?: number; connecting?: boolean; connected?: boolean; error?: string;
  }): void {
    this.models = result.models ?? [];
    this.borrowedVariants = result.variants ?? this.models.reduce((total, model) => total + model.variants.length, 0);
    this.borrowedActive = result.active ?? 0;
    this.borrowedConnecting = result.connecting ?? false;
    this.borrowedConnected = result.connected ?? this.models.length > 0;
    this.borrowedError = result.error;
  }

  private async remoteGet(route: string): Promise<any> {
    const response = await fetch(this.config().url + route, {
      headers: { Authorization: "Bearer " + this.token },
      signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (response.status === 404) throw new Error("服务所属的另一个 Cursor 窗口仍在运行旧版管理接口，请先重载所有 Cursor 窗口。");
    if (!response.ok) throw new Error(body.error ?? "Antigravity service is unavailable.");
    return body;
  }

  private async remoteControl(action: "refresh" | "reconnect" | "stop" | "start"): Promise<any> {
    const response = await fetch(this.config().url + "/control", {
      method: "POST",
      headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (response.status === 404) throw new Error("服务所属的另一个 Cursor 窗口仍在运行旧版管理接口，请先重载所有 Cursor 窗口。");
    if (!response.ok) throw new Error(body.error ?? "Antigravity service control failed.");
    return body;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const run of this.activeRuns.values()) {
      run.cancelled = true;
      run.cancelController.abort();
      for (const pending of run.pendingHostTools.values()) {
        pending.reject(new Error("Antigravity gateway disposed."));
      }
      run.pendingHostTools.clear();
      void run.acp.cancel(run.sessionId).catch(() => undefined);
    }
    this.activeRuns.clear();
    this.server?.close();
    this.server = undefined;
    void this.hostAgents.dispose();
    this.acp.dispose();
    void this.sessions.dispose();
  }

  private config(): GatewayConfig {
    return { url: `http://${HOST}:${this.port}`, token: this.token };
  }

  private async readExistingGatewayHealth(): Promise<{ ok?: boolean; profileId?: string } | undefined> {
    try {
      const response = await fetch("http://" + HOST + ":" + this.port + "/health", {
        headers: { Authorization: "Bearer " + this.token },
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) return undefined;
      return await response.json() as { ok?: boolean; profileId?: string };
    } catch { return undefined; }
  }

  private async existingGatewayIsHealthy(): Promise<boolean> {
    const health = await this.readExistingGatewayHealth();
    return health?.ok === true && health.profileId === this.profileId;
  }

  private async loadOrCreateToken(): Promise<string> {
    const file = path.join(this.storageDirectory, "bridge-token");
    try {
      const value = (await fs.readFile(file, "utf8")).trim();
      if (value.length >= 40) return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const value = randomBytes(32).toString("base64url");
    await fs.writeFile(file, value, { mode: 0o600 });
    return value;
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.setCorsHeaders(response, request);
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url ?? "/", `http://${HOST}`);
    const internalMatch = /^\/internal\/host-tool\/([^/]+)(\/ready)?$/.exec(url.pathname);
    if (internalMatch) {
      await this.handleHostTool(request, response, internalMatch[1], Boolean(internalMatch[2]));
      return;
    }

    if (request.method === "GET" && url.pathname === "/health") {
      if (!this.authorized(request)) return this.sendJson(response, 401, { error: "Unauthorized" });
      return this.sendJson(response, 200, {
        ok: true,
        running: this.running,
        version: "1.4.1",
        profileId: this.profileId,
        catalogRequests: this.catalogRequestCount,
        runRequests: this.runRequestCount,
        activeRuns: this.activeRuns.size,
      });
    }
    if (!this.authorized(request)) {
      this.sendJson(response, 401, { error: "Unauthorized" });
      return;
    }

    try {
      if (this.disposed) { this.sendJson(response, 503, { error: "Antigravity service is disposed." }); return; }
      if (request.method === "GET" && url.pathname === "/mode") {
        this.sendJson(response, 200, { enabled: !this.paused, revision: this.revision }); return;
      }
      if (this.stopping) { this.sendJson(response, 503, { error: "Antigravity service is stopping." }); return; }
      if (request.method === "GET" && url.pathname === "/catalog") {
        this.catalogRequestCount += 1;
        if (this.paused) { this.sendJson(response, 200, { enabled: false, models: [], revision: this.revision }); return; }
        const models = this.catalogue ? this.models : await this.refreshCatalogue();
        this.sendJson(response, 200, { enabled: true, models, variants: this.catalogue?.availableModels.length ?? models.reduce((total, model) => total + model.variants.length, 0), revision: this.revision });
        return;
      }
      if (request.method === "GET" && url.pathname === "/status") {
        this.sendJson(response, 200, {
          running: !this.paused, connected: !this.paused && Boolean(this.catalogue), models: this.models,
          variants: this.catalogue?.availableModels.length ?? 0,
          active: this.activeRuns.size + this.preparingRuns,
          connecting: Boolean(this.catalogueRefreshPromise),
          error: this.catalogueError,
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/control") {
        const body = await this.readJsonBody(request);
        const action = body.action;
        if (action === "start") {
          await this.start();
          this.sendJson(response, 200, { accepted: true });
          return;
        }
        if (action === "refresh") {
          const models = await this.refreshCatalogue(true);
          this.sendJson(response, 200, { accepted: true, connected: true, models, variants: this.catalogue?.availableModels.length ?? 0, active: this.activeRuns.size + this.preparingRuns });
          return;
        }
        if (action === "reconnect") {
          const models = await this.reconnect();
          this.sendJson(response, 200, { accepted: true, connected: true, models, variants: this.catalogue?.availableModels.length ?? 0, active: this.activeRuns.size + this.preparingRuns });
          return;
        }
        if (action === "stop") {
          if (this.activeRuns.size || this.preparingRuns) {
            this.sendJson(response, 409, { accepted: false, error: "Agent 正在执行任务，请等待任务完成后再停止服务。" });
            return;
          }
          await this.stop();
          await this.onRemoteStop?.();
          this.sendJson(response, 200, { accepted: true });
          return;
        }
        this.sendJson(response, 400, { error: "Unsupported service control action." });
        return;
      }

      if (this.paused) { this.sendJson(response, 503, { error: "Antigravity service is stopped. Start it before using an Antigravity model." }); return; }
      const match = /^\/sessions\/([^/]+)\/(start|input|cancel|tool-result)$/.exec(url.pathname);
      if (!match) {
        this.sendJson(response, 404, { error: "Not found" });
        return;
      }
      const runId = decodeURIComponent(match[1]);
      const action = match[2];

      if (request.method !== "POST") {
        this.sendJson(response, 405, { error: "Method not allowed" });
        return;
      }
      if (action === "start") {
        this.preparingRuns += 1;
        try {
          const body = await this.readJsonBody(request);
          const conversationId = getConversationId(getRunRequest(body.first)) || runId;
          if (this.inFlightConversations.has(conversationId) || [...this.inFlightConversations.values()].includes(runId)) {
            this.sendJson(response, 409, { error: "This Cursor conversation already has an active Antigravity turn." });
            return;
          }
          this.inFlightConversations.set(conversationId, runId);
          try { await this.startRun(runId, body, response); }
          finally { this.inFlightConversations.delete(conversationId); }
        } finally { this.preparingRuns -= 1; }
        return;
      }
      if (action === "input") {
        const body = await this.readJsonBody(request);
        this.acceptInput(runId, body.message);
        this.sendJson(response, 202, { accepted: true });
        return;
      }
      if (action === "tool-result") {
        const body = await this.readJsonBody(request);
        const accepted = this.acceptHostToolResult(runId, body);
        this.sendJson(response, accepted ? 200 : 404, { accepted });
        return;
      }
      if (action === "cancel") {
        const run = this.activeRuns.get(runId);
        if (run) this.cancelRun(run);
        this.sendJson(response, 200, { cancelled: Boolean(run) });
        return;
      }
    } catch (error) {
      const message = safeError(error);
      const repeatedCatalogueAuthFailure = url.pathname === "/catalog" &&
        /authentication required|please sign in|not signed in/i.test(message) &&
        Date.now() - this.lastCatalogErrorLoggedAt < 30_000;
      if (!repeatedCatalogueAuthFailure) {
        this.output.appendLine("Antigravity gateway request failed.");
        if (url.pathname === "/catalog" && /authentication required|please sign in|not signed in/i.test(message)) {
          this.lastCatalogErrorLoggedAt = Date.now();
        }
      }
      if (!response.headersSent) this.sendJson(response, 500, { error: message });
      else if (!response.destroyed && !response.writableEnded) {
        this.writeNdjson(response, { error: message });
        response.end();
      }
    }
  }

  private async handleHostTool(request: IncomingMessage, response: ServerResponse, workerId: string, ready: boolean): Promise<void> {
    const worker = this.hostAgents.getWorker(workerId);
    const generation = worker?.acp.getGeneration();
    const token = worker?.bindingToken;
    const identity = worker?.turnBinding;
    const context = { conversationId: worker?.conversationId, ...identity, acpGeneration: generation };
    if (!worker || !worker.acp.isRunning() || request.headers.authorization !== `Bearer ${token}`) {
      this.hostDiagnostic("tool", "binding_expired", context);
      this.sendJson(response, 401, { error: "binding_expired: Unauthorized host tool worker." });
      return;
    }
    let tool: unknown;
    try {
      if (ready && request.method === "POST") {
        const body = await this.readJsonBody(request);
        if (worker.bindingToken !== token || !worker.acp.isRunning(generation)) {
          this.sendJson(response, 409, { error: "binding_expired: ACP process changed." });
          return;
        }
        const tools = normalizeHostTools(body.tools).sort();
        if (!Array.isArray(body.tools) || body.tools.length !== worker.tools.length || tools.join(",") !== worker.toolSignature) {
          this.hostDiagnostic("mcp", "mcp_start_failed", context);
          this.sendJson(response, 400, { error: "mcp_start_failed: Unexpected Cursor MCP tool list." });
          return;
        }
        worker.mcpGeneration = generation;
        this.sendJson(response, 200, { ready: true });
        return;
      }
      if (!identity || !this.hostTools.getBinding(identity.bindingId)) {
        this.hostDiagnostic("tool", "binding_expired", context);
        this.sendJson(response, 409, { error: "binding_expired: No active Cursor turn for this host tool binding." });
        return;
      }
      if (!ready && request.method === "GET") {
        this.sendJson(response, 200, { bindingId: identity.bindingId });
        return;
      }
      if (ready || request.method !== "POST") {
        this.sendJson(response, 405, { error: "Method not allowed" });
        return;
      }
      if (request.headers["x-antigravity-turn-binding"] !== identity.bindingId) {
        this.hostDiagnostic("tool", "binding_expired", context);
        this.sendJson(response, 409, { error: "binding_expired: Cursor turn binding is no longer active." });
        return;
      }
      const body = await this.readJsonBody(request);
      tool = body.tool;
      const outcome = await this.hostTools.invoke(identity.bindingId, randomUUID(), tool, body.args);
      this.hostDiagnostic("tool", outcome.ok ? "tool_succeeded" : outcome.rejected ? "cursor_permission_denied" : "host_tool_failed", { ...context, tool });
      this.sendJson(response, 200, {
        ok: outcome.ok,
        text: outcome.text,
        result: outcome.result,
        error: outcome.error,
        rejected: outcome.rejected,
      });
    } catch (error) {
      const expired = identity && !this.hostTools.getBinding(identity.bindingId);
      const reason = expired ? "binding_expired" : ready ? "mcp_start_failed" : "host_tool_failed";
      this.hostDiagnostic(ready ? "mcp" : "tool", reason, { ...context, tool });
      this.sendJson(response, ready ? 400 : 200, { ok: false, error: `${reason}: ${safeError(error)}` });
    }
  }

  private hostDiagnostic(stage: string, reason: string, context: {
    conversationId?: string;
    sessionId?: string;
    bindingId?: string;
    acpGeneration?: number;
    tool?: unknown;
  } = {}, capabilities?: Record<string, unknown>): void {
    this.output.appendLine(JSON.stringify({
      stage, reason,
      conversationId: context.conversationId?.slice(0, 12) ?? null,
      sessionId: context.sessionId?.slice(0, 12) ?? null,
      bindingId: context.bindingId?.slice(0, 12) ?? null,
      acpGeneration: context.acpGeneration ?? null,
      tool: isHostToolName(context.tool) ? context.tool : null,
      ...capabilities,
    }));
  }

  private setCorsHeaders(response: ServerResponse, request: IncomingMessage): void {
    response.setHeader("Access-Control-Allow-Origin", request.headers.origin ?? "*");
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    response.setHeader("Access-Control-Allow-Private-Network", "true");
    response.setHeader("Cache-Control", "no-store");
  }

  private authorized(request: IncomingMessage): boolean {
    return request.headers.authorization === `Bearer ${this.token}`;
  }

  private async readJsonBody(request: IncomingMessage): Promise<Record<string, any>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += value.length;
      if (size > MAX_BODY_BYTES) throw new Error("Cursor request body exceeds the 20 MB limit.");
      chunks.push(value);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
    catch { throw new Error("Cursor sent an invalid JSON request body."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Cursor sent an invalid request body.");
    }
    return parsed as Record<string, any>;
  }

  private async startRun(runId: string, body: Record<string, any>, response: ServerResponse): Promise<void> {
    this.runRequestCount += 1;
    const first = body.first;
    const runRequest = getRunRequest(first);
    const conversationId = getConversationId(runRequest) || runId;
    const currentText = getUserText(runRequest);
    const images = validatePromptImages(body.images);
    const modelId = getSelectedModelId(runRequest);

    const workspace = await sessionWorkspace(body.execution, path.join(this.storageDirectory, "chat-only"));
    const { cwd, toolsEnabled, kind } = workspace;
    const capabilities = body.hostCapabilities;
    const advertisedHostTools = normalizeHostTools(capabilities?.nativeTools ?? capabilities?.availableTools);
    if (capabilities?.isLocal === true && capabilities.hasResourceAccessor === true && body.execution?.kind === "local") {
      const missingRequired = [
        !advertisedHostTools.includes("read_file") && "read_file",
        !advertisedHostTools.includes("write_file") && !advertisedHostTools.includes("edit_file") && "write_file/edit_file",
        !advertisedHostTools.includes("run_terminal_command") && "run_terminal_command",
        !advertisedHostTools.includes("list_directory") && "list_directory",
      ].filter(Boolean);
      const providerPresent = capabilities.providerPresent === true;
      if (!providerPresent || missingRequired.length) {
        const reason = providerPresent ? "native_executors_missing" : "provider_unregistered";
        this.hostDiagnostic("native_discovery", reason, { conversationId }, {
          providerPresent, isLocal: true, hasResourceAccessor: true,
          availableTools: advertisedHostTools, missingRequired,
          missingOptional: (["grep_search", "read_lints", "delete_file"] as const).filter(tool => !advertisedHostTools.includes(tool)),
        });
        throw new Error(`${reason}: Cursor native executors are unavailable. Missing: ${missingRequired.join(", ") || "AgentExecProvider"}.`);
      }
      if (!toolsEnabled) throw new Error("Cursor native tool delegation requires a verified local workspace.");
    }
    if (!this.catalogue) await this.refreshCatalogue();
    try {
      await this.acp.start();
    } catch (error) {
      this.hostDiagnostic("acp", "acp_not_started", { conversationId, acpGeneration: this.acp.getGeneration() });
      throw error;
    }
    const model = this.models.find((item) =>
      item.id === modelId || item.variants.some((variant) => variant.id === modelId),
    );
    if (!model) throw new Error(`Antigravity model "${modelId || "(empty)"}" is not in the current account catalogue.`);

    if (images.length && !model.supportsImages) throw new Error("当前 Antigravity 模型不支持图片输入，请切换模型。");

    const nativeHistory = parseNativeHistory(body.history);
    let snapshot = nativeHistory ? nativeSnapshot(conversationId, nativeHistory) : emptySnapshot(conversationId);
    if (!nativeHistory && conversationId !== runId) {
      try {
        snapshot = this.reader.readConversation(conversationId);
      } catch (error) {
        this.output.appendLine("Cursor context snapshot unavailable.");
      }
    }

    if (!toolsEnabled) await fs.mkdir(cwd, { recursive: true });
    const useHostTools = toolsEnabled && advertisedHostTools.length > 0;
    const controller = new AbortController();
    let hostWorker: HostBridgeWorker | undefined;
    let active: ActiveRun | undefined;
    const streamClosed = () => {
      if (response.writableEnded) return;
      controller.abort();
      if (active) this.cancelRun(active);
      else hostWorker?.acp.dispose();
    };
    response.once("close", streamClosed);

    let unsubscribeExit: (() => void) | undefined;
    try {
      if (this.disposed || response.destroyed) throw new Error("Cursor turn stream closed.");
      if (useHostTools) {
        try {
          hostWorker = await this.hostAgents.acquire(conversationId, advertisedHostTools);
        } catch {
          this.hostDiagnostic("worker", "host_worker_failed", { conversationId });
          this.hostDiagnostic("acp", "acp_not_started", { conversationId });
          throw new Error("host_worker_failed: Unable to start the restricted Cursor ACP worker.");
        }
      }
      controller.signal.throwIfAborted();
      const acpClient = hostWorker?.acp ?? this.acp;
      const acpGeneration = acpClient.getGeneration();
      unsubscribeExit = acpClient.onExit(({ generation }) => {
        if (generation === acpGeneration) controller.abort();
      });
      let stored = await this.sessions.get(conversationId);
      const nativeDelta = nativeHistory && stored ? nativeHistoryDelta(nativeHistory, stored) : undefined;
      if (stored && (nativeHistory
        ? nativeDelta === undefined
        : Boolean(stored.nativeHistoryFingerprint) ||
          stored.lastVisibleMessageCount > snapshot.messages.length ||
          stored.lastAgentMessageCount > snapshot.agentMessages.length
      )) {
        await this.sessions.delete(conversationId);
        stored = undefined;
      }

      this.output.appendLine(
        `Starting Cursor conversation ${conversationId.slice(0, 12)} (${kind}; ${workspace.roots.length} native workspace roots; ${
          hostWorker ? `native host tools: ${advertisedHostTools.join(",")}` : "chat/standard ACP"
        })`,
      );
      const canRestore = stored && samePath(stored.cwd, cwd) && stored.workspaceIdentity === workspaceIdentity(workspace);
      if (hostWorker?.sessionId && (!canRestore || hostWorker.sessionId !== stored?.sessionId)) {
        const retiredSessionId = hostWorker.sessionId;
        hostWorker.sessionId = undefined;
        hostWorker.warmedSessions.delete(retiredSessionId);
        await acpClient.closeSession(retiredSessionId).catch(() => undefined);
      }
      let session = await this.ensureSession(
        acpClient, conversationId, workspace, canRestore ? stored : undefined, controller.signal, hostWorker?.sessionId,
      );
      if (hostWorker) hostWorker.sessionId = session.sessionId;
      const selection = resolveAcpModelSelection(model, getThinkingEffort(runRequest));
      const requestedMode = getRequestedMode(runRequest);
      const mode = requestedMode === 3 && this.catalogue?.modeOptions.includes("plan")
        ? "plan"
        : this.catalogue?.defaultMode;

      const configureSession = async (sessionId: string) => {
        await acpClient.setConfigOption(sessionId, "model", selection.model);
        if (selection.thoughtLevel) {
          await acpClient.setConfigOption(sessionId, "thought_level", selection.thoughtLevel);
        }
        if (mode && this.catalogue?.modeOptions.includes(mode)) {
          await acpClient.setConfigOption(sessionId, "mode", mode);
        }
        controller.signal.throwIfAborted();
      };
      await configureSession(session.sessionId);
      if (hostWorker && !(await this.warmHostSession(hostWorker, session.sessionId, controller.signal))) {
        if (session.isNew) {
          throw new Error("mcp_start_failed: The cursor_host MCP server did not register its tools. Retry this turn.");
        }
        // Older persisted agy sessions can contain obsolete MCP launch paths.
        this.hostDiagnostic("acp", "acp_session_restore_failed", { conversationId, sessionId: session.sessionId, acpGeneration });
        await acpClient.closeSession(session.sessionId).catch(() => undefined);
        await this.sessions.delete(conversationId);
        controller.signal.throwIfAborted();
        session = { sessionId: (await acpClient.createSession(cwd, workspace.roots)).sessionId, isNew: true };
        hostWorker.sessionId = session.sessionId;
        await configureSession(session.sessionId);
        if (!(await this.warmHostSession(hostWorker, session.sessionId, controller.signal))) {
          throw new Error("mcp_start_failed: The cursor_host MCP server did not register its tools. Retry this turn.");
        }
      }

      const visibleDelta = session.isNew
        ? snapshot.messages
        : nativeHistory ? nativeDelta ?? [] : snapshot.messages.slice(stored?.lastVisibleMessageCount ?? 0);
      const agentDelta = session.isNew
        ? snapshot.agentMessages
        : snapshot.agentMessages.slice(stored?.lastAgentMessageCount ?? 0);
      const contextMessages = nativeHistory ? visibleDelta : withoutCurrentUserMessage(visibleDelta, currentText, images.length);
      const contextAgentMessages = withoutCurrentUserMessage(agentDelta, currentText, images.length);
      const currentMessage = !nativeHistory && currentText ? [...snapshot.messages].reverse().find(message =>
        message.role === "user" && normalize(message.text) === normalize(currentText),
      ) : undefined;
      const contextText = buildContextSnapshot({
        ...snapshot,
        messages: contextMessages,
        agentMessages: contextAgentMessages,
      }, { maxChars: 24_000 });
      const attachmentContext = [
        currentMessage?.fileRefs.length
          ? "Files attached to the current request:\\n" + currentMessage.fileRefs.map((file) => "- " + file).join("\\n")
          : "",
      ].filter(Boolean).join("\\n\\n");
      const promptText = buildPromptText(
        [contextText, attachmentContext].filter(Boolean).join("\\n\\n"),
        currentText || (images.length ? IMAGE_ONLY_PROMPT : "Continue the current task using the imported Cursor conversation context."),
        [getCustomSystemPrompt(runRequest), !toolsEnabled ? "No verified local execution environment is available for this turn. Respond in chat; do not perform file or terminal operations or substitute another project." : ""].filter(Boolean).join("\n"),
      );

      const run: ActiveRun = {
        sessionId: session.sessionId,
        acp: acpClient,
        cancelled: false,
        pendingInputs: [],
        pendingHostTools: new Map(),
        nativeToolSteps: new Map(),
        cancelController: controller,
        delegatedHostTools: Boolean(hostWorker),
      };
      active = run;

      const bindHostTurn = (worker: HostBridgeWorker) => {
        const identity = { runId, conversationId, sessionId: session.sessionId, bindingId: randomUUID() };
        const close = this.hostTools.bind(
          identity,
          workspace,
          advertisedHostTools,
          (invocation, signal) => new Promise<HostToolOutcome>((resolve, reject) => {
            if (signal.aborted || run.cancelled || response.destroyed || response.writableEnded) {
              reject(new Error("Cursor turn cancelled or closed."));
              return;
            }
            const onAbort = () => {
              run.pendingHostTools.delete(invocation.callId);
              reject(new Error("Cursor turn cancelled."));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            run.pendingHostTools.set(invocation.callId, {
              resolve: (outcome) => {
                signal.removeEventListener("abort", onAbort);
                resolve(outcome);
              },
              reject: (error) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
              },
            });
            this.writeNdjson(response, {
              hostToolRequest: {
                callId: invocation.callId,
                tool: invocation.tool,
                args: invocation.args,
              },
            });
          }),
          controller.signal,
        );
        worker.turnBinding = identity;
        return () => {
          close();
          if (worker.turnBinding === identity) worker.turnBinding = undefined;
        };
      };

      this.activeRuns.set(runId, run);
      response.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      });
      response.flushHeaders();

      const modelMetadata = isRecord(first.modelMetadata) ? first.modelMetadata : { id: model.id, name: model.name };
      let projectedMessageCount = snapshot.messages.length +
        (containsCurrentUserMessage(snapshot, currentText) ? 1 : 2);
      let nextRunRequest = runRequest;
      let nextPrompt: string | ContentBlock[] = images.length ? buildPromptBlocks(promptText, images) : promptText;
      let promptCount = 0;
      const completedNativeMessages: { role: "user" | "assistant"; text: string; imageCount?: number }[] = [];

      try {
        while (!run.cancelled && promptCount < 5) {
          controller.signal.throwIfAborted();
          const closeHostBinding = hostWorker ? bindHostTurn(hostWorker) : undefined;
          let result;
          try {
            result = await this.streamPrompt(
              acpClient, run, nextPrompt, nextRunRequest, modelMetadata, Date.now(), response, Boolean(hostWorker),
            );
          } finally {
            closeHostBinding?.();
          }
          promptCount += 1;
          completedNativeMessages.push(
            { role: "user", text: getUserText(nextRunRequest), imageCount: promptCount === 1 ? images.length : 0 },
            { role: "assistant", text: result.assistantText },
          );
          projectedMessageCount += promptCount > 1 ? 2 : 0;

          if (result.stopReason === "cancelled") this.cancelRun(run);
          if (run.cancelled || response.destroyed) break;
          await delay(IDLE_INPUT_WINDOW_MS);
          const followup = run.pendingInputs.shift();
          if (!followup) break;

          nextRunRequest = {
            ...runRequest,
            action: { userMessageAction: { userMessage: followup.userMessage } },
          };
          nextPrompt = followup.text;
        }

        if (!run.cancelled && !response.destroyed) {
          if (!acpClient.isRunning(acpGeneration)) throw new Error("acp_exited: Antigravity ACP disconnected. Retry this turn.");
          const record: CursorAcpSessionRecord = {
            composerId: conversationId,
            sessionId: session.sessionId,
            cwd,
            workspaceIdentity: workspaceIdentity(workspace),
            modelId: selection.model,
            lastVisibleMessageCount: projectedMessageCount,
            lastAgentMessageCount: snapshot.agentMessages.length,
            updatedAt: Date.now(),
            ...(nativeHistory ? nativeHistoryCursor(nativeHistory, completedNativeMessages) : {}),
          };
          await this.sessions.set(record);
          this.writeNdjson(response, { done: true });
          response.end();
        }
      } catch (error) {
        const message = acpClient.isRunning(acpGeneration)
          ? safeError(error) : "acp_exited: Antigravity ACP disconnected. Retry this turn.";
        if (!run.cancelled) this.hostDiagnostic("turn", "acp_turn_failed", { conversationId, sessionId: session.sessionId, acpGeneration });
        if (!run.cancelled && !response.destroyed && !response.writableEnded) {
          this.writeNdjson(response, { error: message });
          response.end();
        }
      } finally {
        controller.abort();
        for (const pending of run.pendingHostTools.values()) {
          pending.reject(new Error("Cursor turn ended."));
        }
        run.pendingHostTools.clear();
        this.activeRuns.delete(runId);
        if (run.cancelled && !response.destroyed && !response.writableEnded) response.end();
      }
    } finally {
      response.off("close", streamClosed);
      unsubscribeExit?.();
      if (hostWorker) {
        if (controller.signal.aborted && response.destroyed && !response.writableEnded) hostWorker.acp.dispose();
        this.hostAgents.release(hostWorker);
      }
    }
  }

  private async warmHostSession(worker: HostBridgeWorker, sessionId: string, signal: AbortSignal): Promise<boolean> {
    const { acp, conversationId } = worker;
    const acpGeneration = acp.getGeneration();
    const diagnostic = { conversationId, sessionId, acpGeneration };
    if (worker.warmedSessions.get(sessionId) === acpGeneration) return true;
    // agy 1.5.x starts agent.md MCP servers on the first prompt. Eager tools
    // enter the model's tool list only on the following prompt.
    try {
      const warmup = await acp.prompt(sessionId, "Session initialized. Reply with OK.");
      if (warmup.stopReason !== "end_turn" || !acp.isRunning(acpGeneration) || signal.aborted) {
        throw new Error("ACP warmup did not complete.");
      }
    } catch {
      this.hostDiagnostic("mcp", "mcp_warmup_failed", diagnostic);
      throw new Error("mcp_warmup_failed: The Cursor MCP initialization prompt did not complete. Retry this turn.");
    }
    if (worker.mcpGeneration !== acpGeneration) {
      this.hostDiagnostic("mcp", "mcp_start_failed", diagnostic);
      return false;
    }
    worker.warmedSessions.set(sessionId, acpGeneration);
    this.hostDiagnostic("mcp", "mcp_warmed", diagnostic);
    return true;
  }

  private async ensureSession(
    acpClient: AntigravityAcpProcess,
    composerId: string,
    workspace: SessionWorkspace,
    stored: CursorAcpSessionRecord | undefined,
    signal: AbortSignal,
    loadedSessionId?: string,
  ): Promise<{ sessionId: string; isNew: boolean }> {
    const { cwd, roots } = workspace;
    signal.throwIfAborted();
    if (stored) {
      if (loadedSessionId === stored.sessionId) return { sessionId: stored.sessionId, isNew: false };
      try {
        await acpClient.loadSession(stored.sessionId, cwd, roots);
        return { sessionId: stored.sessionId, isNew: false };
      } catch (error) {
        signal.throwIfAborted();
        this.hostDiagnostic("acp", "acp_session_restore_failed", {
          conversationId: composerId, sessionId: stored.sessionId, acpGeneration: acpClient.getGeneration(),
        });
        await this.sessions.delete(composerId);
      }
    }
    signal.throwIfAborted();
    const created = await acpClient.createSession(cwd, roots);
    return { sessionId: created.sessionId, isNew: true };
  }

  private async streamPrompt(
    acpClient: AntigravityAcpProcess,
    active: ActiveRun,
    prompt: string | ContentBlock[],
    runRequest: Record<string, any>,
    modelMetadata: Record<string, any>,
    startedAt: number,
    response: ServerResponse,
    delegatedHostTools: boolean,
  ): Promise<{ stopReason: string; assistantText: string }> {
    const { sessionId } = active;
    const queue = new AsyncQueue<import("@agentclientprotocol/sdk").SessionUpdate>();
    const unsubscribe = acpClient.onSessionUpdate((notification) => {
      if (notification.sessionId === sessionId) queue.push(notification.update);
    });
    const promptPromise = acpClient.prompt(sessionId, prompt).catch(error => {
      if (Array.isArray(prompt)) throw new Error("Antigravity 未能处理这次图片请求，请检查图片格式或切换模型后重试。");
      throw error;
    });
    void promptPromise.then(
      () => queue.close(),
      (error) => queue.fail(error),
    );

    const assistantText: string[] = [];
    const toolSteps = new Map<string, Record<string, any>>();
    const toolCalls = new Map<string, Record<string, any>>();
    active.nativeToolSteps.clear();

    try {
      for await (const update of queue) {
        const raw = update as unknown as Record<string, any>;
        if (raw.sessionUpdate === "agent_message_chunk" &&
            raw.content?.type === "text" && typeof raw.content.text === "string") {
          assistantText.push(raw.content.text);
        }
        if (raw.sessionUpdate === "tool_call" && typeof raw.toolCallId === "string") {
          toolCalls.set(raw.toolCallId, raw);
        }
        const previous = typeof raw.toolCallId === "string" ? toolCalls.get(raw.toolCallId) : undefined;
        const normalized = raw.sessionUpdate === "tool_call_update" && previous
          ? { ...previous, ...raw }
          : raw;
        if (raw.sessionUpdate === "tool_call_update" && typeof raw.toolCallId === "string") {
          toolCalls.set(raw.toolCallId, normalized);
        }
        // When Cursor natively renders tool cards for delegated cursor_host tools,
        // suppress the duplicate synthetic MCP card emitted by ACP.
        if (delegatedHostTools && isDelegatedHostToolUpdate(normalized)) {
          continue;
        }
        for (const adapted of adaptSessionUpdate(normalized as unknown as import("@agentclientprotocol/sdk").SessionUpdate)) {
          if (adapted.message) this.writeNdjson(response, { message: adapted.message });
          if (adapted.toolCallId && adapted.toolStep) {
            toolSteps.set(adapted.toolCallId, adapted.toolStep);
          }
        }
      }

      const result = await promptPromise;
      const combinedSteps = [...active.nativeToolSteps.values(), ...toolSteps.values()];
      active.nativeToolSteps.clear();
      const checkpoint = buildCheckpointData({
        runRequest,
        modelMetadata,
        assistantText: assistantText.join(""),
        toolSteps: combinedSteps,
        startedAt,
        stopReason: result.stopReason,
      });
      if (!response.destroyed && !response.writableEnded) {
        this.writeNdjson(response, { checkpoint });
      }
      return { stopReason: result.stopReason, assistantText: checkpoint.steps.at(-1)?.assistantMessage?.text ?? "" };
    } finally {
      unsubscribe();
    }
  }

  private cancelRun(run: ActiveRun): void {
    if (run.cancelled) return;
    run.cancelled = true;
    run.cancelController.abort();
    for (const pending of run.pendingHostTools.values()) pending.reject(new Error("Cursor turn cancelled."));
    run.pendingHostTools.clear();
    // Invalidate the old MCP subprocess credential before any later turn can bind.
    if (run.delegatedHostTools) run.acp.dispose();
    else void run.acp.cancel(run.sessionId).catch(() => undefined);
  }

  private acceptHostToolResult(runId: string, body: Record<string, any>): boolean {
    const active = this.activeRuns.get(runId);
    const callId = typeof body.callId === "string" ? body.callId : "";
    if (!active || active.cancelController.signal.aborted || !callId) return false;
    const pending = active.pendingHostTools.get(callId);
    if (!pending) return false;
    active.pendingHostTools.delete(callId);
    if (isRecord(body.toolStep)) {
      active.nativeToolSteps.set(callId, body.toolStep);
    }
    pending.resolve({
      ok: body.ok === true,
      text: typeof body.text === "string" ? body.text : undefined,
      result: isRecord(body.result) ? body.result : undefined,
      error: typeof body.error === "string" ? body.error : undefined,
      rejected: body.rejected === true,
      toolStep: isRecord(body.toolStep) ? body.toolStep : undefined,
    });
    return true;
  }

  private acceptInput(runId: string, message: unknown): void {
    const active = this.activeRuns.get(runId);
    if (!active || active.cancelled || !isRecord(message)) return;
    const envelope = isRecord(message.message) ? message.message : undefined;
    const action = isRecord(message.conversationAction)
      ? message.conversationAction
      : isRecord(envelope?.conversationAction) ? envelope.conversationAction
      : envelope?.case === "conversationAction" && isRecord(envelope.value) ? envelope.value
      : message.case === "conversationAction" && isRecord(message.value) ? message.value
      : undefined;
    if (!action) return;
    const normalizedAction = action.case === "userMessageAction" && isRecord(action.value)
      ? action.value
      : action;
    const userAction = normalizedAction.userMessageAction ?? normalizedAction.user_message_action ?? normalizedAction;
    const userMessage = isRecord(userAction?.userMessage)
      ? userAction.userMessage
      : isRecord(userAction?.user_message) ? userAction.user_message : undefined;
    const context = userMessage?.selectedContext ?? userMessage?.selected_context;
    if ((context?.selectedImages ?? context?.selected_images)?.length) {
      throw new Error("请等待当前回复完成后，再单独发送图片附件。");
    }
    const text = typeof userMessage?.text === "string" ? userMessage.text.trim() : "";
    if (userMessage && text) active.pendingInputs.push({ userMessage, text });
  }

  private writeNdjson(response: ServerResponse, value: unknown): void {
    if (!response.destroyed && !response.writableEnded) {
      response.write(JSON.stringify(value) + "\n");
    }
  }

  private sendJson(response: ServerResponse, status: number, value: unknown): void {
    if (response.destroyed || response.writableEnded) return;
    const body = JSON.stringify(value);
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(body);
  }
}

function defaultWorkspaceDirectory(): string {
  const candidates = [process.env.INIT_CWD, process.cwd()];
  for (const candidate of candidates) {
    if (candidate && path.isAbsolute(candidate) &&
        !isCursorResources(candidate)) {
      return candidate;
    }
  }
  return homedir();
}

function emptySnapshot(composerId: string): CursorConversationSnapshot {
  return {
    composerId,
    messages: [],
    agentMessages: [],
    workspaceUris: [],
    missingMessages: 0,
    missingAgentBlobs: 0,
    agentBlobCount: 0,
  };
}

function containsCurrentUserMessage(snapshot: CursorConversationSnapshot, currentText: string): boolean {
  if (!currentText) return false;
  return snapshot.messages.some((message) =>
    message.role === "user" && normalize(message.text) === normalize(currentText),
  );
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[REDACTED]")
    .replace(/\bBearer\s+[^\s]+/gi, "Bearer [REDACTED]")
    .slice(0, 800);
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isDelegatedHostToolUpdate(update: Record<string, any>): boolean {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return false;
  const candidates = [update.name, update.title].filter((item): item is string => typeof item === "string" && item.length > 0);
  return candidates.some((candidate) => {
    if (candidate.includes(`mcp_${HOST_BRIDGE_MCP_SERVER_NAME}_`) || candidate.includes(`${HOST_BRIDGE_MCP_SERVER_NAME}/`)) {
      return true;
    }
    return HOST_TOOL_NAMES.some((tool) => candidate === tool);
  });
}

function resolveDefaultMcpScriptPath(): string {
  const candidates: string[] = [];
  try {
    if (typeof __dirname === "string") {
      candidates.push(path.join(__dirname, "host-tool-mcp.mjs"));
    }
  } catch { /* ESM execution without __dirname */ }
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(dir, "../acp/hostToolMcpServer.mjs"));
    candidates.push(path.resolve(dir, "../../dist/host-tool-mcp.mjs"));
  } catch { /* CJS bundle without import.meta.url */ }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0] ?? path.resolve("dist", "host-tool-mcp.mjs");
}
