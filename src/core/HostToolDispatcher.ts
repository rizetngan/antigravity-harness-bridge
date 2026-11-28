import { promises as fs } from "node:fs";
import path from "node:path";
import { samePath } from "../platform.ts";
import { fullyQualifiedLocalPath, type SessionWorkspace } from "../gateway/workspacePolicy.ts";

export const HOST_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "delete_file",
  "run_terminal_command",
  "grep_search",
  "list_directory",
  "read_lints",
] as const;

export type HostToolName = (typeof HOST_TOOL_NAMES)[number];

export interface HostToolTurnIdentity {
  runId: string;
  conversationId: string;
  sessionId: string;
  bindingId: string;
}

export interface HostToolInvocation {
  callId: string;
  tool: HostToolName;
  args: Record<string, any>;
}

export interface HostToolOutcome {
  ok: boolean;
  text?: string;
  result?: Record<string, any>;
  error?: string;
  rejected?: boolean;
  toolStep?: Record<string, any>;
}

export type HostToolRunner = (
  invocation: Readonly<HostToolInvocation>,
  signal: AbortSignal,
) => Promise<HostToolOutcome>;

interface ActiveBinding {
  identity: Readonly<HostToolTurnIdentity>;
  roots: readonly string[];
  cwd: string;
  enabledTools: ReadonlySet<HostToolName>;
  runner: HostToolRunner;
  controller: AbortController;
  usedCallIds: Set<string>;
}

const VALID_TOOL_SET = new Set<string>(HOST_TOOL_NAMES);

export function isHostToolName(value: unknown): value is HostToolName {
  return typeof value === "string" && VALID_TOOL_SET.has(value);
}

export function normalizeHostTools(list: unknown): HostToolName[] {
  if (!Array.isArray(list)) return [];
  const unique: HostToolName[] = [];
  for (const item of list) {
    if (isHostToolName(item) && !unique.includes(item)) unique.push(item);
  }
  return unique;
}

function checkId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function insideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function validateRawPath(requested: string): void {
  if (
    typeof requested !== "string" ||
    !requested.trim() ||
    requested.includes("\0") ||
    (process.platform === "win32" && (/^[A-Za-z]:[^\\/]/.test(requested) || /^[\\/](?![\\/])/.test(requested))) ||
    (path.isAbsolute(requested) && !fullyQualifiedLocalPath(requested))
  ) {
    throw new Error("Invalid host file path.");
  }
}

