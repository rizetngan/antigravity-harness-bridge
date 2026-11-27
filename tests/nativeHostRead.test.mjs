import test from "node:test";
import assert from "node:assert/strict";
import { nativeReadCapability } from "../src/hosts/cursor/nativeRead.mjs";

const resource={name:"read-executor",symbol:Symbol.for("@anysphere/agent-exec/resource/read-executor")};
const ReadArgs={fromJson:(args,opts)=>{assert.equal(opts.ignoreUnknownFields,false);return args;}};
function fixture(value="UNSAVED_FIXTURE"){
 const calls=[], ctx={}, abortController=new AbortController();
 const executor={execute:async(context,args)=>{calls.push({context,args});return {result:{case:"success",value:{output:{case:"content",value}}}}}};
 const turn={ctx,abortController,resourceAccessor:{
  agentHostSessionOptionsBase:{__agLocalExecution:true,workspacePaths:["E:/Synthetic"]},
  entries:()=>[[resource,executor]],
  get:r=>r===resource?executor:undefined,
 }};
 return {calls,turn,ctx,executor};
}
test("delegate read to the originating native resource, not a new filesystem",async()=>{
 const a=fixture("A"),b=fixture("B");
 const ar=nativeReadCapability(a.turn,ReadArgs),br=nativeReadCapability(b.turn,ReadArgs);
 const [x,y]=await Promise.all([ar({path:"E:/Synthetic/a.txt",toolCallId:"a"}),br({path:"E:/Synthetic/b.txt",toolCallId:"b"})]);
 assert.deepEqual([x.content,y.content],["A","B"]);
 assert.equal(a.calls[0].context,a.ctx);assert.equal(b.calls[0].context,b.ctx);
 assert.equal(a.calls[0].args.toolCallId,"a");assert.equal(b.calls[0].args.toolCallId,"b");
});
test("requires local native scope and unambiguous native executor",()=>{
 const {turn,executor}=fixture();
 for(const locality of [false,undefined]){turn.resourceAccessor.agentHostSessionOptionsBase.__agLocalExecution=locality;assert.equal(nativeReadCapability(turn,ReadArgs),undefined);}
 turn.resourceAccessor.agentHostSessionOptionsBase.__agLocalExecution=true;
 turn.resourceAccessor.entries=()=>[[resource,executor],[resource,executor]];
 assert.equal(nativeReadCapability(turn,ReadArgs),undefined);
 turn.resourceAccessor.entries=()=>[[resource,executor]];
 turn.resourceAccessor.agentHostSessionOptionsBase.workspacePaths=[];
 assert.equal(nativeReadCapability(turn,ReadArgs),undefined);
});
test("native denial, non-text result, and truncation never fall back to disk",async()=>{
 const {turn,executor}=fixture();const read=nativeReadCapability(turn,ReadArgs);
 for(const result of [{case:"permissionDenied"},{case:"success",value:{output:{case:"data",value:new Uint8Array()}}},{case:"success",value:{output:{case:"content",value:"partial"},truncated:true}}]){
  executor.execute=async()=>({result});await assert.rejects(read({path:"E:/Synthetic/a",toolCallId:"a"}),/denied, unavailable or incomplete/);
 }
 turn.abortController.abort();await assert.rejects(read({path:"E:/Synthetic/a",toolCallId:"a"}),/cancelled/);
});

test("native redaction and request-scoped cancellation never leak a result",async()=>{
 const {turn,executor}=fixture();
 const read=nativeReadCapability(turn,ReadArgs);
 const req={path:"E:/Synthetic/a",toolCallId:"a"};
 executor.execute=async()=>({result:{case:"success",value:{output:{case:"content",value:"REDACTED"},redacted:true}}});
 await assert.rejects(read(req),/denied, unavailable or incomplete/);
 const controller=new AbortController();
 executor.execute=async()=>{controller.abort();return {result:{case:"success",value:{output:{case:"content",value:"LATE"}}}}};
 await assert.rejects(read(req,controller.signal),/cancelled/);
});
