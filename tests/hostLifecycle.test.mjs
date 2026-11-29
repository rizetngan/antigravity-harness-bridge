import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      const { code } = transformSync(readFileSync(new URL(url), "utf8"), { loader: "ts" });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return nextResolve(new URL("../scripts/vscode-mock.mjs", import.meta.url).href, context);
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".") || !specifier.endsWith(".js")) throw error;
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
  },
});

const { AntigravityAcpProcess } = await import("../src/acp/AntigravityAcpProcess.ts");
const { AntigravityGateway } = await import("../src/gateway/AntigravityGateway.ts");
const fixture = fileURLToPath(new URL("./fixtures/hostBridgeAcp.mjs", import.meta.url));
const mcpFile = fileURLToPath(new URL("../src/acp/hostToolMcpServer.mjs", import.meta.url));
const nativeTools = ["read_file", "edit_file", "run_terminal_command", "list_directory"];

function mockAgy(t, extra = []) {
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, "spawn", (command, args, options) =>
    command === process.execPath && args[0] === "acp"
      ? spawn(command, [fixture, ...args, ...extra], options)
      : spawn(command, args, options));
  const executable = process.env.AGY_PATH;
  process.env.AGY_PATH = process.execPath;
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.reset();
    syncBuiltinESMExports();
    if (executable === undefined) delete process.env.AGY_PATH;
    else process.env.AGY_PATH = executable;
  });
}

