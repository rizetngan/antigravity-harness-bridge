import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AntigravityGateway } from "../src/gateway/AntigravityGateway.ts";
import { SessionStore } from "../src/session/SessionStore.ts";

// Live end-to-end verification of the real production AntigravityGateway +
// HostAgentPool (restricted agy acp --agent cursor-host-bridge) +
// dist/host-tool-mcp.mjs + HostToolDispatcher across:
// 1. Multi-tool roundtrip (dirty-buffer native read + native edit + native shell rejection)
// 2. Same-conversation tool recovery after Gateway stop/start and abrupt ACP exit.
// 3. Concurrent Project A / Project B isolation on the same shared Gateway.

const output = {
  appendLine: (value) => process.stdout.write("[gateway] " + value + "\n"),
  clear: () => undefined,
  show: () => undefined,
};

const temp = await realpath(await mkdtemp(path.join(tmpdir(), "ag-v130-live-")));
const projA = path.join(temp, "project-a");
const projB = path.join(temp, "project-b");
const storageA = path.join(temp, "profile");
await mkdir(projA, { recursive: true });
await mkdir(projB, { recursive: true });
await mkdir(storageA, { recursive: true });

const diskA = "DISK_A_" + randomUUID().replaceAll("-", "");
const editorA = "EDITOR_UNSAVED_A_" + randomUUID().replaceAll("-", "");
const diskB = "DISK_B_" + randomUUID().replaceAll("-", "");
const editorB = "EDITOR_UNSAVED_B_" + randomUUID().replaceAll("-", "");
await writeFile(path.join(projA, "notes.txt"), diskA, "utf8");
await writeFile(path.join(projB, "notes.txt"), diskB, "utf8");

const gateway = new AntigravityGateway(
  output,
  storageA,
  undefined,
  undefined,
  path.resolve("dist/host-tool-mcp.mjs"),
  {
    directory: path.join(temp, "gateway"),
    acpDirectories: {
      appData: "antigravity-cli",
      gemini: path.join(temp, "gemini"),
    },
  },
);

