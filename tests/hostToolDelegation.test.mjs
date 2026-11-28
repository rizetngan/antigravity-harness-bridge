import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createServer } from "node:http";
import { HostToolDispatcher } from "../src/core/HostToolDispatcher.ts";
import { buildHostBridgeAgentMarkdown, HOST_BRIDGE_AGENT_NAME, HOST_BRIDGE_MCP_SERVER_NAME } from "../src/acp/HostAgentPool.ts";
import { sessionWorkspace } from "../src/gateway/workspacePolicy.ts";
import { patchSource } from "../src/cursor/compat.ts";

test("HostToolDispatcher enforces workspace roots for read, new-file write, terminal cwd, and rejects escapes", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-dispatcher-")));
  const outside = await realpath(await mkdtemp(path.join(tmpdir(), "ag-outside-")));
  try {
    await writeFile(path.join(root, "existing.txt"), "hello", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "secret", "utf8");
    const dirLink = process.platform === "win32" ? "junction" : "dir";
    await symlink(outside, path.join(root, "alias"), dirLink);
    await symlink(path.join(outside, "missing"), path.join(root, "dangling"), dirLink);
    const ws = await sessionWorkspace({ kind: "local", workspacePaths: [root] }, root);
    const dispatcher = new HostToolDispatcher();
    const seen = [];
    const close = dispatcher.bind(
      { runId: "r1", conversationId: "c1", sessionId: "s1", bindingId: "b1" },
      ws,
      ["read_file", "write_file", "run_terminal_command", "grep_search", "list_directory"],
      async (inv) => {
        seen.push(inv);
        return { ok: true, text: "ok" };
      },
    );
    try {
      await dispatcher.invoke("b1", "call-1", "read_file", { path: "existing.txt" });
      assert.equal(seen[0].args.path, path.join(root, "existing.txt"));

      await dispatcher.invoke("b1", "call-2", "write_file", { path: "sub/new.txt", content: "abc" });
      assert.equal(seen[1].args.path, path.join(root, "sub", "new.txt"));

      await dispatcher.invoke("b1", "call-3", "run_terminal_command", { command: "echo hi" });
      assert.equal(seen[2].args.workingDirectory, root);
      assert.equal(seen[2].args.timeout, 60_000);

      await dispatcher.invoke("b1", "call-3b", "run_terminal_command", { command: "echo fast", timeout_ms: 15_000 });
      assert.equal(seen[3].args.timeout, 15_000);

      await assert.rejects(
        () => dispatcher.invoke("b1", "call-4", "read_file", { path: path.join(outside, "secret.txt") }),
        /outside the originating Cursor workspace/,
      );
      await assert.rejects(
        () => dispatcher.invoke("b1", "call-5", "write_file", { path: path.join(outside, "escape.txt"), content: "x" }),
        /outside the originating Cursor workspace/,
      );
      await assert.rejects(
        () => dispatcher.invoke("b1", "write-alias", "write_file", { path: "dangling/escape.txt", content: "x" }),
        /workspace symlink/,
      );
      await assert.rejects(
        () => dispatcher.invoke("b1", "read-alias", "read_file", { path: "alias/secret.txt" }),
        /outside the originating Cursor workspace/,
      );
      await assert.rejects(
        () => dispatcher.invoke("b1", "call-1", "read_file", { path: "existing.txt" }),
        /duplicate/,
      );
      await assert.rejects(
        () => dispatcher.invoke("b1", "call-6", "delete_file", { path: "existing.txt" }),
        /not enabled/,
      );
    } finally {
      close();
    }
    await assert.rejects(
      () => dispatcher.invoke("b1", "call-7", "read_file", { path: "existing.txt" }),
      /No active Cursor turn/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("HostToolDispatcher isolates concurrent sessions and discards late cancelled results", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ag-isolation-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const roots = [path.join(root, "a"), path.join(root, "b")];
  const scopes = await Promise.all(roots.map(async folder => {
    await mkdir(folder);
    await writeFile(path.join(folder, "notes.txt"), "DISK");
    return sessionWorkspace({kind:"local",workspacePaths:[folder]}, root);
  }));
  const dispatcher = new HostToolDispatcher();
  const a = {runId:"r-a",conversationId:"c-a",sessionId:"s-a",bindingId:"b-a"};
  const b = {runId:"r-b",conversationId:"c-b",sessionId:"s-b",bindingId:"b-b"};
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(dispatcher.bind(a, scopes[0], ["read_file"], ({args}, signal) => {
    assert.equal(args.path, path.join(roots[0], "notes.txt"));
    started.resolve(signal);
    return finish.promise;
  }, controller.signal));
  t.after(dispatcher.bind(b, scopes[1], ["read_file"], async ({args}) => {
    assert.equal(args.path, path.join(roots[1], "notes.txt"));
    return {ok:false, rejected:true, error:"Denied by Cursor"};
  }));
  const unreachable = () => assert.fail("another turn acquired an existing binding");
  const c = {runId:"r-c",conversationId:"c-c",sessionId:"s-c",bindingId:"b-c"};
  assert.throws(() => dispatcher.bind({...c,conversationId:a.conversationId},scopes[0],["read_file"],unreachable),/already active/);
  assert.throws(() => dispatcher.bind({...c,sessionId:b.sessionId},scopes[0],["read_file"],unreachable),/already active/);
  const remote = await sessionWorkspace({kind:"remote"}, root);
  assert.throws(() => dispatcher.bind(c,remote,["read_file"],unreachable),/verified local/);

  const pending = dispatcher.invoke(a.bindingId,"call","read_file",{path:"notes.txt"});
  const signal = await started.promise;
  assert.deepEqual(await dispatcher.invoke(b.bindingId,"call","read_file",{path:"notes.txt"}),
    {ok:false,rejected:true,error:"Denied by Cursor"});
  controller.abort();
  assert.equal(signal.aborted,true);
  finish.resolve({ok:true,text:"late editor content"});
  await assert.rejects(pending,/cancelled or closed/);
  await assert.rejects(dispatcher.invoke(a.bindingId,"other","read_file",{path:"notes.txt"}),/no active cursor turn/i);
});

test("buildHostBridgeAgentMarkdown disables built-in ACP tools and declares eager bridge-only MCP", () => {
  const md = buildHostBridgeAgentMarkdown({
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    mcpScriptPath: "E:\\ext\\dist\\host-tool-mcp.mjs",
    configPath: "E:\\state\\host-tool-config.json",
    tools: ["read_file", "edit_file", "run_terminal_command"],
  });
  assert.match(md, new RegExp(`name: ${HOST_BRIDGE_AGENT_NAME}`));
  assert.match(md, /commandExecutionPolicy: off/);
  assert.match(md, /inheritMcp: false/);
  assert.match(md, /inheritCustomizations: false/);
  assert.match(md, new RegExp(`"name":"${HOST_BRIDGE_MCP_SERVER_NAME}"`));
  assert.match(md, /"read_file":\{"eager":true\}/);
  assert.match(md, /"edit_file":\{"eager":true\}/);
  assert.match(md, /"run_terminal_command":\{"eager":true\}/);
});

test("renderer executeBridgeTurn advertises native executors, runs native read/edit/shell/grep/ls, and preserves rejections", async () => {
  const renderer = await readFile(path.resolve("src/renderer/renderer.js"), "utf8");
  const startPayloads = [];
  const toolResults = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    if (req.url === "/mode") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ enabled: true, revision: 1 }));
      return;
    }
    if (req.url === "/catalog") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ enabled: true, revision: 1, models: [{ id: "gemini-4-flash", name: "Gemini 4 Flash", variants: [{ id: "gemini-4-flash", label: "", thinking: false, agentic: true }] }] }));
      return;
    }
    if (req.url.endsWith("/tool-result")) {
      toolResults.push(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true }));
      return;
    }
    if (req.url.endsWith("/cancel")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cancelled: true }));
      return;
    }
    if (req.url.endsWith("/start")) {
      startPayloads.push(body);
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-read", tool: "read_file", args: { path: "C:\\proj\\a.txt" } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-read-redacted", tool: "read_file", args: { path: "C:\\proj\\redacted.txt" } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-edit", tool: "edit_file", args: { path: "C:\\proj\\a.txt", old_string: "UNSAVED", new_string: "EDITED" } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-shell", tool: "run_terminal_command", args: { command: "echo hi", workingDirectory: "C:\\proj", timeout: 30_000 } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-shell-ok", tool: "run_terminal_command", args: { command: "echo ok", workingDirectory: "C:\\proj", timeout: 60 } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-grep", tool: "grep_search", args: { pattern: "EDITED", path: "C:\\proj", outputMode: "content" } } }) + "\n");
      res.write(JSON.stringify({ hostToolRequest: { callId: "tc-ls", tool: "list_directory", args: { path: "C:\\proj" } } }) + "\n");
      // Wait briefly for the tool results before finishing the stream.
      const deadline = Date.now() + 3000;
      while (toolResults.length < 7 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      res.write(JSON.stringify({ message: { interactionUpdate: { textDelta: { text: "All native tools done." } } } }) + "\n");
      res.write(JSON.stringify({ checkpoint: { userMessage: { text: "test", messageId: "m1" }, steps: [{ assistantMessage: { text: "All native tools done." } }], state: {}, mode: 0, modelName: "Gemini 4 Flash" } }) + "\n");
      res.write(JSON.stringify({ done: true }) + "\n");
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const context = vm.createContext({
      console,
      fetch,
      Headers,
      AbortController,
      AbortSignal,
      TextDecoder,
      Uint8Array,
      crypto,
      btoa,
      atob,
      setTimeout,
      clearTimeout,
      localStorage: { getItem: () => null, setItem: () => {} },
    });
    context.globalThis = context;
    vm.runInContext(renderer.replace("__ANTIGRAVITY_BRIDGE_CONFIG__", JSON.stringify({ url, token: "t" })), context);

    const makeType = (typeName) => ({
      fromJson: (v) => ({
        ...v,
        message: v.interactionUpdate
          ? { case: "interactionUpdate", value: v.interactionUpdate }
          : v.conversationCheckpointUpdate
            ? { case: "conversationCheckpointUpdate", value: v.conversationCheckpointUpdate }
            : { case: typeName, value: v },
        toBinary: () => new Uint8Array(Buffer.from(JSON.stringify(v))),
        toJson: () => v,
      }),
      fromBinary: (b) => ({ toJson: () => JSON.parse(Buffer.from(b).toString("utf8")) }),
    });
    context.__antigravityBridge.nativeType = (name) => makeType(name);

    const updates = [];
    const nativeCalls = [];
    const resMap = new Map([
      [{ name: "read-executor", symbol: Symbol.for("@anysphere/agent-exec/resource/read-executor") }, {
        execute: async (_ctx, req) => {
          nativeCalls.push(["read", req.path, req.toolCallId]);
          if (req.toolCallId === "tc-read-redacted") {
            return { result: { case: "success", value: { output: { case: "content", value: "PRIVATE" }, redacted: true } } };
          }
          return { result: { case: "success", value: { path: req.path, output: { case: "content", value: "UNSAVED_BUFFER_LINE" }, totalLines: 1, fileSize: 19 } } };
        },
      }],
      [{ name: "write-executor", symbol: Symbol.for("@anysphere/agent-exec/resource/write-executor") }, {
        execute: async (_ctx, req) => {
          nativeCalls.push(["write", req.path, req.fileText]);
          return { result: { case: "success", value: { path: req.path, fileContentAfterWrite: req.fileText } } };
        },
      }],
      [{ name: "shell-stream-executor", symbol: Symbol.for("@anysphere/agent-exec/resource/shell-stream-executor") }, {
        execute: async function* (_ctx, req) {
          nativeCalls.push(["shell", req.command, req.skipApproval, req.timeout]);
          if (req.toolCallId === "tc-shell-ok") {
            yield { event: { case: "stdout", value: { data: "CURSOR_NATIVE_SHELL\n" } } };
            yield { event: { case: "exit", value: { code: 0, cwd: req.workingDirectory, aborted: false } } };
            return;
          }
          yield { event: { case: "rejected", value: { reason: "User clicked Reject in Cursor" } } };
        },
      }],
      [{ name: "grep-executor", symbol: Symbol.for("@anysphere/agent-exec/resource/grep-executor") }, {
        execute: async (_ctx, req) => {
          nativeCalls.push(["grep", req.pattern]);
          return {
            result: { case: "success", value: {} },
            toJson: () => ({ success: { workspaceResults: { "C:\\proj": { content: { matches: [{ file: "a.txt", matches: [{ lineNumber: 1, content: "EDITED_BUFFER_LINE" }] }] } } } } }),
          };
        },
      }],
      [{ name: "ls-executor", symbol: Symbol.for("@anysphere/agent-exec/resource/ls-executor") }, {
        execute: async (_ctx, req) => {
          nativeCalls.push(["ls", req.path]);
          return {
            result: { case: "success", value: {} },
            toJson: () => ({ success: { directoryTreeRoot: { absPath: req.path, childrenDirs: [], childrenFiles: [{ name: "a.txt" }] } } }),
          };
        },
      }],
    ]);

    const wrapped = context.__antigravityBridge.wrapExecutionStrategy({ executeTurn: () => { throw new Error("should not call native fallback"); } });
    await wrapped.executeTurn({
      ctx: { signal: new AbortController().signal },
      conversationId: "conv-1",
      action: { userMessageAction: { userMessage: { text: "run tools", messageId: "m1", mode: 0 } } },
      conversationState: { turns: [] },
      runOptions: { requestedModel: { modelId: "antigravity/gemini-4-flash" } },
      modelDetails: { modelId: "antigravity/gemini-4-flash" },
      blobStore: { setBlob: async () => {}, getBlob: async () => new Uint8Array() },
      checkpointHandler: { handleCheckpoint: async () => {} },
      interactionListener: { sendUpdate: async (_ctx, update) => { updates.push(update); } },
      resourceAccessor: {
        agentHostSessionOptionsBase: { __agLocalExecution: true, workspacePaths: ["C:\\proj"] },
        entries: () => [...resMap.entries()],
        get: (key) => resMap.get(key),
      },
    });
    context.__antigravityBridge.stop();

    assert.deepEqual(
      startPayloads[0].hostCapabilities.nativeTools,
      ["read_file", "write_file", "edit_file", "run_terminal_command", "grep_search", "list_directory"],
    );
    const byId = Object.fromEntries(toolResults.map((item) => [item.callId, item]));
    assert.equal(byId["tc-read"].ok, true);
    assert.equal(byId["tc-read"].text, "UNSAVED_BUFFER_LINE");
    assert.equal(byId["tc-read-redacted"].ok, false);
    assert.doesNotMatch(JSON.stringify(byId["tc-read-redacted"]), /PRIVATE/);
    assert.equal(byId["tc-edit"].ok, true);
    assert.ok(nativeCalls.some((c) => c[0] === "write" && c[2] === "EDITED_BUFFER_LINE"));
    assert.equal(byId["tc-shell"].ok, false);
    assert.equal(byId["tc-shell"].rejected, true);
    assert.match(byId["tc-shell"].error, /User clicked Reject/);
    assert.ok(nativeCalls.some((c) => c[0] === "shell" && c[1] === "echo hi" && c[2] === false && c[3] === 30_000)); // skipApproval MUST be false, timeout in ms
    assert.equal(byId["tc-shell-ok"].ok, true);
    assert.match(byId["tc-shell-ok"].text, /Exit code: 0/);
    assert.match(byId["tc-shell-ok"].text, /CURSOR_NATIVE_SHELL/);
    assert.ok(nativeCalls.some((c) => c[0] === "shell" && c[1] === "echo ok" && c[2] === false && c[3] === 60_000)); // sub-1000 timeout safely defaults to 60_000 ms
    assert.equal(byId["tc-grep"].ok, true);
    assert.match(byId["tc-grep"].text, /EDITED_BUFFER_LINE/);
    assert.equal(byId["tc-ls"].ok, true);
    assert.match(byId["tc-ls"].text, /a\.txt/);
    assert.ok(updates.some((u) => u.toolCallStarted?.callId === "tc-read" && u.toolCallStarted.toolCall.readToolCall));
    assert.ok(updates.some((u) => u.toolCallStarted?.callId === "tc-edit" && u.toolCallStarted.toolCall.editToolCall));
    assert.ok(updates.some((u) => u.toolCallStarted?.callId === "tc-shell" && u.toolCallStarted.toolCall.shellToolCall));
    assert.ok(updates.some((u) => u.toolCallCompleted?.callId === "tc-shell" && u.toolCallCompleted.toolCall.shellToolCall.result.rejected));
  } finally {
    server.close();
  }
});