async function resolveInsideRoots(
  roots: readonly string[],
  requested: string,
  options: { allowNonExistent?: boolean; expectType?: "file" | "dir" | "any" } = {},
): Promise<string> {
  validateRawPath(requested);
  const candidate = path.resolve(roots[0], requested);

  let resolved: string;
  try {
    const actual = await fs.realpath(candidate);
    const stat = await fs.stat(actual);
    if (options.expectType === "file" && !stat.isFile()) {
      throw new Error("Host tool requires a regular file.");
    }
    if (options.expectType === "dir" && !stat.isDirectory()) {
      throw new Error("Host tool requires a directory.");
    }
    resolved = actual;
  } catch (error) {
    if (!options.allowNonExistent || (error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
    // Walk up until an existing ancestor directory is found and verify it via realpath.
    const trailing: string[] = [];
    let current = candidate;
    let ancestorReal: string | undefined;
    for (let depth = 0; depth < 64; depth += 1) {
      const entry = await fs.lstat(current).catch((inner: NodeJS.ErrnoException) => {
        if (inner.code !== "ENOENT") throw inner;
      });
      if (entry?.isSymbolicLink()) throw new Error("Cannot resolve a workspace symlink.");
      const parent = path.dirname(current);
      trailing.unshift(path.basename(current));
      if (parent === current) break;
      try {
        ancestorReal = await fs.realpath(parent);
        if (!(await fs.stat(ancestorReal)).isDirectory()) {
          throw new Error("Parent path is not a directory.");
        }
        break;
      } catch (inner) {
        if ((inner as NodeJS.ErrnoException)?.code !== "ENOENT") throw inner;
        current = parent;
      }
    }
    if (!ancestorReal) throw new Error("Parent directory could not be resolved.");
    resolved = path.join(ancestorReal, ...trailing);
  }

  for (const root of roots) {
    const currentRoot = await fs.realpath(root).catch(() => undefined);
    if (currentRoot && samePath(root, currentRoot) && insideRoot(root, resolved)) {
      return resolved;
    }
  }
  throw new Error("Requested path is outside the originating Cursor workspace.");
}

async function sanitizeToolArgs(
  tool: HostToolName,
  rawArgs: Record<string, any>,
  roots: readonly string[],
  cwd: string,
): Promise<Record<string, any>> {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  switch (tool) {
    case "read_file": {
      const target = await resolveInsideRoots(roots, String(args.path ?? ""), { expectType: "file" });
      return {
        path: target,
        ...(Number.isInteger(args.offset) && args.offset > 0 ? { offset: args.offset } : {}),
        ...(Number.isInteger(args.limit) && args.limit > 0 ? { limit: args.limit } : {}),
      };
    }
    case "write_file": {
      if (typeof args.content !== "string") throw new Error("write_file requires string content.");
      const target = await resolveInsideRoots(roots, String(args.path ?? ""), {
        allowNonExistent: true,
        expectType: "file",
      });
      return { path: target, content: args.content };
    }
    case "edit_file": {
      if (typeof args.old_string !== "string" || typeof args.new_string !== "string") {
        throw new Error("edit_file requires string old_string and new_string.");
      }
      const target = await resolveInsideRoots(roots, String(args.path ?? ""), { expectType: "file" });
      return {
        path: target,
        old_string: args.old_string,
        new_string: args.new_string,
        replace_all: args.replace_all === true,
      };
    }
    case "delete_file": {
      const target = await resolveInsideRoots(roots, String(args.path ?? ""), { expectType: "file" });
      return { path: target };
    }
    case "run_terminal_command": {
      const command = typeof args.command === "string" ? args.command.trim() : "";
      if (!command) throw new Error("run_terminal_command requires a non-empty command.");
      const workingDirectory = typeof args.working_directory === "string" && args.working_directory.trim()
        ? await resolveInsideRoots(roots, args.working_directory.trim(), { expectType: "dir" })
        : cwd;
      // Cursor's ShellArgs.timeout is in milliseconds (default 30_000 ms in LocalShellStreamExecutor).
      const timeout = Number.isInteger(args.timeout_ms) && args.timeout_ms >= 1000 && args.timeout_ms <= 600_000
        ? args.timeout_ms
        : 60_000;
      return {
        command,
        workingDirectory,
        timeout,
        ...(typeof args.description === "string" && args.description.trim()
          ? { description: args.description.trim().slice(0, 200) }
          : {}),
      };
    }
    case "grep_search": {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      if (!pattern) throw new Error("grep_search requires a non-empty pattern.");
      const target = typeof args.path === "string" && args.path.trim()
        ? await resolveInsideRoots(roots, args.path.trim(), { expectType: "any" })
        : cwd;
      return {
        pattern,
        path: target,
        ...(typeof args.glob === "string" && args.glob.trim() ? { glob: args.glob.trim() } : {}),
        ...(typeof args.output_mode === "string" && ["content", "files_with_matches", "count"].includes(args.output_mode)
          ? { outputMode: args.output_mode }
          : { outputMode: "content" }),
        ...(args.case_insensitive === true ? { caseInsensitive: true } : {}),
        ...(Number.isInteger(args.head_limit) && args.head_limit > 0
          ? { headLimit: Math.min(args.head_limit, 500) }
          : { headLimit: 100 }),
      };
    }
    case "list_directory": {
      const target = typeof args.path === "string" && args.path.trim()
        ? await resolveInsideRoots(roots, args.path.trim(), { expectType: "dir" })
        : cwd;
      const ignore = Array.isArray(args.ignore)
        ? args.ignore.filter((item: unknown): item is string => typeof item === "string" && item.length > 0).slice(0, 50)
        : [];
      return { path: target, ...(ignore.length ? { ignore } : {}) };
    }
    case "read_lints": {
      const target = await resolveInsideRoots(roots, String(args.path ?? ""), { expectType: "file" });
      return { path: target };
    }
  }
}

export class HostToolDispatcher {
  private readonly byBinding = new Map<string, ActiveBinding>();
  private readonly byRun = new Map<string, ActiveBinding>();
  private readonly activeConversations = new Set<string>();
  private readonly activeSessions = new Set<string>();

  bind(
    identity: HostToolTurnIdentity,
    workspace: SessionWorkspace,
    enabledTools: readonly HostToolName[],
    runner: HostToolRunner,
    signal?: AbortSignal,
  ): () => void {
    if (![identity.runId, identity.conversationId, identity.sessionId, identity.bindingId].every(checkId)) {
      throw new Error("Invalid host tool turn identity.");
    }
    if (this.byBinding.has(identity.bindingId) || this.byRun.has(identity.runId) ||
        this.activeConversations.has(identity.conversationId) || this.activeSessions.has(identity.sessionId)) {
      throw new Error("Host tool turn binding is already active.");
    }
    if (
      workspace.kind !== "local" ||
      !workspace.toolsEnabled ||
      !workspace.roots.length ||
      !workspace.roots.every((root) => fullyQualifiedLocalPath(root)) ||
      !samePath(workspace.cwd, workspace.roots[0])
    ) {
      throw new Error("Host tool delegation requires a verified local workspace.");
    }
    if (!enabledTools.length) {
      throw new Error("Host tool delegation requires at least one native Cursor tool.");
    }
    if (signal?.aborted) {
      throw new Error("Host tool turn was cancelled before binding.");
    }

    const binding: ActiveBinding = {
      identity: Object.freeze({ ...identity }),
      roots: Object.freeze([...workspace.roots]),
      cwd: workspace.cwd,
      enabledTools: new Set(enabledTools),
      runner,
      controller: new AbortController(),
      usedCallIds: new Set(),
    };

    const close = () => {
      if (this.byBinding.get(binding.identity.bindingId) !== binding) return;
      this.byBinding.delete(binding.identity.bindingId);
      this.byRun.delete(binding.identity.runId);
      this.activeConversations.delete(binding.identity.conversationId);
      this.activeSessions.delete(binding.identity.sessionId);
      signal?.removeEventListener("abort", close);
      binding.controller.abort();
    };

    this.byBinding.set(identity.bindingId, binding);
    this.byRun.set(identity.runId, binding);
    this.activeConversations.add(identity.conversationId);
    this.activeSessions.add(identity.sessionId);
    signal?.addEventListener("abort", close, { once: true });
    return close;
  }

  getBinding(bindingId: string): Readonly<HostToolTurnIdentity> | undefined {
    return this.byBinding.get(bindingId)?.identity;
  }

  async invoke(
    bindingId: string,
    callId: string,
    tool: unknown,
    rawArgs: Record<string, any>,
  ): Promise<HostToolOutcome> {
    const binding = this.byBinding.get(bindingId);
    if (!binding || binding.controller.signal.aborted) {
      throw new Error("No active Cursor turn for this host tool binding.");
    }
    if (!checkId(callId) || binding.usedCallIds.has(callId)) {
      throw new Error("Invalid or duplicate host tool call ID.");
    }
    if (!isHostToolName(tool) || !binding.enabledTools.has(tool)) {
      throw new Error(`Native Cursor tool "${String(tool)}" is not enabled for this session.`);
    }
    binding.usedCallIds.add(callId);

    const checkActive = () => {
      if (this.byBinding.get(bindingId) !== binding || binding.controller.signal.aborted) {
        throw new Error("Cursor turn was cancelled or closed.");
      }
    };

    const sanitizedArgs = await sanitizeToolArgs(tool, rawArgs, binding.roots, binding.cwd);
    checkActive();

    const outcome = await binding.runner(
      Object.freeze({ callId, tool, args: Object.freeze(sanitizedArgs) }),
      binding.controller.signal,
    );
    checkActive();
    return outcome;
  }
}
