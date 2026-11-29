import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { preferredModelKeys } from "../src/catalog/modelCatalog.ts";

const source = readFileSync(new URL("../src/renderer/renderer.js", import.meta.url), "utf8");
const model = { id: "gemini-test", name: "Gemini Test", variants: [{ id: "gemini-test", thinking: true }], reasoning: { effortValues: ["low","high"] } };
const userMessage = { text: "test", messageId: "user", mode: 1 };
function setup(events = [{ message: { interactionUpdate: { textDelta: { text: "ok" } } } }, { checkpoint: { userMessage, steps: [{ assistantMessage: { text: "ok" } }], state: { turns: [] }, mode: 1, modelName: "Gemini Test" } }, { done: true }], models = [model]) {
  const requests = [], updates = [], blobs = [], checkpoints = [];
  let enabled = true, online = true, timer;
  const storage = new Map();
  storage.set("antigravity-cursor.catalogue.v1.http://127.0.0.1:28743", JSON.stringify({ models }));
  const context = vm.createContext({
    console: { info(){}, warn(){} }, localStorage: { getItem: key => storage.get(key) ?? (key.endsWith(".provider") ? null : key.endsWith(".preferences") ? null : JSON.stringify({models:[model]})), setItem(key,value){storage.set(key,value);} }, crypto: webcrypto, AbortController, AbortSignal, Headers, TextDecoder, TextEncoder, btoa, atob, Uint8Array,
    setTimeout: fn => { timer=fn; return 1; }, clearTimeout(){},
    fetch: async (url, init) => {
      requests.push({ url, body: init.body ? JSON.parse(init.body) : undefined });
      if (!online) throw new TypeError("offline");
      if (url.endsWith("/mode")) return Response.json({ enabled });
      if (url.endsWith("/catalog")) return Response.json({ enabled, models: enabled ? models : [] });
      return new Response(url.endsWith("/start") ? events.map(v=>JSON.stringify(v)).join("\n")+"\n" : "");
    },
  });
  vm.runInContext(source.replace("__ANTIGRAVITY_BRIDGE_CONFIG__", JSON.stringify({url:"http://127.0.0.1:28743",token:"test",preferredModelKeys})), context);
  const bridge = context.__antigravityBridge;
  bridge.nativeType = type => ({ fromBinary: bytes => JSON.parse(new TextDecoder().decode(bytes)), fromJson: value => type === "AgentServerMessage" ?
    { message: value.interactionUpdate ? {case:"interactionUpdate",value:value.interactionUpdate} : {case:"conversationCheckpointUpdate",value:value.conversationCheckpointUpdate} } :
    { toBinary: () => new TextEncoder().encode(JSON.stringify(value)) } });
  const turn = {
    conversationId: "test", action: { userMessageAction: { userMessage } }, conversationState: { turns: [] },
    runOptions: { requestedModel: { modelId: "antigravity/gemini-test", parameters: [{id:"reasoning_effort",value:"high"}] } },
    ctx: {}, abortController: new AbortController(),
    blobStore: { setBlob: async (_, hash, bytes) => blobs.push({hash,bytes}), flush: async()=>{} },
    interactionListener: { sendUpdate: async (_, value) => updates.push(value) },
    checkpointHandler: { handleCheckpoint: async (_, value) => checkpoints.push(value) },
  };
  let nativeCalls=0;
  const strategy=bridge.wrapExecutionStrategy({executeTurn: async()=>{nativeCalls++}});
  return {strategy, turn, requests, updates, blobs, checkpoints, bridge, nativeCalls:()=>nativeCalls, async switchMode(value){await new Promise(r=>setImmediate(r)); enabled=value; await timer();}, async disconnect(){online=false; await timer();}, storage};
}
test("routes selected Antigravity turns directly to ACP and writes native checkpoint", async()=>{
  const t=setup();
  await t.strategy.executeTurn(t.turn);
  assert.equal(t.nativeCalls(),0);
  const start=t.requests.find(r=>r.url.endsWith("/start"));
  assert.equal(start.body.first.runRequest.requestedModel.modelId,"antigravity/gemini-test");
  assert.equal(start.body.first.runRequest.requestedModel.parameters[0].value,"high");
  assert.equal(t.updates[0].textDelta.text,"ok");
  assert.equal(t.blobs.length,3);
  assert.equal(t.checkpoints[0].turns.length,1);
});
test("leaves ordinary Cursor models on the original strategy", async()=>{
  const t=setup();
  t.turn.runOptions.requestedModel.modelId="cursor-model";
  await t.switchMode(false);
  await t.strategy.executeTurn(t.turn);
  assert.equal(t.nativeCalls(),1);
  assert.equal(t.requests.filter(r=>r.url.endsWith("/start")).length,0);
});

