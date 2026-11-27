import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, writeFile, realpath, rm, symlink, rename } from "node:fs/promises";
import { HostToolRouter } from "../src/core/HostToolRouter.ts";
import { sessionWorkspace } from "../src/gateway/workspacePolicy.ts";
import { nativeReadCapability } from "../src/hosts/cursor/nativeRead.mjs";

const identity = n => ({runId:"run-"+n,conversationId:"conversation-"+n,sessionId:"acp-"+n});
const request = (n,file="sentinel.txt",toolCallId="read-1") => ({...identity(n),path:file,toolCallId});
const resource={name:"read-executor",symbol:Symbol.for("@anysphere/agent-exec/resource/read-executor")};
const ReadArgs={fromJson:x=>x};
async function fixture(fn) {
 const temp=await mkdtemp(path.join(tmpdir(),"bridge-host-router-"));
 try{
  const [a,b]=await Promise.all(["A","B"].map(async n=>{
   const dir=path.join(temp,n);await mkdir(dir);await writeFile(path.join(dir,"sentinel.txt"),"DISK_"+n);return realpath(dir);
  }));
  const scope=dir=>sessionWorkspace({kind:"local",workspacePaths:[dir]},temp);
  await fn({a,b,temp,scope});
 }finally{await rm(temp,{recursive:true,force:true});}
}
function nativeFixture(root,text,authorize=async()=>true){
 const calls=[];
 const executor={execute:async(ctx,args)=>{calls.push({ctx,args});return {result:{case:"success",value:{output:{case:"content",value:text}}}}}};
 const ctx={};
 const turn={ctx,resourceAccessor:{agentHostSessionOptionsBase:{__agLocalExecution:true,workspacePaths:[root]},entries:()=>[[resource,executor]],get:r=>r===resource?executor:undefined}};
 return {calls,ctx,capability:{authorize,read:nativeReadCapability(turn,ReadArgs)}};
}
test("concurrent native turns use their own host adapter and return editor not disk content",()=>fixture(async({a,b,scope})=>{
 const router=new HostToolRouter(),one=nativeFixture(a,"EDITOR_A"),two=nativeFixture(b,"EDITOR_B");
 const closeA=router.bind(identity("a"),await scope(a),one.capability);
 const closeB=router.bind(identity("b"),await scope(b),two.capability);
 try{
  const result=await Promise.all([router.read(request("a")),router.read(request("b"))]);
  assert.deepEqual(result,[{content:"EDITOR_A"},{content:"EDITOR_B"}]);
  assert.equal(one.calls[0].ctx,one.ctx);assert.equal(two.calls[0].ctx,two.ctx);
  assert.equal(one.calls[0].args.path,path.join(a,"sentinel.txt"));
  assert.equal(two.calls[0].args.path,path.join(b,"sentinel.txt"));
  await assert.rejects(router.read({...request("a","sentinel.txt","new"),sessionId:identity("b").sessionId}),/matching active/);
  await assert.rejects(router.read(request("a",path.join(b,"sentinel.txt"),"outside")),/outside/);
  await assert.rejects(router.read(request("a")),/duplicate/);
  assert.equal(one.calls.length,1);assert.equal(two.calls.length,1);
 }finally{closeA();closeB();}
}));
test("native denial does not call the executor or fall back to disk",()=>fixture(async({a,scope})=>{
 const native=nativeFixture(a,"EDITOR_A",async()=>false),router=new HostToolRouter();
 const close=router.bind(identity("a"),await scope(a),native.capability);
 try{await assert.rejects(router.read(request("a")),/permission denied/);assert.equal(native.calls.length,0);}
 finally{close();}
}));
test("closed or cancelled turn cannot return a late result or route to another turn",()=>fixture(async({a,b,scope})=>{
 const router=new HostToolRouter(),controller=new AbortController();
 let release,started;
 const entered=new Promise(r=>started=r),pending=new Promise(r=>release=r);
 router.bind(identity("a"),await scope(a),{authorize:async()=>true,read:async()=>{started();await pending;return {content:"LATE"};}},controller.signal);
 const operation=router.read(request("a"));await entered;
 controller.abort();
 const two=nativeFixture(b,"EDITOR_B"),closeB=router.bind(identity("b"),await scope(b),two.capability);
 release();
 try{
  await assert.rejects(operation,/cancelled or closed/);
  await assert.rejects(router.read(request("a","sentinel.txt","later")),/matching active/);
  assert.deepEqual(await router.read(request("b")),{content:"EDITOR_B"});
 }finally{closeB();}
}));
test("duplicate upstream sessions, host conversations and remote workspaces are rejected",()=>fixture(async({a,temp,scope})=>{
 const router=new HostToolRouter(),native=nativeFixture(a,"EDITOR_A"),workspace=await scope(a);
 const close=router.bind(identity("a"),workspace,native.capability);
 try{
  assert.throws(()=>router.bind({...identity("b"),sessionId:identity("a").sessionId},workspace,native.capability),/already active/);
  assert.throws(()=>router.bind({...identity("b"),conversationId:identity("a").conversationId},workspace,native.capability),/already active/);
  assert.throws(()=>router.bind(identity("b"),{kind:"remote",cwd:temp,roots:[],toolsEnabled:false},native.capability),/verified local/);
 }finally{close();}
 const next=router.bind(identity("b"),workspace,native.capability);next();
}));
test("symlink escape and path substitution during approval never execute",()=>fixture(async({a,b,scope})=>{
 const outside=path.join(a,"outside");
 await symlink(b,outside,process.platform==="win32"?"junction":"dir");
 const router=new HostToolRouter(),native=nativeFixture(a,"EDITOR_A",async()=>{
  await rename(path.join(a,"sub"),path.join(a,"sub-old"));
  await symlink(b,path.join(a,"sub"),process.platform==="win32"?"junction":"dir");
  return true;
 });
 await mkdir(path.join(a,"sub"));await writeFile(path.join(a,"sub","sentinel.txt"),"ORIGINAL");
 const close=router.bind(identity("a"),await scope(a),native.capability);
 try{
  await assert.rejects(router.read(request("a","outside/sentinel.txt")),/outside/);
  await assert.rejects(router.read(request("a","sub/sentinel.txt","read-2")),/outside/);
  assert.equal(native.calls.length,0);
 }finally{close();}
}));