async function setup(t) {
  mockAgy(t);
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-host-lifecycle-")));
  const workspace = path.join(root, "workspace");
  await mkdir(workspace);
  await writeFile(path.join(workspace, "notes.txt"), "disk content");
  const diagnostics = [];
  const gateway = new AntigravityGateway({ appendLine(line) {
    if (line.startsWith("{")) diagnostics.push(JSON.parse(line));
  } }, path.join(root, "profile"), undefined, undefined, mcpFile, { directory: path.join(root, "gateway") });
  t.after(async () => {
    await gateway.stop().catch(() => undefined);
    gateway.dispose();
    await gateway.hostAgents.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  let config = await gateway.start(false, true);
  let nextRun = 0;

  async function request(route, body) {
    return fetch(config.url + route, {
      method: "POST",
      headers: { authorization: "Bearer " + config.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  }

  const history = { source: "native-turns", totalTurns: 0, entries: [] };
  async function begin(conversationId, overrides = {}) {
    const runId = "run-" + ++nextRun;
    const response = await request("/sessions/" + runId + "/start", {
      first: { runRequest: {
        conversationId,
        requestedModel: { modelId: "antigravity/test-model" },
        action: { userMessageAction: { userMessage: { text: "Read notes.txt", messageId: runId, mode: 1 } } },
      } },
      execution: { kind: "local", workspacePaths: [workspace] },
      history,
      hostCapabilities: { nativeTools },
      ...overrides,
    });
    return { response, runId };
  }

  async function finish({ response, runId }, { recordHistory = true, onTool } = {}) {
    assert.equal(response.status, 200, await (response.ok ? Promise.resolve("") : response.text()));
    const events = [];
    let remaining = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      remaining += chunk;
      const lines = remaining.split("\n");
      remaining = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        events.push(event);
        if (event.hostToolRequest) {
          const { callId, args, tool } = event.hostToolRequest;
          assert.equal(tool, "read_file");
          assert.equal(args.path, path.join(workspace, "notes.txt"));
          if (onTool) await onTool(callId, runId);
          else assert.equal((await request("/sessions/" + runId + "/tool-result", { callId, ok: true, text: "editor content" })).status, 200);
        }
      }
    }
    const checkpoint = events.find(event => event.checkpoint)?.checkpoint;
    if (recordHistory) {
      assert.ok(events.some(event => event.done), JSON.stringify(events));
      history.totalTurns += 1;
      history.entries.push(
        { role: "user", text: checkpoint.userMessage.text },
        { role: "assistant", text: checkpoint.steps.at(-1).assistantMessage.text },
      );
    }
    return events;
  }

  return {
    gateway, workspace, begin, finish, diagnostics, request,
    worker: id => gateway.hostAgents.byConversation.get(id),
    async restart() { await gateway.stop(); config = await gateway.start(false, true); },
  };
}

function killAcp(acp) {
  const exited = Promise.withResolvers();
  const unsubscribe = acp.onExit(exited.resolve);
  process.kill(acp.getProcessId(), "SIGKILL");
  return exited.promise.finally(unsubscribe);
}

test("ACP deduplicates concurrent starts, announces exit once and advances the generation on restart", { timeout: 10_000 }, async t => {
  mockAgy(t);
  const acp = new AntigravityAcpProcess({ register() {}, dispose() { disposals += 1; } });
  let disposals = 0;
  t.after(() => acp.dispose());
  const exits = [];
  t.after(acp.onExit(event => exits.push(event)));
  assert.equal(acp.getGeneration(), 0);
  const start = acp.start();
  assert.equal(start, acp.start());
  await start;
  assert.equal(acp.getGeneration(), 1);
  const firstExit = await killAcp(acp);
  assert.equal(firstExit.generation, 1);
  assert.equal(acp.isRunning(), false);
  await acp.start();
  assert.equal(acp.getGeneration(), 2);
  assert.equal(acp.isRunning(1), false);
  acp.dispose();
  assert.deepEqual(exits.map(event => event.generation), [1, 2]);
  assert.equal(exits[1].reason, "disposed");
  assert.equal(disposals, 2);
});

test("ACP reports an exit during initialization and leaves no reusable connection", { timeout: 10_000 }, async t => {
  mockAgy(t, ["--test-exit-during-initialize"]);
  const acp = new AntigravityAcpProcess();
  t.after(() => acp.dispose());
  const events = [];
  acp.onExit(event => events.push(event));
  await assert.rejects(acp.start());
  assert.equal(acp.isRunning(), false);
  await assert.rejects(acp.start());
  assert.deepEqual(events.map(event => event.generation), [1, 2]);
});

test("same conversation remounts real MCP stdio tools after stop/start and ACP exit; failed session restore creates a new session", { timeout: 20_000 }, async t => {
  const h = await setup(t);
  const id = "lifecycle-conversation";
  const run = async () => h.finish(await h.begin(id));
  const first = await run();
  assert.ok(first.some(event => event.hostToolRequest));
  const firstWorker = h.worker(id);
  const [session] = firstWorker.warmedSessions.keys();
  assert.equal(firstWorker.warmedSessions.get(session), 1);
  const oldSweepTimer = h.gateway.hostAgents.sweepTimer;
  await h.restart();
  assert.equal(h.gateway.hostAgents.sweepTimer, undefined);
  await run();
  const worker = h.worker(id);
  assert.notEqual(worker, firstWorker);
  assert.equal(worker.warmedSessions.get(session), 1);
  assert.notEqual(h.gateway.hostAgents.sweepTimer, oldSweepTimer);
  const oldToken = worker.bindingToken;
  await killAcp(worker.acp);
  assert.equal(worker.warmedSessions.size, 0);
  assert.equal(worker.mcpGeneration, undefined);
  await run();
  assert.equal(h.worker(id), worker);
  assert.notEqual(worker.bindingToken, oldToken);
  assert.equal(worker.warmedSessions.get(session), 2);
  const oldBindingRequests = h.diagnostics.filter(item => item.reason === "tool_succeeded").map(item => item.bindingId);
  assert.equal(new Set(oldBindingRequests).size, 3);
  const stale = await fetch(h.gateway.config().url + "/internal/host-tool/" + worker.workerId, {
    headers: { authorization: "Bearer " + oldToken },
  });
  assert.equal(stale.status, 401);
  await killAcp(worker.acp);
  await writeFile(path.join(h.workspace, "fail-restore"), "");
  await run();
  const [replacement] = worker.warmedSessions.keys();
  assert.notEqual(replacement, session);
  assert.equal(worker.warmedSessions.get(replacement), 3);
  const saved = await h.gateway.sessions.get(id);
  assert.equal(saved.sessionId, replacement);
  assert.ok(h.diagnostics.some(item => item.reason === "acp_session_restore_failed"));
  assert.equal(h.diagnostics.filter(item => item.reason === "mcp_warmed").length, 4);
});

test("a restored legacy session with no MCP mount is replaced within the same turn", { timeout: 15_000 }, async t => {
  const h = await setup(t);
  const id = "legacy-mcp-launch-path";
  await h.finish(await h.begin(id));
  const initial = (await h.gateway.sessions.get(id)).sessionId;
  const worker = h.worker(id);
  await killAcp(worker.acp);
  await writeFile(path.join(h.workspace, "fail-mcp-on-load"), "");
  const events = await h.finish(await h.begin(id));
  const replacement = (await h.gateway.sessions.get(id)).sessionId;
  assert.notEqual(replacement, initial);
  assert.ok(events.some(event => event.hostToolRequest));
  assert.equal(worker.warmedSessions.has(initial), false);
  assert.equal(worker.warmedSessions.get(replacement), 2);
  assert.ok(h.diagnostics.some(event => event.reason === "mcp_start_failed"));
  assert.ok(h.diagnostics.some(event => event.reason === "acp_session_restore_failed"));
});

test("startup and warmup failures are reported separately, never cached and can retry", { timeout: 15_000 }, async t => {
  const h = await setup(t);
  const id = "warmup-retry";
  for (const [file, reason] of [["fail-mcp", "mcp_start_failed"], ["fail-warmup", "mcp_warmup_failed"]]) {
    await writeFile(path.join(h.workspace, file), "");
    const { response } = await h.begin(id);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, new RegExp(reason));
    assert.equal(h.worker(id).warmedSessions.size, 0);
    assert.ok(h.diagnostics.some(item => item.reason === reason));
    await rm(path.join(h.workspace, file));
  }
  await h.finish(await h.begin(id));
  assert.equal(h.worker(id).warmedSessions.size, 1);
});

test("competing tool signatures cannot replace an active worker, and cancelled bindings reject late results", { timeout: 15_000 }, async t => {
  const h = await setup(t);
  const id = "active-conversation";
  const turn = await h.begin(id);
  let retiredBinding;
  let configUrl;
  await h.finish(turn, {
    recordHistory: false,
    async onTool(callId) {
      const worker = h.worker(id);
      retiredBinding = worker.turnBinding.bindingId;
      configUrl = JSON.parse(await readFile(path.join(worker.bootstrapDir, "host-tool-config.json"), "utf8")).endpoint;
      if (process.platform !== "win32") assert.equal((await stat(path.join(worker.bootstrapDir, "host-tool-config.json"))).mode & 0o777, 0o600);
      assert.equal((await h.begin(id, { hostCapabilities: { nativeTools: ["read_file"] } })).response.status, 409);
      await assert.rejects(h.gateway.hostAgents.acquire(id, ["read_file"]), /already has an active/);
      assert.equal(h.worker(id), worker);
      assert.equal((await h.request("/sessions/" + turn.runId + "/cancel", {})).status, 200);
      assert.equal((await h.request("/sessions/" + turn.runId + "/tool-result", { callId, ok: true, text: "late" })).status, 404);
      assert.equal(h.gateway.hostTools.getBinding(retiredBinding), undefined);
    },
  });

  await h.finish(await h.begin(id), {
    async onTool(callId, runId) {
      const worker = h.worker(id);
      assert.notEqual(worker.turnBinding.bindingId, retiredBinding);
      const stale = await fetch(configUrl, {
        method: "POST",
        headers: {
          authorization: "Bearer " + worker.bindingToken,
          "content-type": "application/json",
          "x-antigravity-turn-binding": retiredBinding,
        },
        body: JSON.stringify({ tool: "read_file", args: { path: "notes.txt" } }),
      });
      assert.equal(stale.status, 409);
      assert.equal((await h.request("/sessions/" + runId + "/tool-result", { callId, ok: true, text: "editor content" })).status, 200);
    },
  });
});

test("gateway treats explicit native capability failures differently from legacy and remote turns", { timeout: 15_000 }, async t => {
  const h = await setup(t);
  const diagnostics = { providerPresent: true, isLocal: true, hasResourceAccessor: true, nativeTools: ["read_file"] };
  const blocked = await h.begin("explicit-native", { hostCapabilities: diagnostics });
  assert.equal(blocked.response.status, 500);
  assert.match((await blocked.response.json()).error, /native_executors_missing.*write_file\/edit_file.*run_terminal_command.*list_directory/);
  assert.equal(h.worker("explicit-native"), undefined);

  for (const [id, overrides] of [
    ["old-protocol", { hostCapabilities: undefined }],
    ["remote", { execution: { kind: "remote" }, hostCapabilities: { ...diagnostics, isLocal: false } }],
    ["empty-window", { execution: { kind: "none" }, hostCapabilities: { ...diagnostics, isLocal: false } }],
  ]) {
    const events = await h.finish(await h.begin(id, overrides));
    assert.equal(events.some(event => event.hostToolRequest), false);
    assert.equal(h.worker(id), undefined);
  }
});