test("forwards Cursor image bytes once and preserves the native attachment checkpoint", async () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
  const selectedImages = [
    { data, uuid: "inline" },
    { blobIdWithData: { data: Uint8Array.from(Buffer.from(data, "base64")) }, mimeType: "image/png" },
    { blob_id: "AQI=", mime_type: "image/png" },
  ];
  const { bridge, turn, strategy, requests, blobs } = setup(undefined, [{ ...model, supportsImages: true }]);
  assert.equal(bridge.mergeModels({}, [])[0].supportsImages, true);
  const selectedContext = { selectedImages, extraContext: ["local only"] };
  turn.action.userMessageAction.userMessage = { ...userMessage, selectedContext };
  turn.blobStore.getBlob = async (ctx, ref) => {
    assert.equal(ctx, turn.ctx);
    assert.deepEqual([...ref], [1, 2]);
    return Uint8Array.from(Buffer.from(data, "base64"));
  };
  await strategy.executeTurn(turn);
  const { body } = requests.find(request => request.url.endsWith("/start"));
  assert.deepEqual(body.images, Array.from({ length: 3 }, () => ({ data, mimeType: "image/png" })));
  assert.equal(body.first.runRequest.action.userMessageAction.userMessage.selectedContext, undefined);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(blobs[0].bytes)).selectedContext, JSON.parse(JSON.stringify(selectedContext)));
});

test("reports unsupported formats, unavailable references, and oversize images before sending", async () => {
  const oversized = new Uint8Array(10 * 1024 * 1024 + 1);
  for (const [image, expected] of [
    [{ data: "YQ==", mimeType: "image/svg+xml" }, /仅支持/],
    [{ promptUploadRef: { id: "remote" } }, /没有可读取的数据/],
    [{ data: oversized, mimeType: "image/png" }, /10 MB/],
  ]) {
    const t = setup(undefined, [{ ...model, supportsImages: true }]);
    t.turn.action.userMessageAction.userMessage = { ...userMessage, selected_context: { selected_images: [image] } };
    await assert.rejects(t.strategy.executeTurn(t.turn), expected);
    assert.equal(t.requests.some(request => request.url.endsWith("/start")), false);
  }
  const t = setup();
  assert.equal(t.bridge.mergeModels({}, [])[0].supportsImages, false);
  t.turn.action.userMessageAction.userMessage = { ...userMessage, selectedContext: { selectedImages: [{ data: "YQ==" }] } };
  await assert.rejects(t.strategy.executeTurn(t.turn), /不支持图片输入/);
});
test("ACP failure is surfaced without falling back", async()=>{
  const t=setup([{error:"provider unavailable"}]);
  await assert.rejects(t.strategy.executeTurn(t.turn), /provider unavailable/);
  assert.equal(t.nativeCalls(),0);
  assert.equal(t.checkpoints.length,0);
});
test("incomplete stream cannot be reported as success", async()=>{
  const t=setup([{done:true}]);
  await assert.rejects(t.strategy.executeTurn(t.turn), /complete checkpoint/);
  assert.equal(t.nativeCalls(),0);
});


test("imports current native turn's visible history without transferring reasoning or root blobs", async()=>{
  const t=setup();
  const data = new Map([
    [1, {agentConversationTurn:{userMessage:"Ag==",steps:["Aw==","BA==","BQ=="]}}],
    [2, {text:"Remember the blue kite",images:[]}],
    [3, {assistantMessage:{text:"I remember."}}],
    [4, {thinkingMessage:{text:"PRIVATE_THOUGHT_MUST_NOT_LEAVE"}}],
    [5, {toolCall:{mcpToolCall:{args:{name:"sensitive details"}}}}],
  ]);
  t.turn.conversationState={turns:["AQ=="],rootPromptMessagesJson:["PRIVATE_ROOT"]};
  t.turn.blobStore.getBlob=async (_,ref)=>new TextEncoder().encode(JSON.stringify(data.get(ref[0])));
  await t.strategy.executeTurn(t.turn);
  const body=t.requests.find(r=>r.url.endsWith("/start")).body;
  assert.equal(body.history.entries.length,2);
  assert.equal(body.history.entries[0].text,"Remember the blue kite");
  assert.equal(body.history.entries[1].text,"I remember.");
  assert.equal(body.history.entries[1].toolResults[0].name,"mcpToolCall");
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE_THOUGHT|PRIVATE_ROOT|sensitive details/);
  assert.equal(t.checkpoints[0].turns.length,2);
});

