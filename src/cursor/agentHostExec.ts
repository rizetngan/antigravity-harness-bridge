export const HOST_EXEC_MARK = "/* ANTIGRAVITY_AGENT_HOST_EXEC_BRIDGE */";

const HOST_EXEC_LOG = /(?<logger>[\w$]+\.[\w$]+)\.info\(`using @anysphere\/agent-host-exec for session resources \(move_exec \$\{[\w$]+\?"ON":"OFF"\}, local_loop \$\{[\w$]+\?"ON":"OFF"\}; no cursor-agent-exec runtime\)`\)/g;
const WEBPACK_MODULE = /(?:\{|,)(?<id>\d+)\((?<module>[\w$]+),(?<exports>[\w$]+),(?<loader>[\w$]+)\)\{"use strict";/g;
const RESOURCE_BINDINGS = /createSessionResources:(?<options>[\w$]+)=>\((?<sessions>[\w$]+)\.set\(\k<options>\.sessionId,\k<options>\),void 0!==(?<factory>[\w$]+)\?[\w$]+\(\{sessionId:\k<options>\.sessionId,rootSessionId:\k<options>\.sessionId,backgroundWorkRegistry:(?<background>[\w$]+),gitExecutor:(?<git>[\w$]+),mcpLease:(?<mcp>[\w$]+),askHostQuestion:(?<ask>[\w$]+)\(\k<options>\)\},\k<options>\):/g;
const OVERLAY_BINDINGS = /\bparentCtx:(?<context>[\w$]+)\(\),sessionOverlayDisposables:(?<overlays>[\w$]+)/g;
const API_BINDINGS = /const (?<settings>[\w$]+)=[\w$]+\(\),[\w$]+=[\w$]+\(\k<settings>\);(?<context>[\w$]+)\.subscriptions\.push\((?<api>[\w$]+)\.commands\.registerCommand\(/g;
const HOST_LOADER = /const\{createLiveExecRuntime:[\w$]+\}=await Promise\.resolve\(\)\.then\((?<loader>[\w$]+)\.bind\(\k<loader>,\d+\)\)/g;
const HOST_STREAM_METADATA = /const (?<name>[\w$]+)=\{symbol:Symbol\.for\("cursor\.agentStreamMetadata"\),defaultValue:void 0\}/g;

function matchOne(source: string, pattern: RegExp): RegExpMatchArray | undefined {
  const matches = [...source.matchAll(pattern)];
  return matches.length === 1 ? matches[0] : undefined;
}

type Module = { id: string; exports: string; loader: string; body: string };

function exportFor(module: Module, local: string): string | undefined {
  const exportTables = [...module.body.matchAll(/(?<loader>[\w$]+)\.d\((?<exports>[\w$]+),\{(?<body>[^{}]+)\}\)/g)]
    .filter(match => match.groups?.loader === module.loader && match.groups?.exports === module.exports);
  if (exportTables.length !== 1) return;
  const matches = [...exportTables[0].groups!.body.matchAll(/(?<name>[\w$]+):\(\)=>(?<local>[\w$]+)(?=,|$)/g)]
    .filter(match => match.groups?.local === local);
  return matches.length === 1 ? matches[0].groups?.name : undefined;
}

function protocolBindings(module: Module) {
  const declarations = [...module.body.matchAll(/class (?<name>[\w$]+) extends [\w$]+\{/g)];
  const exportsFor = (name: string) => {
    const classes = declarations.filter((declaration, index) =>
      module.body.slice(declaration.index, declarations[index + 1]?.index ?? module.body.length)
        .includes('static $(){return["' + name + '|'));
    const local = classes.length === 1 ? classes[0].groups?.name : undefined;
    return local && exportFor(module, local);
  };
  return {
    request: exportsFor("ExecServerMessage"),
    result: exportsFor("ExecClientMessage"),
    control: exportsFor("ExecClientControlMessage"),
  };
}

export function locateHostExecBridge(source: string): { index: number; code: string } | undefined {
  const log = matchOne(source, HOST_EXEC_LOG);
  if (log?.index === undefined || !log.groups) return;
  const at = log.index;
  const activation = source.slice(Math.max(0, at - 16000), at);
  const following = source.slice(at, at + 42000);
  const resource = matchOne(following, RESOURCE_BINDINGS)?.groups;
  const overlay = matchOne(activation, OVERLAY_BINDINGS)?.groups;
  const api = matchOne(activation, API_BINDINGS)?.groups;
  const loader = matchOne(following, HOST_LOADER)?.groups?.loader;
  if (!resource || !overlay || !api || !loader) return;
  if (!activation.includes(resource.factory + "=") ||
      !activation.includes("configureSession:") ||
      !activation.includes(".askHostQuestion)") ||
      !activation.includes("(" + overlay.overlays + ",")) return;

  const entries = [...source.matchAll(WEBPACK_MODULE)];
  const modules: Module[] = entries.map((entry, index) => ({
    id: entry.groups!.id,
    exports: entry.groups!.exports,
    loader: entry.groups!.loader,
    body: source.slice(entry.index! + entry[0].length, entries[index + 1]?.index),
  }));
  const managers = modules.filter(module => module.body.includes('"SimpleControlledExecManager"') && module.body.includes("static fromResources("));
  const protocols = modules.filter(module => module.body.includes('static $(){return["ExecServerMessage|') &&
    module.body.includes('static $(){return["ExecClientMessage|') &&
    module.body.includes('static $(){return["ExecClientControlMessage|'));
  const metadataModules = modules.filter(module => matchOne(module.body, HOST_STREAM_METADATA));
  if (managers.length !== 1 || protocols.length !== 1 || metadataModules.length !== 1) return;
  const [manager] = managers;
  const [proto] = protocols;
  const [metadata] = metadataModules;
  if (modules.filter(module => [manager.id, proto.id, metadata.id].includes(module.id)).length !== 3) return;
  const managerClass = matchOne(manager.body, /static fromResources\([\w$]+,[\w$]+\)\{const [\w$]+=new (?<name>[\w$]+)\([\w$]+\);/g)?.groups?.name;
  const managerExport = managerClass && exportFor(manager, managerClass);
  const types = protocolBindings(proto);
  const metadataClass = matchOne(metadata.body, HOST_STREAM_METADATA)?.groups?.name;
  const metadataExport = metadataClass && [...metadata.body.matchAll(/"(?<name>[\w$]+)",0,(?<local>[\w$]+)(?=[,\]])/g)]
    .filter(match => match.groups?.local === metadataClass);
  if (!managerExport || !types.request || !types.result || !types.control || !metadataExport || metadataExport.length !== 1) return;
  if (!manager.body.includes(manager.loader + "(" + proto.id + ")")) return;
  // The anchor is the end of the host's existing log call in a comma expression.
  return {
    index: at + log[0].length,
    code: "," + HOST_EXEC_MARK + "(" + PASSIVE_PROVIDER + ")({" + [
      "api:" + api.api + ".cursor",
      "subscriptions:" + api.context + ".subscriptions",
      "factory:" + resource.factory,
      "sessions:" + resource.sessions,
      "overlays:" + overlay.overlays,
      "context:" + overlay.context,
      "teamSettings:" + api.settings,
      "backgroundWorkRegistry:" + resource.background,
      "gitExecutor:" + resource.git,
      "mcpLease:" + resource.mcp,
      "askHostQuestion:" + resource.ask,
      "Manager:" + loader + "(" + manager.id + ")." + managerExport,
      ...Object.entries(types).map(([key, name]) => key + ":" + loader + "(" + proto.id + ")." + name),
      "metadata:" + loader + "(" + metadata.id + ")." + metadataExport[0].groups!.name,
      "log:" + log.groups.logger,
    ].join(",") + "})",
  };
}

// Emitted into Cursor's CommonJS bundle. Keep this code independent of the
// extension host's build and use only the captured native services.
const PASSIVE_PROVIDER = String.raw`function registerPassiveProvider(native) {
  const active = new Set();
  const provider = {
    createSession(approvalHandler, elicitationHandler, fileChangeHandler, options, getPermissions, onDidChangePermissions) {
      if ([approvalHandler, elicitationHandler, fileChangeHandler, getPermissions, onDidChangePermissions]
          .some(handler => typeof handler !== "function")) {
        throw new Error("Agent Exec requires Cursor session approvals and permissions.");
      }
      const paths = options?.workspacePaths;
      const { isAbsolute } = require("node:path");
      if (!Array.isArray(paths) || paths.length === 0 || paths.some(path => typeof path !== "string" || !isAbsolute(path))) {
        throw new Error("Agent Exec requires the originating Cursor workspace.");
      }
      const sessionId = require("node:crypto").randomUUID();
      const binding = {
        approvalHandler, mcpElicitationHandler: elicitationHandler, fileChangeHandler,
        workspacePaths: [...paths], worktreeMainPath: options.worktreeMainPath,
        isGlassRoot: options.isGlassRoot, composerId: options.composerId,
        getPermissions, onDidChangePermissions,
      };
      let resources;
      let disposed = false;
      const cancellations = new Set();
      const dispose = async () => {
        if (disposed) return;
        disposed = true;
        active.delete(dispose);
        for (const cancel of cancellations) cancel();
        cancellations.clear();
        // Normally Cursor's resource wrapper consumes the callback from this
        // map. It can still be present if construction failed partway through.
        const overlay = native.overlays.get(sessionId);
        native.overlays.delete(sessionId);
        try {
          await resources?.dispose?.();
        } catch {
          native.log.warn("[antigravity] Agent Exec resource cleanup failed");
        } finally {
          native.sessions.delete(sessionId);
          try { overlay?.(); } catch {
            native.log.warn("[antigravity] Agent Exec overlay cleanup failed");
          }
        }
      };
      native.sessions.set(sessionId, binding);
      try {
        resources = native.factory.createResources({
          sessionId, rootSessionId: sessionId,
          backgroundWorkRegistry: native.backgroundWorkRegistry,
          gitExecutor: native.gitExecutor, mcpLease: native.mcpLease,
          askHostQuestion: native.askHostQuestion(binding),
        });
        const manager = native.Manager.fromResources(resources);
        active.add(dispose);
        return {
          async *createStream(meta, bytes, signal) {
            if (disposed || signal.aborted) return;
            const request = native.request.fromBinary(bytes);
            const [ctx, cancel] = native.context().with(native.metadata, meta).withCancel();
            let cancelled = false;
            const abort = () => {
              if (cancelled) return;
              cancelled = true;
              cancel();
            };
            cancellations.add(abort);
            signal.addEventListener("abort", abort, { once: true });
            try {
              for await (const message of manager.handle(ctx, request)) {
                if (disposed || signal.aborted) break;
                const type = message instanceof native.result ? 77 : message instanceof native.control ? 67 : undefined;
                if (type === undefined) throw new Error("Unsupported Cursor Agent Exec message.");
                const payload = message.toBinary();
                const framed = new Uint8Array(payload.length + 1);
                framed[0] = type;
                framed.set(payload, 1);
                yield framed;
              }
            } finally {
              signal.removeEventListener("abort", abort);
              cancellations.delete(abort);
              abort();
            }
          },
          dispose,
        };
      } catch (error) {
        void dispose();
        throw error;
      }
    },
    // The standalone spawn RPC has no session approval callbacks.
    async spawn() { throw new Error("Agent Exec requires a Cursor session for shell execution."); },
    invalidateTeamSettingsCache() { native.teamSettings.invalidateCache?.(); },
    dispose() { return Promise.all([...active].map(dispose => dispose())); },
  };
  native.subscriptions.push(native.api.registerAgentExecProvider(provider));
  native.log.info("[antigravity] registered passive AgentExecProvider on @anysphere/agent-host-exec");
}`;