async function runTurn(config, { conversationId, model, prompt, cwd, nativeTools, onHostTool, history }) {
  const runId = randomUUID();
  const headers = { Authorization: "Bearer " + config.token, "Content-Type": "application/json" };
  const response = await fetch(config.url + "/sessions/" + runId + "/start", {
    method: "POST",
    headers,
    body: JSON.stringify({
      first: {
        runRequest: {
          conversationId,
          requestedModel: { modelId: "antigravity/" + model.id, parameters: [] },
          action: { userMessageAction: { userMessage: { text: prompt, messageId: "m-" + runId, mode: 1 } } },
          conversationState: { mode: 1, turns: [] },
        },
        modelMetadata: { id: model.id, name: model.name },
      },
      history: history ?? { source: "native-turns", totalTurns: 0, entries: [] },
      execution: { kind: "local", workspacePaths: [cwd] },
      hostCapabilities: { nativeTools },
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    const body = await response.json();
    throw new Error(body.error || `start HTTP failed: ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let text = "";
  let checkpoint;
  let done = false;
  const hostCalls = [];

  async function processLine(line) {
    if (!line.trim()) return;
    const item = JSON.parse(line);
    if (item.error) throw new Error(item.error);
    if (item.done) { done = true; return; }
    if (item.checkpoint) { checkpoint = item.checkpoint; return; }
    if (item.message?.interactionUpdate?.textDelta?.text) {
      text += item.message.interactionUpdate.textDelta.text;
    }
    if (item.hostToolRequest) {
      hostCalls.push(item.hostToolRequest);
      const outcome = await onHostTool(item.hostToolRequest);
      const post = await fetch(config.url + "/sessions/" + runId + "/tool-result", {
        method: "POST",
        headers,
        body: JSON.stringify({ callId: item.hostToolRequest.callId, ...outcome }),
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(post.ok, true, "tool-result should be accepted");
    }
  }

  for (;;) {
    const chunk = await reader.read();
    buffered += decoder.decode(chunk.value, { stream: !chunk.done });
    let nl;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      await processLine(line);
    }
    if (chunk.done) break;
  }
  if (buffered.trim()) await processLine(buffered);
  assert.equal(done, true, "turn should finish with done=true");
  assert.ok(checkpoint, "turn should emit a checkpoint");
  return { text, checkpoint, hostCalls };
}

try {
  let config = await gateway.start(false, true);
  const headers = { Authorization: "Bearer " + config.token };
  const catalogRes = await fetch(config.url + "/catalog", { headers });
  const catalog = await catalogRes.json();
  if (!catalogRes.ok) throw new Error(catalog.error || `Catalogue HTTP failed: ${catalogRes.status}`);
  const flash = catalog.models.find((m) => /flash|hydrogen/i.test(m.id)) || catalog.models[0];
  assert.ok(flash, "Need at least one available Antigravity model");
  console.log("SELECTED_MODEL:", flash.id, flash.name);

  // 1. Multi-tool live roundtrip: dirty-buffer read -> native edit -> rejected terminal command
  const editCalls = [];
  const shellCalls = [];
  const multiConversation = "conv-multi-" + randomUUID();
  const multiTools = ["read_file", "edit_file", "run_terminal_command", "list_directory"];
  const multi = await runTurn(config, {
    conversationId: multiConversation,
    model: flash,
    cwd: projA,
    nativeTools: multiTools,
    prompt: [
      "Perform these 3 exact steps using the cursor_host tools:",
      "1) Call read_file on notes.txt.",
      "2) Call edit_file on notes.txt to append ' + VERIFIED' right after the text you read.",
      "3) Call run_terminal_command with command 'echo test_cmd'.",
      "If any tool is rejected by the user in Cursor, stop retrying that tool and report the exact text read from notes.txt, whether edit_file succeeded, and that run_terminal_command was rejected.",
    ].join("\n"),
    onHostTool: async (req) => {
      if (req.tool === "read_file") {
        assert.equal(req.args.path, path.join(projA, "notes.txt"));
        return {
          ok: true,
          text: editorA,
          toolStep: { toolCall: { readToolCall: { args: { path: req.args.path }, result: { success: { path: req.args.path, content: editorA, isEmpty: false } } } } },
        };
      }
      if (req.tool === "edit_file") {
        editCalls.push(req.args);
        assert.equal(req.args.path, path.join(projA, "notes.txt"));
        return {
          ok: true,
          text: `Successfully updated ${req.args.path} via Cursor native write executor.`,
          toolStep: { toolCall: { editToolCall: { args: { path: req.args.path }, result: { success: { path: req.args.path, afterFullFileContent: editorA + " + VERIFIED" } } } } },
        };
      }
      if (req.tool === "run_terminal_command") {
        shellCalls.push(req.args);
        return {
          ok: false,
          rejected: true,
          error: "User rejected the terminal command in Cursor native approval.",
          toolStep: { toolCall: { shellToolCall: { args: { command: req.args.command, workingDirectory: req.args.workingDirectory, toolCallId: req.callId }, result: { rejected: { command: req.args.command, workingDirectory: req.args.workingDirectory, reason: "User rejected", isReadonly: false } } } } },
        };
      }
      return { ok: true, text: "notes.txt" };
    },
  });

  console.log("MULTI_HOST_CALLS:", multi.hostCalls.map((c) => c.tool));
  console.log("MULTI_STEPS:", multi.checkpoint.steps.map((s) => Object.keys(s.toolCall || s)));
  assert.ok(multi.hostCalls.some((c) => c.tool === "read_file"), "Expected read_file host call");
  assert.ok(editCalls.length >= 1, "Expected edit_file host call");
  assert.ok(shellCalls.length >= 1, "Expected run_terminal_command host call");
  assert.ok(multi.text.includes(editorA), "Reply must reflect unsaved editor sentinel A");
  assert.ok(!multi.text.includes(diskA), "Reply must NOT contain disk sentinel A (proves ACP built-in read was blocked)");

  const sessionDirectory = path.join(storageA, "acp-sessions");
  const beforeSwitch = await new SessionStore(sessionDirectory).get(multiConversation);
  assert.ok(beforeSwitch?.sessionId, "The first Antigravity turn must persist its ACP session");
  const cursorOnlyMarker = "CURSOR_TURN_" + randomUUID().replaceAll("-", "");
  const continued = await runTurn(config, {
    conversationId: multiConversation, model: flash, cwd: projA, nativeTools: multiTools,
    prompt: "Repeat the marker from the most recent imported Cursor reply. Do not call tools.",
    history: {
      source: "native-turns", totalTurns: 2, turnIndices: [1, 2],
      entries: [
        { role: "user", text: multi.checkpoint.userMessage.text.slice(0, 6000) },
        { role: "assistant", text: multi.checkpoint.steps.at(-1).assistantMessage.text.slice(0, 6000) },
        { role: "user", text: "Set the test marker." },
        { role: "assistant", text: cursorOnlyMarker },
      ],
    },
    onHostTool: () => assert.fail("Continuation must not use any tools"),
  });
  const afterSwitch = await new SessionStore(sessionDirectory).get(multiConversation);
  assert.equal(afterSwitch?.sessionId, beforeSwitch.sessionId, "Switching providers must keep the ACP session");
  assert.ok(continued.text.includes(cursorOnlyMarker), "The continued ACP turn must see the new Cursor-visible history");

  // Use the same Cursor-visible history across both recovery boundaries.
  const history = { source: "native-turns", totalTurns: 2, turnIndices: [1, 2], entries: [
    { role: "user", text: multi.checkpoint.userMessage.text.slice(0, 6000) },
    { role: "assistant", text: multi.checkpoint.steps.at(-1).assistantMessage.text.slice(0, 6000) },
    { role: "user", text: "Set the test marker." },
    { role: "assistant", text: cursorOnlyMarker },
  ] };
  function appendHistory(turn) {
    history.totalTurns += 1;
    history.turnIndices.push(history.totalTurns);
    history.entries.push(
      { role: "user", text: turn.checkpoint.userMessage.text.slice(0, 6000) },
      { role: "assistant", text: turn.checkpoint.steps.at(-1).assistantMessage.text.slice(0, 6000) },
    );
  }
  appendHistory(continued);

  async function checkRecovery(scenario) {
    const result = await runTurn(config, {
      conversationId: multiConversation, model: flash, cwd: projA, nativeTools: multiTools, history,
      prompt: "Call the cursor_host read_file tool now on notes.txt, then repeat its exact returned text. A current tool call is required even if you already know the file.",
      onHostTool: async ({ tool, args }) => {
        assert.equal(tool, "read_file");
        assert.equal(args.path, path.join(projA, "notes.txt"));
        return { ok: true, text: editorA };
      },
    });
    assert.ok(result.hostCalls.some(call => call.tool === "read_file"));
    assert.ok(result.text.includes(editorA));
    appendHistory(result);
    const worker = gateway.hostAgents.byConversation.get(multiConversation);
    const persisted = await new SessionStore(sessionDirectory).get(multiConversation);
    assert.equal(worker.warmedSessions.get(persisted.sessionId), worker.acp.getGeneration());
    console.log("LIVE_RECOVERY_PASS", JSON.stringify({
      scenario, conversationId: multiConversation.slice(0, 12), sessionId: persisted.sessionId.slice(0, 12),
      generation: worker.acp.getGeneration(), hostCalls: result.hostCalls.map(call => call.tool),
    }));
    return worker;
  }

  await gateway.stop();
  config = await gateway.start(false, true);
  const restartedWorker = await checkRecovery("service_stop_start");
  const generation = restartedWorker.acp.getGeneration();
  const pid = restartedWorker.acp.getProcessId();
  assert.ok(pid, "The live ACP child must have a PID");
  let unsubscribe;
  const exited = new Promise(resolve => { unsubscribe = restartedWorker.acp.onExit(resolve); });
  try {
    process.kill(pid, "SIGKILL");
    await Promise.race([exited, delay(10_000, undefined, { ref: false }).then(() => assert.fail("ACP did not exit"))]);
  } finally {
    unsubscribe();
  }
  assert.equal(restartedWorker.warmedSessions.size, 0);
  const recoveredWorker = await checkRecovery("acp_sigkill");
  assert.equal(recoveredWorker, restartedWorker);
  assert.equal(recoveredWorker.acp.getGeneration(), generation + 1);

  // 2. Concurrent Project A + Project B isolation on the SAME shared Gateway!
  const [resA, resB] = await Promise.all([
    runTurn(config, {
      conversationId: "conv-par-a-" + randomUUID(),
      model: flash,
      cwd: projA,
      nativeTools: ["read_file"],
      prompt: "Call read_file on notes.txt and reply with the exact text you read.",
      onHostTool: async (req) => {
        assert.equal(req.args.path, path.join(projA, "notes.txt"));
        return { ok: true, text: editorA };
      },
    }),
    runTurn(config, {
      conversationId: "conv-par-b-" + randomUUID(),
      model: flash,
      cwd: projB,
      nativeTools: ["read_file"],
      prompt: "Call read_file on notes.txt and reply with the exact text you read.",
      onHostTool: async (req) => {
        assert.equal(req.args.path, path.join(projB, "notes.txt"));
        return { ok: true, text: editorB };
      },
    }),
  ]);

  assert.ok(resA.text.includes(editorA) && !resA.text.includes(editorB) && !resA.text.includes(diskA), "Window A must only see editorA");
  assert.ok(resB.text.includes(editorB) && !resB.text.includes(editorA) && !resB.text.includes(diskB), "Window B must only see editorB");

  console.log("LIVE_GATEWAY_HOST_BRIDGE_PASS", JSON.stringify({
    model: flash.id,
    multiTools: multi.hostCalls.map((c) => c.tool),
    nativeStepsCount: multi.checkpoint.steps.length,
    concurrentIsolated: true,
    providerSwitchResumedSession: true,
  }));
} finally {
  await gateway.stop().catch(() => undefined);
  gateway.dispose();
  await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => undefined);
}