test("fails closed when a native history blob cannot be loaded",async()=>{
  const t=setup();
  t.turn.conversationState={turns:["AQ=="]};
  t.turn.blobStore.getBlob=async()=>undefined;
  await assert.rejects(t.strategy.executeTurn(t.turn),/history blob is unavailable/);
  assert.equal(t.requests.filter(r=>r.url.endsWith("/start")).length,0);
});

test("restores model metadata before network catalogue loads, never accepts unknown or blocked models",()=>{
  const {bridge}=setup();
  assert.equal(bridge.registeredModel("antigravity/gemini-test[reasoning_effort=high]",()=>false),true);
  assert.equal(bridge.registeredModel("antigravity/gemini-test[reasoning_effort=not-offered]",()=>false),false);
  assert.equal(bridge.registeredModel("antigravity/unknown",()=>false),false);
  assert.equal(bridge.registeredModel("antigravity/gemini-test",()=>true),false);
  assert.equal(bridge.registeredModel("cursor-native",()=>false),false);
});

test("keeps model labels stable when the service goes offline and refreshes reactive catalogue on reconnection", async()=>{
  let online=false, now=10000, revision=0, reads=0, bumps=0;
  let timer;
  const context=vm.createContext({
    console:{info(){},warn(){}}, AbortSignal, Headers,
    Date:class extends Date {static now(){return now;}},
    localStorage:{getItem:()=>JSON.stringify({models:[model]}),setItem(){}},
    setTimeout:fn=>{timer=fn;return 1;},clearTimeout(){},
    fetch:async()=>{if(!online)throw new Error("stopped");return Response.json({enabled:true,models:[model],revision});},
  });
  vm.runInContext(source.replace("__ANTIGRAVITY_BRIDGE_CONFIG__",JSON.stringify({url:"http://127.0.0.1:28743",token:"test"})),context);
  const bridge=context.__antigravityBridge;
  const service={reactiveStorageService:{availableModelsCatalogRevision(){reads++;},bumpAvailableModelsCatalogRevision(){bumps++;}}};
  const names=()=>Array.from(bridge.mergeModels(service,[]),m=>m.variants[0].displayName);
  const cached=names();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(bridge.catalogueStatus(),"unavailable");
  assert.deepEqual(names(),cached);
  online=true;revision=1;now+=3000;
  await timer();
  assert.equal(bridge.catalogueStatus(),"connected");
  assert.deepEqual(names(),cached);
  assert.ok(bumps>=1);
  online=false;now+=3000;
  await timer();
  assert.equal(bridge.catalogueStatus(),"unavailable");
  assert.deepEqual(names(),cached);
  assert.ok(reads>=3);
});

test("uses a native Antigravity badge with clean picker labels and distinct trigger text", async()=>{
  const t=setup();
  const native={name:"gemini-test",clientDisplayName:"Gemini Test",defaultOn:true};
  const entries=t.bridge.mergeModels({},[native]);
  assert.equal(entries[0],native);
  const entry=entries[1];
  assert.equal(entry.name,"antigravity/gemini-test");
  assert.equal(entry.vendorName,"Antigravity");
  assert.equal(entry.clientDisplayName,"Gemini Test");
  assert.deepEqual(JSON.parse(JSON.stringify(entry.modelPickerBadges)), [{label:"Antigravity",variant:2,dismissOnSelection:false}]);
  assert.equal(entry.inputboxShortModelName,"Gemini Test\u00b7Antigravity");
  assert.equal(entry.variants[1].displayName,"Gemini Test \u00b7 High");
  assert.equal(entry.variants[1].displayNameOutsidePicker,"Gemini Test\u00b7Antigravity \u00b7 High");
  assert.equal(entry.variants[1].variantStringRepresentation,"antigravity/gemini-test[reasoning_effort=high]");
  await t.strategy.executeTurn(t.turn);
  const req=t.requests.find(r=>r.url.endsWith("/start")).body.first.runRequest;
  assert.equal(req.modelDetails.displayName,"Gemini Test");
  assert.equal(req.requestedModel.modelId,"antigravity/gemini-test");
});

