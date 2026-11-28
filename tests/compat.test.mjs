import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, promises as fs, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { anchorCounts, patchSource, CursorCompatibility, START, END, EXTENSION_ID, nativeCompatibility, patchExecutionLocality, rendererRevision } from "../src/cursor/compat.ts";
import { HOST_EXEC_MARK, locateHostExecBridge } from "../src/cursor/agentHostExec.ts";

const source = `
function makeClient(service,transport){return createClient(service,transport)}
"promise-client.js";
getAvailableDefaultModels(){return[...this._availableDefaultModels()]}
U=service.makeMessageType("agent.v1.UserMessage")
S=service.makeMessageType("agent.v1.ConversationStep")
T=service.makeMessageType("agent.v1.ConversationTurnStructure")
this._agentHostEnabled=!0,
a=["anysphere.cursor-resolver","anysphere.cursor-always-local","other.extension"],
`;

const renderer = `
/* Antigravity renderer */
const config=__ANTIGRAVITY_BRIDGE_CONFIG__;
globalThis.__antigravityBridge={config,mergeModels(){return[]},wrapClient(client){return client}};
`;

test("validates unique Cursor anchors before patching", () => {
  const result = anchorCounts(source);
  assert.equal(result.ok, true);
  assert.equal(result.anchors.find((item) => item.id === "client_factory").count, 1);
  assert.equal(result.anchors.find((item) => item.id === "model_getter").count, 1);
});

test("patches the model picker, client factory, native types, and Glass allowlist", () => {
  const patched = patchSource(source, renderer, {
    url: "http://127.0.0.1:28743",
    token: "test-token",
  });
  assert.ok(patched.startsWith(START));
  assert.ok(patched.includes(END));
  assert.ok(patched.includes("__antigravityBridge"));
  assert.ok(patched.includes(EXTENSION_ID));
  assert.ok(patched.includes("this._agentHostEnabled=!0,"));
  assert.ok(!patched.includes("ANTIGRAVITY_AGENT_HOST_OFF"));
  assert.ok(patched.includes("ANTIGRAVITY_MODEL_GETTER"));
  assert.equal(anchorCounts(patched).ok, true);
});

test("injects picker visibility IDs while preserving Cursor's Auto toggle", () => {
  const original = "({models:m(),initialSelections:s(),initialMultiModelMode:t(),defaultVisibleModelIds:v(),other:d(),hideAutoToggle:h()||a()})";
  const patched = patchSource(source + original, renderer, {url:"http://127.0.0.1:28743",token:"test-token"});
  assert.match(patched, /defaultVisibleModelIds:\/\* ANTIGRAVITY_PROVIDER_PROPS \*\/.*preferredVisibleIds/);
  assert.ok(patched.includes(",other:d(),hideAutoToggle:h()||a()})"));
  assert.equal(anchorCounts(patched).anchors.find(a=>a.id==="provider_props").patched,1);
  assert.equal(nativeCompatibility(patched).anchors.find(a=>a.id==="provider_props").patched,1);
});



