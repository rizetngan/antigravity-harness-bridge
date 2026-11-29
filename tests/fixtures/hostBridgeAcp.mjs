import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";

const restricted = process.argv.includes("cursor-host-bridge");
const marker = name => existsSync(path.join(workspace, name));
let workspace;
let restored = false;
let mcp;
let rpcId = 0;
const requests = new Map();

function write(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function connectMcp() {
  if (mcp) return;
  const agent = readFileSync(".agents/agents/cursor-host-bridge/agent.md", "utf8");
  const declaration = JSON.parse(agent.split("\n").find(line => line.startsWith('  - {"name":')).slice(4));
  mcp = spawn(declaration.command, declaration.args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  createInterface({ input: mcp.stdout }).on("line", line => {
    const { id, result, error } = JSON.parse(line);
    const pending = requests.get(id);
    requests.delete(id);
    if (error) pending?.reject(new Error(error.message));
    else pending?.resolve(result);
  });
}

function requestMcp(method, params = {}) {
  const id = ++rpcId;
  return new Promise((resolve, reject) => {
    requests.set(id, { resolve, reject });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function handle(method, params) {
  switch (method) {
    case "initialize":
      if (process.argv.includes("--test-exit-during-initialize")) process.exit(22);
      return { protocolVersion: 1 };
    case "session/new":
      restored = false;
      workspace = params.cwd;
      return restricted ? { sessionId: randomUUID() } : {
        sessionId: "catalogue-session",
        models: { availableModels: [{ modelId: "test-model", name: "Test Model" }] },
        configOptions: [{ id: "model", name: "Model", type: "select", options: [{ value: "test-model", name: "Test Model" }], currentValue: "test-model" }],
      };
    case "session/load":
      workspace = params.cwd;
      if (marker("fail-restore")) throw new Error("mocked load failure");
      restored = true;
      return {};
    case "session/set_config_option": return {};
    case "session/close": return {};
    case "session/prompt": {
      const text = params.prompt[0].text;
      if (restricted && text === "Session initialized. Reply with OK.") {
        if (marker("fail-warmup")) throw new Error("mocked warmup failure");
        if (!marker("fail-mcp") && !(restored && marker("fail-mcp-on-load"))) {
          connectMcp();
          await requestMcp("initialize", { protocolVersion: "2024-11-05" });
          await requestMcp("tools/list");
        }
        return { stopReason: "end_turn" };
      }
      let answer = "chat response";
      if (restricted) {
        const tool = await requestMcp("tools/call", { name: "read_file", arguments: { path: "notes.txt" } });
        answer = tool.content[0].text;
      }
      write({ method: "session/update", params: { sessionId: params.sessionId, update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer },
      } } });
      return { stopReason: "end_turn" };
    }
    default: throw new Error("Unexpected ACP method: " + method);
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  void handle(method, params).then(
    result => write({ id, result }),
    error => write({ id, error: { code: -32603, message: error.message } }),
  );
}
mcp?.kill();