test("prioritizes the available Gemini 4 families and keeps the remaining picker rows stable", () => {
  const models = [
    {id:"orchestrator", name:"Orchestrator"}, {id:"Gemini_4_Hydrogen", name:"Hydrogen"},
    {id:"claude-sonnet", name:"Claude Sonnet"}, {id:"gemini-4-argon", name:"Gemini 4 Argon"},
    {id:"neon-alias", name:"Gemini 4 Neon"}, {id:"GeMiNi-4-CARBON", name:"Carbon"},
  ].map(value => ({ ...value, variants: [{ id: value.id }] }));
  const desired = ["neon-alias", "GeMiNi-4-CARBON", "gemini-4-argon", "Gemini_4_Hydrogen", "orchestrator", "claude-sonnet"];
  for (const available of [models, models.filter(m => m.id !== "gemini-4-argon")]) {
    const { bridge } = setup(undefined, available);
    const native = { name: "native", defaultOn: true, namedModelSectionIndex: 0 };
    const auto = { name: "default", defaultOn: true, namedModelSectionIndex: -1 };
    const entries = bridge.mergeModels({}, [native, auto]);
    const expected = desired.filter(id => available.some(m => m.id === id)).map(id => "antigravity/" + id);
    const visible = bridge.filterVisibleModels(entries);
    assert.deepEqual(Array.from(visible, m => m.name), [...expected, native.name, auto.name]);
    assert.deepEqual(Array.from(bridge.preferredVisibleIds([native.name, auto.name], [...entries].reverse())), [...expected, native.name, auto.name]);
    assert.ok(visible.slice(0, expected.length).every(m => m.namedModelSectionIndex < auto.namedModelSectionIndex));
    assert.equal(visible.at(-2), native);
    assert.equal(visible.at(-1), auto);
  }
});

test("moves the existing Auto row below the Antigravity group and preserves the other native controls", () => {
  const { bridge } = setup();
  const toggles = { id: "toggles", items: ["auto", "multi-model"] };
  const native = { id: "promoted", items: [{ name: "cursor-native" }] };
  const antigravity = { id: "leading", items: [{ name: "antigravity/gemini-test" }] };
  const groups = [toggles, antigravity, native];
  const sorted = bridge.orderPickerGroups(groups);
  assert.deepEqual(Array.from(sorted.flatMap(group => group.items)), ["multi-model", antigravity.items[0], "auto", native.items[0]]);
  assert.deepEqual(toggles.items, ["auto", "multi-model"]);
  assert.equal(sorted[1], antigravity);
  assert.equal(sorted[3], native);
  const nativeOnly = [toggles, native];
  assert.equal(bridge.orderPickerGroups(nativeOnly), nativeOnly);
  assert.equal(bridge.pickerMenuWidth(antigravity.items), 344);
  assert.equal(bridge.pickerMenuWidth(antigravity.items, 400), 400);
  assert.equal(bridge.pickerMenuWidth(native.items), undefined);
});

