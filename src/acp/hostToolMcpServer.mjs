import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";

// Pure protocol-forwarding stdio MCP server for Antigravity ACP.
// This process never reads/writes project files or runs shell commands directly;
// every tool call is forwarded over authenticated localhost HTTP to the active
// AntigravityGateway binding, which delegates execution to Cursor's native
// resourceAccessor executors and native approval lifecycle.

let fileConfig = {};
const configPath = process.argv[2];
if (configPath) {
  try {
    fileConfig = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    fileConfig = {};
  }
}

const endpoint = fileConfig.endpoint || process.env.ANTIGRAVITY_HOST_TOOL_ENDPOINT || "";
const token = fileConfig.token || process.env.ANTIGRAVITY_HOST_TOOL_TOKEN || "";
const turnScoped = fileConfig.turnScoped === true;
const rawTools = Array.isArray(fileConfig.tools)
  ? fileConfig.tools
  : (process.env.ANTIGRAVITY_HOST_TOOLS || "").split(",");
const enabledSet = new Set(
  rawTools
    .map((item) => String(item).trim())
    .filter(Boolean),
);

const ALL_TOOLS = [
  {
    name: "read_file",
    description:
      "Read a text file through Cursor's native editor/filesystem reader (reads unsaved editor buffers and enforces .cursorignore).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or workspace-relative file path." },
        offset: { type: "integer", minimum: 1, description: "Optional 1-based starting line number." },
        limit: { type: "integer", minimum: 1, description: "Optional maximum number of lines to read." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description:
      "Create or overwrite a file through Cursor's native write executor (subject to Cursor native approval and Diff/Undo tracking).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or workspace-relative file path." },
        content: { type: "string", description: "Full text content to write to the file." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_file",
    description:
      "Edit an existing file by replacing an exact target string through Cursor's native read/write executors (subject to Cursor native approval and Diff/Undo).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or workspace-relative file path." },
        old_string: { type: "string", description: "Exact existing text to replace." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match." },
      },
      required: ["path", "old_string", "new_string"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_file",
    description:
      "Delete a file through Cursor's native delete executor (subject to Cursor native delete approval).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or workspace-relative file path to delete." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "run_terminal_command",
    description:
      "Execute a shell command through Cursor's native terminal executor (subject to Cursor native command approval and allowlist).",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute." },
        working_directory: { type: "string", description: "Optional workspace directory to run the command in." },
        timeout_ms: { type: "integer", minimum: 1000, maximum: 600000, description: "Optional timeout in milliseconds." },
        description: { type: "string", description: "Short description of why the command is being run." },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "grep_search",
    description:
      "Search file contents across the workspace using Cursor's native grep executor.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression pattern to search for." },
        path: { type: "string", description: "Optional file or directory path within the workspace." },
        glob: { type: "string", description: "Optional glob filter (e.g. '*.ts')." },
        output_mode: {
          type: "string",
          enum: ["content", "files_with_matches", "count"],
          description: "Output format: matching lines, file paths, or counts.",
        },
        case_insensitive: { type: "boolean", description: "Whether to ignore case." },
        head_limit: { type: "integer", minimum: 1, maximum: 500, description: "Optional max results to return." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: "list_directory",
    description:
      "List files and subdirectories using Cursor's native directory listing executor.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional directory path within the workspace (defaults to workspace root)." },
        ignore: {
          type: "array",
          items: { type: "string" },
          description: "Optional glob patterns to ignore.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_lints",
    description:
      "Read IDE lint/compiler diagnostics for a file through Cursor's native diagnostics executor.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or workspace-relative file path." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

const exposedTools = ALL_TOOLS.filter((tool) => enabledSet.has(tool.name));
const exposedNames = new Set(exposedTools.map((tool) => tool.name));

function reply(id, payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n");
}

async function workerRequest(suffix = "", options = {}) {
  return fetch(endpoint + suffix, {
    ...options,
    headers: { ...options.headers, authorization: "Bearer " + token },
    signal: AbortSignal.timeout(options.method === "POST" && suffix === "" ? 600_000 : 10_000),
  });
}

async function handleToolCall(name, args) {
  if (!exposedNames.has(name)) {
    return { isError: true, content: [{ type: "text", text: `Host tool "${name}" is not enabled for this Cursor session.` }] };
  }
  if (!endpoint || !token) {
    return { isError: true, content: [{ type: "text", text: "Cursor host tool bridge endpoint is not configured." }] };
  }
  try {
    const headers = { "content-type": "application/json" };
    if (turnScoped) {
      const active = await workerRequest();
      const { bindingId } = await active.json().catch(() => ({}));
      if (!active.ok || !bindingId) {
        return { isError: true, content: [{ type: "text", text: "binding_expired: No active Cursor turn." }] };
      }
      headers["x-antigravity-turn-binding"] = bindingId;
    }
    const response = await workerRequest("", {
      method: "POST",
      headers,
      body: JSON.stringify({ tool: name, args: args && typeof args === "object" ? args : {} }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok !== true) {
      const text = typeof body.error === "string" && body.error
        ? body.error
        : `Cursor host tool "${name}" failed (HTTP ${response.status}).`;
      return { isError: true, content: [{ type: "text", text }] };
    }
    const text = typeof body.text === "string"
      ? body.text
      : JSON.stringify(body.result ?? {});
    return { content: [{ type: "text", text }] };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: `Cursor host tool call failed: ${text}` }] };
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    continue;
  }
  if (!req || req.id === undefined) continue;

  switch (req.method) {
    case "initialize":
      reply(req.id, {
        result: {
          protocolVersion: req.params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "cursor-host-bridge", version: "1.4.1" },
        },
      });
      break;
    case "ping":
      reply(req.id, { result: {} });
      break;
    case "tools/list":
      if (turnScoped) {
        const ready = await workerRequest("/ready", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tools: [...exposedNames] }),
        }).catch(() => undefined);
        if (!ready?.ok) {
          reply(req.id, { error: { code: -32603, message: "mcp_start_failed: Cursor host tool bridge could not register its tools." } });
          break;
        }
      }
      reply(req.id, { result: { tools: exposedTools } });
      break;
    case "tools/call": {
      const name = typeof req.params?.name === "string" ? req.params.name : "";
      const args = req.params?.arguments;
      void handleToolCall(name, args).then((result) => reply(req.id, { result }));
      break;
    }
    default:
      reply(req.id, { error: { code: -32601, message: "Method not found" } });
      break;
  }
}
