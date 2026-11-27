import { promises as fs } from "node:fs";
import path from "node:path";
import { samePath } from "../platform.ts";
import { fullyQualifiedLocalPath, type SessionWorkspace } from "../gateway/workspacePolicy.ts";

// The bridge never owns a native executor. A host registers a capability for
// one live turn; upstream requests can only use that exact binding.
export interface HostTurnIdentity {
  runId: string;
  conversationId: string;
  sessionId: string;
}
export interface HostReadRequest extends HostTurnIdentity {
  toolCallId: string;
  path: string;
}
export interface HostReadCapability {
  authorize(request: Readonly<HostReadRequest>, signal: AbortSignal): Promise<boolean>;
  read(request: Readonly<HostReadRequest>, signal: AbortSignal): Promise<{content: string}>;
}
interface Binding {
  identity: Readonly<HostTurnIdentity>;
  roots: readonly string[];
  capability: HostReadCapability;
  controller: AbortController;
  used: Set<string>;
}
const checkId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 256;
function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
async function canonicalFile(roots: readonly string[], requested: string): Promise<string> {
  if (typeof requested !== "string" || !requested || requested.includes("\0") ||
      (process.platform === "win32" && (/^[A-Za-z]:[^\\/]/.test(requested) || /^[\\/](?![\\/])/.test(requested))) ||
      (path.isAbsolute(requested) && !fullyQualifiedLocalPath(requested))) {
    throw new Error("Invalid host file path.");
  }
  const target = path.resolve(roots[0], requested);
  // Resolve before authorization and again after authorization. This catches
  // existing symlink escapes and changed paths, not arbitrary filesystem races.
  const actual = await fs.realpath(target);
  if (!(await fs.stat(actual)).isFile()) throw new Error("Host read requires a regular file.");
  for (const root of roots) {
    const current = await fs.realpath(root).catch(() => undefined);
    if (current && samePath(root, current) && inside(root, actual)) return actual;
  }
  throw new Error("Host file access is outside the originating workspace.");
}
export class HostToolRouter {
  private readonly turns = new Map<string, Binding>();
  private readonly sessions = new Set<string>();
  private readonly conversations = new Set<string>();
  bind(identity: HostTurnIdentity, workspace: SessionWorkspace, capability: HostReadCapability, signal?: AbortSignal): () => void {
    if (![identity.runId, identity.conversationId, identity.sessionId].every(checkId))
      throw new Error("Invalid host turn identity.");
    if (this.turns.has(identity.runId) || this.sessions.has(identity.sessionId) || this.conversations.has(identity.conversationId))
      throw new Error("Host turn already active.");
    if (workspace.kind !== "local" || !workspace.toolsEnabled || !workspace.roots.length ||
        !workspace.roots.every(root => fullyQualifiedLocalPath(root)) || !samePath(workspace.cwd, workspace.roots[0]))
      throw new Error("No verified local host workspace.");
    if (signal?.aborted) throw new Error("Host turn cancelled.");
    const binding: Binding = {
      identity: Object.freeze({...identity}), roots: Object.freeze([...workspace.roots]),
      capability, controller: new AbortController(), used: new Set()
    };
    const close = () => {
      if (this.turns.get(binding.identity.runId) !== binding) return;
      this.turns.delete(binding.identity.runId);
      this.sessions.delete(binding.identity.sessionId);
      this.conversations.delete(binding.identity.conversationId);
      signal?.removeEventListener("abort", close);
      binding.controller.abort();
    };
    this.turns.set(identity.runId, binding);
    this.sessions.add(identity.sessionId);
    this.conversations.add(identity.conversationId);
    signal?.addEventListener("abort", close, {once: true});
    return close;
  }
  async read(request: HostReadRequest): Promise<{content:string}> {
    const binding = this.turns.get(request.runId);
    if (!binding || request.conversationId !== binding.identity.conversationId ||
        request.sessionId !== binding.identity.sessionId)
      throw new Error("No matching active host turn.");
    if (!checkId(request.toolCallId) || binding.used.has(request.toolCallId))
      throw new Error("Invalid or duplicate host tool call.");
    binding.used.add(request.toolCallId);
    const checkActive = () => {
      if (this.turns.get(binding.identity.runId) !== binding || binding.controller.signal.aborted)
        throw new Error("Host turn cancelled or closed.");
    };
    // Snapshot the request before awaiting any native or upstream operation.
    const original = Object.freeze({...request});
    const actual = await canonicalFile(binding.roots, original.path);
    checkActive();
    const scoped = Object.freeze({...original, path:actual});
    if (await binding.capability.authorize(scoped, binding.controller.signal) !== true)
      throw new Error("Host read permission denied.");
    checkActive();
    const verified = await canonicalFile(binding.roots, original.path);
    if (!samePath(actual, verified)) throw new Error("Host file path changed during approval.");
    checkActive();
    const result = await binding.capability.read(scoped, binding.controller.signal);
    checkActive();
    if (typeof result?.content !== "string") throw new Error("Invalid host read result.");
    return {content:result.content};
  }
}