test("orders Antigravity first without changing the native default or forwarding Antigravity turns to Cursor",async()=>{
  const t=setup();
  const native={name:"gemini-test",clientDisplayName:"Gemini Test",defaultOn:true};
  const auto={name:"default",defaultOn:true};
  const config={modelName:"gemini-test"};
  let preferenceWrites=0;
  const service={
    getStoredModelConfig:()=>config, setModelConfig:()=>{preferenceWrites++;},
    reactiveStorageService:{availableModelsCatalogRevision(){},bumpAvailableModelsCatalogRevision(){}},
  };
  const merged=()=>t.bridge.mergeModels(service,[native,auto]);
  const visible=()=>Array.from(t.bridge.filterVisibleModels(merged()),m=>m.name);
  const ids=()=>Array.from(t.bridge.preferredVisibleIds(["default","gemini-test"],merged()));
  const nativeTurn={...t.turn,runOptions:{requestedModel:{modelId:"gemini-test"}},modelDetails:{displayModelId:"antigravity/gemini-test"}};
  const autoTurn={...t.turn,runOptions:{requestedModel:{modelId:"default"}}};
  assert.deepEqual(Array.from(merged(),m=>m.name),["gemini-test","default","antigravity/gemini-test"]);
  assert.deepEqual(visible(),["antigravity/gemini-test","gemini-test","default"]);
  assert.deepEqual(ids(),["antigravity/gemini-test","default","gemini-test"]);
  await t.strategy.executeTurn(nativeTurn);
  assert.equal(t.nativeCalls(),1);
  await t.switchMode(false);
  assert.equal(t.bridge.catalogueStatus(),"paused");
  assert.deepEqual(visible(),["gemini-test","default"]);
  assert.deepEqual(ids(),["default","gemini-test"]);
  await t.strategy.executeTurn(autoTurn);
  await assert.rejects(t.strategy.executeTurn(t.turn),/service is stopped/);
  assert.equal(t.nativeCalls(),2);
  await t.switchMode(true);
  assert.deepEqual(visible(),["antigravity/gemini-test","gemini-test","default"]);
  await t.disconnect();
  assert.equal(t.bridge.catalogueStatus(),"unavailable");
  assert.deepEqual(visible(),["gemini-test","default"]);
  await t.strategy.executeTurn(nativeTurn);
  await assert.rejects(t.strategy.executeTurn(t.turn),/service is unavailable/);
  assert.equal(t.nativeCalls(),3);
  assert.equal(preferenceWrites,0);
  assert.equal(t.requests.filter(r=>r.url.endsWith("/start")).length,0);
});

test("legacy RPC passes through native models and Auto without consulting Antigravity",async()=>{
  const t=setup();
  const service={typeName:"agent.v1.AgentService",methods:{}};
  const native=[];
  const client=t.bridge.wrapClient({async *run(input){for await(const record of input)native.push(record);yield "native";}},service);
  const run=async modelId=>{
    const input=(async function*(){
      yield {clientEvent:true};
      yield {runRequest:{requestedModel:{modelId}}};
    })();
    const result=[];
    for await(const update of client.run(input))result.push(update);
    return result;
  };
  assert.deepEqual(await run("default"),["native"]);
  await t.switchMode(false);
  assert.deepEqual(await run("cursor-model"),["native"]);
  await assert.rejects(run("antigravity/gemini-test"),/service is stopped/);
  assert.equal(native.length,4);
});

test("legacy RPC fetches an image blob through Cursor KV before starting the bridge turn", async () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
  const t = setup([{ done: true }], [{ ...model, supportsImages: true }]);
  const service = { typeName: "agent.v1.AgentService", methods: { run: { O: { fromJson: value => value } } } };
  const client = t.bridge.wrapClient({ run() { assert.fail("Image went to Cursor instead of Antigravity"); } }, service);
  let requestId;
  const input = (async function* () {
    yield { runRequest: {
      requestedModel: { modelId: "antigravity/gemini-test" },
      action: { userMessageAction: { userMessage: {
        selectedContext: { selectedImages: [{ blobId: "AQI=" }] },
      } } },
    } };
    yield { kvClientMessage: { id: requestId, getBlobResult: { blobData: data } } };
  })();
  const stream = client.run(input);
  const get = (await stream.next()).value.kvServerMessage;
  requestId = get.id;
  assert.equal(get.getBlobArgs.blobId, "AQI=");
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(t.requests.find(request => request.url.endsWith("/start")).body.images, [{ data, mimeType: "image/png" }]);
});

test("RPC model lookups put Antigravity first and preserve native records",async()=>{
  const t=setup();
  const native={name:"gemini-test"};
  const auto={name:"default"};
  const source=()=>({models:[native,{name:"antigravity/gemini-test"},auto],modelNames:["gemini-test","default"]});
  for(const [typeName,method] of [["aiserver.v1.AiService","availableModels"],["agent.v1.AgentService","getUsableModels"]]){
    const service={typeName,methods:{[method]:{O:{fromJson:value=>value}}}};
    const client=t.bridge.wrapClient({[method]:async()=>source()},service);
    const result=await client[method]();
    assert.equal(result.models[0].modelId || result.models[0].name,"antigravity/gemini-test");
    assert.equal(result.models[1],native);
    assert.equal(result.models[2],auto);
    assert.equal(result.models.length,3);
  }
});

