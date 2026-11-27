import test from "node:test";
import assert from "node:assert/strict";
import { createNativeReadLifecycle } from "../src/hosts/cursor/nativeReadLifecycle.mjs";

const request={path:"E:/Synthetic/sentinel.txt",toolCallId:"native-read-1"};
function fixture(approve=async()=>({approved:true}), execute=async()=>({content:"EDITOR"})){
 const sequence=[],events=[];
 const read=createNativeReadLifecycle({
  emit:async event=>{events.push(event);sequence.push(Object.keys(event.interactionUpdate)[0]);},
  requestApproval:async (req,signal)=>{
   sequence.push("approval");
   assert.deepEqual(req,{toolCallId:request.toolCallId,operation:{type:"read",details:{path:request.path}}});
   assert.equal(events[0].interactionUpdate.toolCallStarted.callId,request.toolCallId);
   return approve(req,signal);
  },
  read:async(req,signal)=>{sequence.push("read");assert.deepEqual(req,request);return execute(req,signal);},
 });
 return {read,sequence,events};
}
test("native read bubble precedes approval and uses one call id through completion",async()=>{
 const f=fixture();
 assert.deepEqual(await f.read(request),{content:"EDITOR"});
 assert.deepEqual(f.sequence,["toolCallStarted","approval","read","toolCallCompleted"]);
 const start=f.events[0].interactionUpdate.toolCallStarted;
 const end=f.events[1].interactionUpdate.toolCallCompleted;
 assert.equal(start.callId,end.callId);
 assert.deepEqual(start.toolCall.readToolCall.args,{path:request.path});
 assert.equal(end.toolCall.readToolCall.result.success.content,"EDITOR");
 assert.equal(start.toolCall.mcpToolCall,undefined);
});
test("native denial is terminal and produces an error card, not a success",async()=>{
 const f=fixture(async()=>({approved:false}));
 await assert.rejects(f.read(request),/permission denied/);
 assert.deepEqual(f.sequence,["toolCallStarted","approval","toolCallCompleted"]);
 assert.ok(f.events[1].interactionUpdate.toolCallCompleted.toolCall.readToolCall.result.error);
});
test("cancelled approval never starts native read",async()=>{
 const controller=new AbortController();
 const f=fixture(async()=>{controller.abort();return {approved:true};});
 await assert.rejects(f.read(request,controller.signal),/cancelled/);
 assert.deepEqual(f.sequence,["toolCallStarted","approval","toolCallCompleted"]);
});
test("native read failure cannot appear as a completed successful tool",async()=>{
 const f=fixture(undefined,async()=>{throw new Error("PRIVATE_FILE_CONTENT");});
 await assert.rejects(f.read(request),/Native read unavailable/);
 const result=f.events[1].interactionUpdate.toolCallCompleted.toolCall.readToolCall.result;
 assert.equal(result.success,undefined);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_FILE_CONTENT/);
});
test("abort during read discards returned content and settles failure",async()=>{
 const controller=new AbortController();
 const f=fixture(undefined,async()=>{controller.abort();return {content:"LATE"};});
 await assert.rejects(f.read(request,controller.signal),/cancelled/);
 assert.doesNotMatch(JSON.stringify(f.events),/LATE/);
});