test("compat patchSource exposes optional native executor Args proto types when uniquely present", () => {
  const source = [
    'const A=m.makeMessageType("agent.v1.UserMessage",()=>[]);',
    'const B=m.makeMessageType("agent.v1.ConversationStep",()=>[]);',
    'const C=m.makeMessageType("agent.v1.ConversationTurnStructure",()=>[]);',
    'const D=m.makeMessageType("agent.v1.AgentServerMessage",()=>[]);',
    'const E=m.makeMessageType("agent.v1.ReadArgs",()=>[]);',
    'const F=m.makeMessageType("agent.v1.WriteArgs",()=>[]);',
    'const G=m.makeMessageType("agent.v1.ShellArgs",()=>[]);',
    'const H=m.makeMessageType("agent.v1.GrepArgs",()=>[]);',
    'const I=m.makeMessageType("agent.v1.LsArgs",()=>[]);',
    'function f(s,t){return g(s,t)}"promise-client.js"',
    'getAvailableDefaultModels(){return[...this._availableDefaultModels()]}',
    'this._executionStrategy=e?.executionStrategy??new X(this.agentClientService),',
  ].join("\n");
  const patched = patchSource(source, '/*__ANTIGRAVITY_BRIDGE_CONFIG__*/', { url: "http://127.0.0.1:1", token: "t" });
  for (const name of ["ReadArgs", "WriteArgs", "ShellArgs", "GrepArgs", "LsArgs"]) {
    assert.ok(patched.includes(`case "${name}":`), `Missing nativeType case for ${name}`);
  }
});