// Representative shapes from the official 3.28.7 and 3.32.4 bundles,
// with unrelated implementation omitted. Test that identifier renaming is
// irrelevant while the blocked-model callback and native config stay intact.
function availabilityFixture({ stored="u", model="d", list="f", resolved="g", item="_", available="i", field="r", blocked="l", factory="Cdp" } = {}) {
  return 'const{modelConfigService:t,availableModels:'+available+',specificModelField:'+field+',isModelBlocked:'+blocked+'=()=>!1}=e,'+stored+'=t.getStoredModelConfig('+field+');const '+model+'='+stored+'.modelName;if('+model+'==="default")return '+stored+';const '+list+'='+model+'.split(",").map('+item+'=>'+item+'.trim()).filter('+item+'=>'+item+'.length>0),'+resolved+'='+list+'.map('+item+'=>'+factory+'('+item+','+available+',s));if(!('+resolved+'.length>0&&'+resolved+'.every('+item+'=>'+available+'.includes('+item+')))){if('+available+'.length===0||'+field+'==="background-composer")return '+stored+';log({subkey:"fix_unavailable_model_reset"});}';
}
test("recognizes model availability structure across renamed minified identifiers", () => {
  const variants = [
    {},
    { resolved:"p", item:"v", available:"n", factory:"JXm" },
    { stored:"d", model:"u", list:"p", resolved:"m", item:"S", factory:"ysl" },
    { stored:"d", model:"u", list:"p", resolved:"g", item:"f", available:"n", field:"s", factory:"NOd" },
    { stored:"saved", model:"slug", list:"tokens", resolved:"lookup", item:"entry", available:"choices", field:"surface", blocked:"denied", factory:"normalize" },
  ];
  for (const variant of variants) {
    const input = source + availabilityFixture(variant);
    const before = anchorCounts(input).anchors.find(a => a.id === "model_availability");
    assert.equal(before.count, 1, JSON.stringify(variant));
    const patched = patchSource(input, renderer, { url: "http://127.0.0.1:28743", token: "test-token" });
    const after = anchorCounts(patched).anchors.find(a => a.id === "model_availability");
    assert.equal(after.patched, 1, JSON.stringify(variant));
    assert.ok(patched.includes("registeredModel?.(" + (variant.item || "_") + "," + (variant.blocked || "l") + ")"));
  }
});
test("rejects ambiguous or unrelated availability branches and incomplete full native adapters", () => {
  const fixture = availabilityFixture();
  assert.equal(anchorCounts(source + fixture.replace('fix_unavailable_model_reset','unrelated')).anchors.find(a=>a.id==="model_availability").count,0);
  assert.equal(anchorCounts(source + fixture.replace('isModelBlocked:l','unrelated:l')).anchors.find(a=>a.id==="model_availability").count,0);
  assert.throws(()=>patchSource(source+fixture+"\n"+fixture,renderer,{url:"http://127.0.0.1",token:"test"}),/availability guard is ambiguous/);
  assert.equal(nativeCompatibility(source).ok,false);
});

test("refuses ambiguous or already-patched Workbench sources", () => {
  assert.throws(() => patchSource(source + source, renderer, { url: "http://127.0.0.1", token: "x" }));
  const patched = patchSource(source, renderer, { url: "http://127.0.0.1", token: "x" });
  assert.throws(() => patchSource(patched, renderer, { url: "http://127.0.0.1", token: "x" }), /already installed/);
});