test("legacy protobuf decoders may ignore the Antigravity badge while retaining route identity", async () => {
  const { bridge } = setup();
  const client = bridge.wrapClient({ availableModels: async () => ({ models: [] }) }, {
    typeName: "aiserver.v1.AiService",
    methods: { availableModels: { O: { fromJson(value, options) {
      assert.equal(options.ignoreUnknownFields, true);
      return { ...value, models: value.models.map(({ modelPickerBadges, ...entry }) => entry) };
    } } } },
  });
  const { models } = await client.availableModels();
  assert.equal(models[0].clientDisplayName, "Gemini Test");
  assert.equal(models[0].name, "antigravity/gemini-test");
  assert.equal(models[0].modelPickerBadges, undefined);
});

function nativeAccessor(options, names = ["read-executor", "write-executor", "shell-executor", "ls-executor"]) {
  const resources = new Map(names.map(name => [
    { name, symbol: Symbol.for("@anysphere/agent-exec/resource/" + name) },
    { execute: () => assert.fail("Workspace-routing fixture should not execute tools") },
  ]));
  return { agentHostSessionOptionsBase: options, entries: () => resources.entries(), get: slot => resources.get(slot) };
}

test("forwards current native roots, not history, main repo, permissions or host window",async()=>{
 const t=setup();
 t.turn.resourceAccessor=nativeAccessor({__agLocalExecution:true,workspacePaths:["D:/Worktree","D:/Second"],worktreeMainPath:"D:/Main",owningProject:{projectAgentId:"a"},getPermissions(){throw Error("must not invoke or export permission callback")}});
 t.turn.conversationState.previousWorkspaceUris=["file:///D:/Other"];
 await t.strategy.executeTurn(t.turn);
 const body=t.requests.find(r=>r.url.endsWith("/start")).body;
 assert.deepEqual(body.execution,{kind:"local",workspacePaths:["D:/Worktree","D:/Second"]});
 assert.doesNotMatch(JSON.stringify(body),/D:\/Main|D:\/Other|projectAgentId|getPermissions/);
});
test("each native turn supplies its own roots, including empty, remote and unknown",async()=>{
 const t=setup();
 for(const [options,expected] of [
   [{__agLocalExecution:true,workspacePaths:["D:/A"]},{kind:"local",workspacePaths:["D:/A"]}],
   [{__agLocalExecution:true,workspacePaths:["D:/B"]},{kind:"local",workspacePaths:["D:/B"]}],
   [{__agLocalExecution:true,workspacePaths:[]},{kind:"none"}],
   [{__agLocalExecution:false,workspacePaths:["D:/A"]},{kind:"remote"}],
   [{workspacePaths:["D:/A"]},{kind:"unknown"}],
   [undefined,{kind:"unknown"}],
 ]){
   t.turn.resourceAccessor=nativeAccessor(options);
   await t.strategy.executeTurn(t.turn);
   assert.deepEqual(t.requests.filter(r=>r.url.endsWith("/start")).at(-1).body.execution,expected);
 }
});

test("verified local native turns report unregistered or missing executors before making a request", async () => {
  const options = { __agLocalExecution: true, workspacePaths: ["D:/A"] };
  for (const [names, expected] of [
    [[], /provider_unregistered.*read_file, write_file\/edit_file, run_terminal_command, list_directory/],
    [["read-executor", "write-executor", "ls-executor"], /native_executors_missing.*run_terminal_command/],
  ]) {
    const t = setup();
    t.turn.resourceAccessor = nativeAccessor(options, names);
    await assert.rejects(t.strategy.executeTurn(t.turn), expected);
    assert.equal(t.requests.some(r => r.url.endsWith("/start")), false);
  }
});

test("empty and remote Cursor windows advertise chat-only capabilities even with executor slots", async () => {
  for (const options of [
    { __agLocalExecution: false, workspacePaths: ["D:/Remote"] },
    { __agLocalExecution: true, workspacePaths: [] },
  ]) {
    const t = setup();
    t.turn.resourceAccessor = nativeAccessor(options);
    await t.strategy.executeTurn(t.turn);
    const { hostCapabilities } = t.requests.find(r => r.url.endsWith("/start")).body;
    assert.deepEqual(hostCapabilities, {
      nativeTools: [], providerPresent: false, isLocal: false, hasResourceAccessor: true,
      availableTools: [], missingRequired: [], missingOptional: [],
    });
  }
});