test("updates every declared Workbench checksum without touching source files", async () => {
  const directory = mkdtempSync(join(tmpdir(), "antigravity-compat-plan-"));
  try {
    const appRoot = join(directory, "Cursor.app", "Contents", "Resources", "app");
    const workbench = join(appRoot, "out", "vs", "workbench");
    mkdirSync(workbench, { recursive: true });
    const desktopPath = join(workbench, "workbench.desktop.main.js");
    const glassPath = join(workbench, "workbench.glass.main.js");
    const productPath = join(appRoot, "product.json");
    const rendererPath = join(directory, "renderer.js");
    const storagePath = join(directory, "storage");
    writeFileSync(desktopPath, source);
    writeFileSync(glassPath, source);
    writeFileSync(rendererPath, renderer);
    const originalProduct = {
      checksums: {
        "vs/workbench/workbench.desktop.main.js": "old-desktop",
        "vs/workbench/workbench.glass.main.js": "old-glass",
      },
    };
    writeFileSync(productPath, JSON.stringify(originalProduct));

    const compatibility = new CursorCompatibility(appRoot, storagePath, rendererPath, { syntheticFixture: true });
    const plan = await compatibility.plan({
      url: "http://127.0.0.1:28743",
      token: "test-token",
    });
    const patchedProduct = JSON.parse(plan.patchedProduct.toString("utf8"));
    const expected = (value) => createHash("sha256")
      .update(value)
      .digest("base64")
      .replace(/=+$/, "");

    assert.equal(plan.targets.length, 2);
    assert.equal(
      patchedProduct.checksums["vs/workbench/workbench.desktop.main.js"],
      expected(plan.targets[0].patched),
    );
    assert.equal(
      patchedProduct.checksums["vs/workbench/workbench.glass.main.js"],
      expected(plan.targets[1].patched),
    );
    assert.equal(readFileSync(desktopPath, "utf8"), source);
    assert.equal(readFileSync(glassPath, "utf8"), source);
    assert.deepEqual(JSON.parse(readFileSync(productPath, "utf8")), originalProduct);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("reuses the enabling snapshot and installs and restores from a hash-verified backup", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "antigravity-compat-restore-"));
  try {
    const appBundle = join(directory, "Cursor-Antigravity-Test");
    const appRoot = join(appBundle, "Contents", "Resources", "app");
    const workbench = join(appRoot, "out", "vs", "workbench");
    const desktopPath = join(workbench, "workbench.desktop.main.js");
    const glassPath = join(workbench, "workbench.glass.main.js");
    const productPath = join(appRoot, "product.json");
    const rendererPath = join(directory, "renderer.js");
    const storagePath = join(directory, "storage");
    const signaturePath = join(appBundle, "Contents", "_CodeSignature", "CodeResources");
    const originalProduct = {
      checksums: {
        "vs/workbench/workbench.desktop.main.js": "desktop-before",
        "vs/workbench/workbench.glass.main.js": "glass-before",
      },
    };

    mkdirSync(workbench, { recursive: true });
    mkdirSync(join(appBundle, "Contents", "_CodeSignature"), { recursive: true });
    writeFileSync(desktopPath, source);
    writeFileSync(glassPath, source);
    writeFileSync(rendererPath, renderer);
    writeFileSync(productPath, JSON.stringify(originalProduct));
    writeFileSync(signaturePath, "signature-before");

    const compatibility = new CursorCompatibility(appRoot, storagePath, rendererPath, { syntheticFixture: true });
    const read = t.mock.method(fs, "readFile");
    assert.equal(await compatibility.hasWorkbenchRuntime(), false);
    assert.equal(read.mock.callCount(), 0);
    const inspected = await compatibility.inspectTargets();
    const plan = await compatibility.plan({
      url: "http://127.0.0.1:28743",
      token: "test-token",
    }, inspected);
    assert.equal(read.mock.calls.filter(call => call.arguments[0] === desktopPath).length, 1);
    assert.equal(read.mock.calls.filter(call => call.arguments[0] === glassPath).length, 1);

    writeFileSync(desktopPath, source + "changed after preflight");
    await assert.rejects(compatibility.install(plan), /changed after the compatibility check/);
    writeFileSync(desktopPath, source);
    await compatibility.install(plan);
    assert.equal(await compatibility.hasWorkbenchRuntime(), true);
    assert.equal(anchorCounts(readFileSync(desktopPath, "utf8")).adapter, true);
    assert.equal(anchorCounts(readFileSync(glassPath, "utf8")).adapter, true);
    assert.equal(readFileSync(signaturePath, "utf8"), "signature-before");

    const installedProduct = JSON.parse(readFileSync(productPath, "utf8"));
    assert.notDeepEqual(installedProduct, originalProduct);
    assert.equal(JSON.parse(readFileSync(join(storagePath, "compatibility.json"), "utf8")).state, "installed");

    const restoreRoot = process.platform === "win32" ? appRoot.replace(/^[A-Za-z]/, (drive) => drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()) : appRoot;
    const restoreCompatibility = new CursorCompatibility(restoreRoot, storagePath, rendererPath, { syntheticFixture: true });
    await restoreCompatibility.restore();
    assert.equal(readFileSync(desktopPath, "utf8"), source);
    assert.equal(readFileSync(glassPath, "utf8"), source);
    assert.deepEqual(JSON.parse(readFileSync(productPath, "utf8")), originalProduct);
    assert.equal(readFileSync(signaturePath, "utf8"), "signature-before");
    assert.equal(anchorCounts(readFileSync(desktopPath, "utf8")).adapter, false);
    assert.equal(JSON.parse(readFileSync(join(storagePath, "compatibility.json"), "utf8")).state, "restored");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("wraps the managed Agent Host per-turn execution strategy on both Workbenches", () => {
  const nativeType = '\nM=service.makeMessageType("agent.v1.AgentServerMessage")\n';
  for (const config of ["e", "t"]) {
    const strategy = 'this._executionStrategy=' + config + '?.executionStrategy??new Legacy(this.agentClientService),';
    const input = source + nativeType + strategy;
    const patched = patchSource(input, renderer, { url: "http://127.0.0.1:28743", token: "test-token" });
    assert.ok(patched.includes("ANTIGRAVITY_TURN_STRATEGY"));
    assert.ok(patched.includes('case "AgentServerMessage":return M;'));
    assert.equal(anchorCounts(patched).anchors.find(a => a.id === "turn_strategy").patched, 1);
    assert.equal(anchorCounts(patched).ok, true);
    assert.throws(() => patchSource(input + strategy, renderer, { url: "http://127.0.0.1", token: "test-token" }), /strategy is ambiguous/);
  }
});

async function recoveryFixture(run) {
  const root = mkdtempSync(join(tmpdir(), "antigravity-resilience-"));
  try {
    const appRoot = join(root, "Cursor-Antigravity-Test", "resources", "app");
    const dir = join(appRoot, "out", "vs", "workbench");
    const desktop = join(dir, "workbench.desktop.main.js"), glass = join(dir, "workbench.glass.main.js");
    const product = join(appRoot, "product.json"), storage = join(root, "storage"), rendererPath = join(root, "renderer.js");
    const originalProduct = {version:"1",checksums:{"vs/workbench/workbench.desktop.main.js":"desktop-original","vs/workbench/workbench.glass.main.js":"glass-original","other":"other-original"}};
    mkdirSync(dir,{recursive:true});
    writeFileSync(desktop,source);writeFileSync(glass,source);writeFileSync(rendererPath,renderer);writeFileSync(product,JSON.stringify(originalProduct));
    const compat = new CursorCompatibility(appRoot,storage,rendererPath,{syntheticFixture:true});
    const plan = await compat.plan({url:"http://127.0.0.1:28743",token:"test-token"});
    await compat.install(plan);
    await run({compat,plan,desktop,glass,product,storage,originalProduct,rendererPath});
  } finally {rmSync(root,{recursive:true,force:true});}
}

const hostExecModules = `const modules={
81(t,e,load){"use strict";load.d(e,{manager:()=>Dispatcher});var wire=load(92);const label="SimpleControlledExecManager";class Dispatcher{static fromResources(a,b){const m=new Dispatcher(b);return m}}},
92(t,e,load){"use strict";load.d(e,{decode:()=>Server,data:()=>Client,control:()=>Control});class Server extends Base{static $(){return["ExecServerMessage|..."]}}class Client extends Base{static $(){return["ExecClientMessage|..."]}}class Control extends Base{static $(){return["ExecClientControlMessage|..."]}}},
55(t,e,load){"use strict";const marker={symbol:Symbol.for("cursor.agentStreamMetadata"),defaultValue:void 0};load.d(e,["stream",0,marker])}
};`.replace(/\r?\n/g,"");
const hostExecActivation = `async function activate(extension){
const settings=makeSettings(),command=registerSettings(settings);extension.subscriptions.push(vsc.commands.registerCommand(command,settings));const overlays=new Map;
wrap({parentCtx:context(),sessionOverlayDisposables:overlays});
factory=makeFactory({configureSession:req=>{notify(req.askHostQuestion);setup(overlays,req.sessionId)}});
log.agentHostLog.info(\`using @anysphere/agent-host-exec for session resources (move_exec \${move?"ON":"OFF"}, local_loop \${local?"ON":"OFF"}; no cursor-agent-exec runtime)\`),finish();
const{createLiveExecRuntime:old}=await Promise.resolve().then(load.bind(load,63));
const options={activateExec:o=>runtime.activate(extension,{registerAgentExecProvider:false,runtimeExtensionPath:runtime.extensionPath,ownRequestContext:own,...o})};
const resources={createSessionResources:opts=>(sessions.set(opts.sessionId,opts),void 0!==factory?nativeResources({sessionId:opts.sessionId,rootSessionId:opts.sessionId,backgroundWorkRegistry:background,gitExecutor:git,mcpLease:mcp,askHostQuestion:ask(opts)},opts):legacy())};
}`;
const agentHostSource = hostExecModules + hostExecActivation;
const agentExecMarker = "/* ANTIGRAVITY_AGENT_EXEC_PROVIDER */registerAgentExecProvider:!0";
const agentHostConfig = {url:"http://127.0.0.1:28743",token:"test-token"};

test("installs and restores a unique Agent Exec provider registration alongside Workbench", async () => {
  await recoveryFixture(async ({plan,desktop,glass,product,storage,rendererPath}) => {
    assert.equal(plan.targets.length,2);
    const agent = join(plan.appRoot,"extensions","cursor-agent-host","dist","main.js");
    mkdirSync(dirname(agent),{recursive:true});
    writeFileSync(agent,agentHostSource.replace("registerAgentExecProvider:false",agentExecMarker));
    const compat = new CursorCompatibility(plan.appRoot,storage,rendererPath,{syntheticFixture:true});
    assert.equal((await compat.runtimeRevisions()).agentExecUpgradeNeeded,true);
    writeFileSync(agent,agentHostSource);
    await compat.restore(); // The installed journal predates the Agent Host target.
    assert.equal(readFileSync(agent,"utf8"),agentHostSource);
    assert.equal(await compat.hasInstalledMarkers(),false);
    writeFileSync(rendererPath,renderer.replace("{config,","{ version: 20, config,"));
    const files = [desktop,glass,agent,product];
    const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
    const originalHashes = files.map(hash);
    const next = await compat.plan(agentHostConfig);
    const native = next.targets.find(target=>target.kind==="agent-host");
    const bridge = locateHostExecBridge(native.patched);
    assert.ok(native.patched.includes(HOST_EXEC_MARK));
    assert.equal(native.patched.replace(bridge.code,""),agentHostSource.replace("registerAgentExecProvider:false",agentExecMarker));
    assert.equal(native.originalHash,originalHashes[2]);
    assert.ok(!Object.hasOwn(JSON.parse(next.patchedProduct).checksums,native.key));
    await compat.install(next);
    assert.equal(await compat.hasInstalledMarkers(),true);
    assert.equal(hash(agent),native.patchedHash);
    const agentAnchor = (await compat.anchors()).find(target=>target.kind==="agent-host");
    assert.equal(agentAnchor.ok,true);
    assert.equal(agentAnchor.adapter,true);
    assert.equal(agentAnchor.anchors[0].patched,1);
    assert.equal(agentAnchor.anchors[1].patched,1);
    await assert.rejects(compat.plan(agentHostConfig),/incompatible native seams/);
    assert.deepEqual(await compat.runtimeRevisions(),{
      expected:20,installed:[{kind:"desktop",revision:20},{kind:"glass",revision:20}],
      outdated:false,agentExecUpgradeNeeded:false,
    });
    await compat.restore();
    assert.deepEqual(files.map(hash),originalHashes);
    assert.equal(await compat.hasInstalledMarkers(),false);
    writeFileSync(agent,native.patched);
    assert.equal(await compat.hasInstalledMarkers(),true);
    await compat.restore();
    assert.equal(hash(agent),originalHashes[2]);
  });
});

test("rejects missing or duplicate Agent Exec anchors and an already patched target", async () => {
  await recoveryFixture(async ({compat,plan,storage,rendererPath}) => {
    await compat.restore();
    const agent = join(plan.appRoot,"extensions","cursor-agent-host","dist","main.js");
    mkdirSync(dirname(agent),{recursive:true});
    writeFileSync(agent,agentHostSource);
    const current = new CursorCompatibility(plan.appRoot,storage,rendererPath,{syntheticFixture:true});
    const original = agentHostSource.replace("registerAgentExecProvider:false","registerAgentExecProvider:!1");
    for (const [fixture,count,patched] of [
      ["const unrelated = 1;",0,0],
      [original + original,2,0],
      [original.replace("registerAgentExecProvider:!1",agentExecMarker),0,1],
      [original + original.replace("registerAgentExecProvider:!1",agentExecMarker),1,1],
    ]) {
      writeFileSync(agent,fixture);
      const target = (await current.anchors()).find(item=>item.kind==="agent-host");
      assert.equal(target.anchors[0].count,count);
      assert.equal(target.anchors[0].patched,patched);
      assert.equal(target.ok,count+patched===1);
      await assert.rejects(current.plan(agentHostConfig),/cursor-agent-host.*incompatible native seams/);
    }
    writeFileSync(agent,original);
    const supported = await current.plan(agentHostConfig);
    const patchedFile = supported.targets.find(item=>item.kind==="agent-host").patched;
    assert.equal(patchedFile.replace(locateHostExecBridge(patchedFile).code,""),original.replace("registerAgentExecProvider:!1",agentExecMarker));
    const minifiedLoggerBridge = locateHostExecBridge(original.replace("log.agentHostLog.info(", "Je.gW.info("));
    assert.ok(minifiedLoggerBridge?.code.includes("log:Je.gW"), "Should match minified logger property name (e.g. Cursor 3.28.7)");
    for (const badBridge of [
      original.replace("ExecClientControlMessage","MissingProto"),
      original.replace("backgroundWorkRegistry:background,",""),
      original + hostExecModules,
      original + hostExecActivation.replace("registerAgentExecProvider:false","disabled:false"),
    ]) {
      writeFileSync(agent,badBridge);
      await assert.rejects(current.plan(agentHostConfig),/agent_host_exec_bridge=0/);
    }
  });
});

test("passive Agent Exec sessions keep native callbacks, frame results, propagate abort and dispose resources", async () => {
  const require = createRequire(import.meta.url);
  const bridge = locateHostExecBridge(agentHostSource);
  assert.ok(bridge);
  let provider, lastCreated, lastBinding, contextMetadata, failCreation = false;
  let resourcesDisposed = 0, overlaysDisposed = 0, cacheInvalidations = 0;
  const sessions = new Map(), overlays = new Map(), subscriptions = [], messages = [];
  const disposables = {dispose(){}};
  const vsc = {cursor:{registerAgentExecProvider(p){provider=p;return disposables;}}};
  const extension = {subscriptions};
  const log = {agentHostLog:{info:message=>messages.push(message),warn:message=>assert.fail(message)}};
  const settings = {invalidateCache(){cacheInvalidations++;}};
  const background = {}, git = {}, mcp = {}, metadata = Symbol();
  const contexts = [];
  function context(){
    return {with(key,meta){assert.equal(key,metadata);contextMetadata=meta;return this;},
      withCancel(){const abort=new AbortController();contexts.push(abort.signal);return [{signal:abort.signal},()=>abort.abort()];}};
  }
  const ask = binding => (lastBinding=binding, binding.approvalHandler);
  const factory={createResources(args){
    lastCreated=args;
    assert.equal(sessions.get(args.sessionId),lastBinding);
    overlays.set(args.sessionId,()=>{overlaysDisposed++;});
    if (failCreation) throw new Error("Failed to construct");
    return {dispose(){resourcesDisposed++;}};
  }};
  class Client {toBinary(){return new Uint8Array([1,2]);}}
  class Control {toBinary(){return new Uint8Array([3]);}}
  const modules = new Map([
    [81,{manager:{fromResources:resources=>({
      async *handle(ctx,req){
        assert.equal(req,99);
        assert.equal(typeof resources.dispose,"function");
        yield new Client();
        if (contextMetadata.waitForAbort && !ctx.signal.aborted) {
          await new Promise(resolve=>ctx.signal.addEventListener("abort",resolve,{once:true}));
        }
        yield new Control();
      },
    })}}],
    [92,{decode:{fromBinary:bytes=>bytes[0]},data:Client,control:Control}],
    [55,{stream:metadata}],
  ]);
  const load = id => modules.get(id);
  new Function("require","vsc","extension","factory","sessions","overlays","context","settings","background","git","mcp","ask","load","log",
    bridge.code.slice(1))(require,vsc,extension,factory,sessions,overlays,context,settings,background,git,mcp,ask,load,log);
  assert.deepEqual(subscriptions,[disposables]);
  assert.match(messages[0],/registered passive AgentExecProvider/);
  provider.invalidateTeamSettingsCache();
  assert.equal(cacheInvalidations,1);
  await assert.rejects(provider.spawn("some command"),/requires a Cursor session/);
  const approval = async () => ({approved:false});
  const elicitation = async () => ({action:"cancel"}), fileChange = async () => {};
  const permissions = async () => ({approvalMode:"ask-every-time"}), permissionChanges = () => ({dispose(){}});
  const options = {workspacePaths:[tmpdir()],isGlassRoot:true,composerId:"synthetic-composer"};
  const create=()=>provider.createSession(approval,elicitation,fileChange,options,permissions,permissionChanges);
  const session=create();
  assert.equal(lastCreated.askHostQuestion,approval);
  assert.equal(lastCreated.backgroundWorkRegistry,background);
  assert.equal(lastCreated.gitExecutor,git);
  assert.equal(lastCreated.mcpLease,mcp);
  assert.equal(lastCreated.sessionId,lastCreated.rootSessionId);
  assert.equal(lastBinding.mcpElicitationHandler,elicitation);
  assert.equal(lastBinding.fileChangeHandler,fileChange);
  assert.equal(lastBinding.getPermissions,permissions);
  assert.equal(lastBinding.onDidChangePermissions,permissionChanges);
  assert.deepEqual(lastBinding.workspacePaths,options.workspacePaths);

  const frames = [];
  for await (const frame of session.createStream({requestId:"test"},new Uint8Array([99]),new AbortController().signal)) frames.push([...frame]);
  assert.deepEqual(frames,[[77,1,2],[67,3]]);
  assert.equal(contexts[0].aborted,true);
  const abort = new AbortController();
  const streamed = session.createStream({waitForAbort:true},new Uint8Array([99]),abort.signal);
  assert.deepEqual([...(await streamed.next()).value],[77,1,2]);
  const next = streamed.next();
  abort.abort();
  assert.equal((await next).done,true);
  assert.equal(contexts[1].aborted,true);
  await provider.dispose();
  await session.dispose();
  assert.equal(sessions.size,0);
  assert.equal(overlays.size,0);
  assert.equal(resourcesDisposed,1);
  assert.equal(overlaysDisposed,1);
  assert.throws(()=>provider.createSession(approval,elicitation,fileChange,{workspacePaths:[]},permissions,permissionChanges),/originating Cursor workspace/);
  failCreation=true;
  assert.throws(create,/Failed to construct/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sessions.size,0);
  assert.equal(overlays.size,0);
  assert.equal(overlaysDisposed,2);
});

test("restore preserves unrelated product.json changes and only reverts bridge checksums",async()=>{
 await recoveryFixture(async({compat,desktop,glass,product,originalProduct})=>{
   const current=JSON.parse(readFileSync(product,"utf8"));current.unrelated={new:true};current.checksums.other="other-new";writeFileSync(product,JSON.stringify(current,null,2));
   await compat.restore();
   assert.equal(readFileSync(desktop,"utf8"),source);assert.equal(readFileSync(glass,"utf8"),source);
   const result=JSON.parse(readFileSync(product,"utf8"));
   assert.deepEqual(result.unrelated,{new:true});assert.equal(result.checksums.other,"other-new");
   assert.equal(result.checksums["vs/workbench/workbench.desktop.main.js"],originalProduct.checksums["vs/workbench/workbench.desktop.main.js"]);
 });
});

test("a clean Cursor upgrade never gets replaced by older backup files",async()=>{
 await recoveryFixture(async({compat,desktop,glass,product})=>{
   const updated="new Cursor build with different native structures";
   const metadata=JSON.stringify({version:"2",checksums:{other:"new"}},null,2);
   writeFileSync(desktop,updated);writeFileSync(glass,updated);writeFileSync(product,metadata);
   await compat.restore();
   assert.equal(readFileSync(desktop,"utf8"),updated);assert.equal(readFileSync(glass,"utf8"),updated);assert.equal(readFileSync(product,"utf8"),metadata);
   assert.equal(await compat.hasInstalledMarkers(),false);
 });
});

test("unknown edits to a still-patched file are detected before any other file is restored",async()=>{
 await recoveryFixture(async({compat,desktop,glass,product})=>{
   const desktopBefore=readFileSync(desktop,"utf8"), productBefore=readFileSync(product,"utf8");
   const conflict=readFileSync(glass,"utf8")+"\n// unknown change";
   writeFileSync(glass,conflict);
   await assert.rejects(compat.restore(),/bridge still present/);
   assert.equal(readFileSync(desktop,"utf8"),desktopBefore);assert.equal(readFileSync(glass,"utf8"),conflict);assert.equal(readFileSync(product,"utf8"),productBefore);
 });
});

test("a missing recovery record is only a no-op if the bridge is absent",async()=>{
 await recoveryFixture(async({compat,desktop,glass,storage})=>{
   rmSync(join(storage,"compatibility.json"));
   await assert.rejects(compat.restore(),/ENOENT/);
   writeFileSync(desktop,source);writeFileSync(glass,source);
   assert.equal(await compat.restore(),false);
 });
});

test("a different product configuration does not collide with an existing verified backup",async()=>{
 await recoveryFixture(async({compat,plan,product})=>{
   await compat.restore();
   const data=JSON.parse(readFileSync(product,"utf8"));data.newFlag=true;writeFileSync(product,JSON.stringify(data));
   const next=await compat.plan({url:"http://127.0.0.1:28743",token:"test-token"});
   assert.equal(next.targets[0].originalHash,plan.targets[0].originalHash);
   await compat.install(next);await compat.restore();
   assert.equal(JSON.parse(readFileSync(product,"utf8")).newFlag,true);
 });
});

test("retired legacy UI does not block compatibility but an unrecognized existing surface does",()=>{
 const absent=nativeCompatibility(source);
 assert.equal(absent.anchors.find(a=>a.id==="provider_legacy").required,false);
 assert.equal(absent.anchors.find(a=>a.id==="provider_settings").required,false);
 assert.equal(absent.ok,false); // missing native turn / active picker is still incompatible
 const present=nativeCompatibility(source+"\ngetAvailableModelsReactiveWithStatus(renamed){}\ngetHardcodedLongContextOnlyModelNames(){}");
 assert.equal(present.anchors.find(a=>a.id==="provider_legacy").ok,false);
 assert.equal(present.anchors.find(a=>a.id==="provider_settings").ok,false);
});

test("a changed unpatched Workbench is not blessed with a new checksum when metadata is still stale",async()=>{
 await recoveryFixture(async({compat,desktop,glass,product})=>{
   const updated="unverified updated Workbench";
   writeFileSync(desktop,updated);
   const before=readFileSync(product,"utf8"),glassBefore=readFileSync(glass,"utf8");
   await assert.rejects(compat.restore(),/old bridge checksum/);
   assert.equal(readFileSync(desktop,"utf8"),updated);assert.equal(readFileSync(glass,"utf8"),glassBefore);assert.equal(readFileSync(product,"utf8"),before);
 });
});

test("optional native locality adapter follows resolved authority, independent of minified names",()=>{
 for(const [arg,root] of [["a","i"],["remoteAuthority","options"]]){
  const shape="createRemoteAccessor(x,y,z,"+root+",p,q,r,"+arg+"){return{agentHostSessionOptionsBase:{workspacePaths:"+root+".workspacePaths,worktreeMainPath:"+root+".worktreeMainPath,isGlassRoot:"+root+".isGlassRoot,getPermissions:p}}}";
  const patched=patchExecutionLocality(shape);
  assert.match(patched,/ANTIGRAVITY_EXEC_LOCALITY/);
  const f=new Function("return ({"+patched+"}).createRemoteAccessor")();
  const opts={workspacePaths:["D:/Project"],worktreeMainPath:"D:/Main",isGlassRoot:false};
  assert.equal(f(null,null,null,opts,null,null,null,undefined).agentHostSessionOptionsBase.__agLocalExecution,true);
  assert.equal(f(null,null,null,opts,null,null,null,"ssh-remote+host").agentHostSessionOptionsBase.__agLocalExecution,false);
  assert.equal(patchExecutionLocality(shape+shape),shape+shape);
 }
});

test("diagnose mixed embedded renderer revisions without changing host compatibility",async()=>{
 const root=mkdtempSync(join(tmpdir(),"agy-renderer-revisions-"));
 try{
  const app=join(root,"resources","app"),workbench=join(app,"out","vs","workbench");
  mkdirSync(workbench,{recursive:true});
  const runtime=n=>`globalThis.__antigravityBridge = { version: ${n}, mergeModels(){} };`;
  const rendererFile=join(root,"renderer.js");writeFileSync(rendererFile,runtime(18));
  const fixture=n=>START+"\n"+runtime(n)+"\n"+END+"\n"+source;
  writeFileSync(join(workbench,"workbench.desktop.main.js"),fixture(18));
  writeFileSync(join(workbench,"workbench.glass.main.js"),fixture(17));
  const compat=new CursorCompatibility(app,join(root,"backups"),rendererFile,{syntheticFixture:true});
  const result=await compat.runtimeRevisions();
  assert.equal(result.outdated,true);assert.equal(result.expected,18);
  assert.deepEqual(result.installed.map(t=>[t.kind,t.revision]),[["desktop",18],["glass",17]]);
  assert.equal(rendererRevision(fixture(17)),17);
  writeFileSync(join(workbench,"workbench.glass.main.js"),fixture(18));
  assert.equal((await compat.runtimeRevisions()).outdated,false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test("optional native read type is registered only at a unique structural seam",()=>{
 const config={url:"http://127.0.0.1:28743",token:"test"};
 const type='Read=wire.makeMessageType("agent.v1.ReadArgs");';
 assert.match(patchSource(source+type,renderer,config),/case "ReadArgs":return Read;/);
 assert.doesNotMatch(patchSource(source,renderer,config),/case "ReadArgs":/);
 assert.doesNotMatch(patchSource(source+type+type,renderer,config),/case "ReadArgs":/);
 assert.doesNotMatch(patchSource(source,renderer,config),/case "ReadArgs":/);
});
