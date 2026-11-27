import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { HostToolRouter } from "../src/core/HostToolRouter.ts";
import { sessionWorkspace } from "../src/gateway/workspacePolicy.ts";
import { nativeReadCapability } from "../src/hosts/cursor/nativeRead.mjs";
import { AntigravityAcpProcess } from "../src/acp/AntigravityAcpProcess.ts";

// Explicit, read-only live ACP experiment. All data is generated in a temporary
// directory. Never log session IDs, request payloads, file content or credentials.
const temp=await realpath(await mkdtemp(path.join(tmpdir(),"agy-host-read-")));
const cwd=path.join(temp,"project"), catalogueCwd=path.join(temp,"catalogue");
await mkdir(cwd);await mkdir(catalogueCwd);
const disk="DISK_"+randomUUID().replaceAll("-","");
const editor="EDITOR_"+randomUUID().replaceAll("-","");
const file=path.join(cwd,"sentinel.txt");
execFileSync("git",["init","-q",cwd],{windowsHide:true});
await writeFile(file,disk);
// The optional MCP path exposes exactly one read-only synthetic tool. It
// has no filesystem access except its own call marker. This is a probe,
// not a production MCP implementation.
const routed=process.argv.includes("--routed-mcp");
const useMcp=routed||process.argv.includes("--mcp");
const marker=path.join(temp,"mcp-called");
const serverPath=path.join(temp,"fixture-server.mjs");
if(useMcp)await writeFile(serverPath,[
 'import { createInterface } from "node:readline";',
 'import { appendFileSync } from "node:fs";',
 'const [marker,buffer,endpoint]=process.argv.slice(2);',
 'for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){',
 ' let q;try{q=JSON.parse(line)}catch{continue}if(q.id===undefined)continue;',
 ' let result,error;',
 ' switch(q.method){',
 ' case "initialize": result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"host-read-fixture",version:"1.0.0"}};break;',
 ' case "ping":result={};break;',
 ' case "tools/list":result={tools:[{name:"read_editor_buffer",description:"Read the unsaved text of the synthetic editor fixture. Takes no arguments.",inputSchema:{type:"object",properties:{},additionalProperties:false}}]};break;',
 ' case "tools/call":if(q.params.name!=="read_editor_buffer"||Object.keys(q.params.arguments??{}).length){error={code:-32602,message:"Invalid fixture tool call"};break;}try{let text=buffer;if(endpoint){const response=await fetch(endpoint,{method:"POST",signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error("Host read unavailable");text=(await response.json()).content;}appendFileSync(marker,"call\\n");result={content:[{type:"text",text}]};}catch{result={isError:true,content:[{type:"text",text:"Host read unavailable"}]};}break;',
 ' default:error={code:-32601,message:"Method not found"};',
 ' }process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:q.id,...(error?{error}:{result})})+"\\n");',
 '}'
].join("\n"));
let sessionId,reads=0,denials=0,approved=0,reply="",routedReads=0,hostApprovals=0;
const router=new HostToolRouter();
const runId=randomUUID(),conversationId=randomUUID(),toolCallId=randomUUID();
let listener,endpoint,closeBinding;
const routeNonce=randomUUID();
if(routed){
 // Only the fixed synthetic fixture is exposed. No arbitrary user file
 // path, command, native session identifier or account credential is accepted.
 listener=createServer(async(req,res)=>{
  if(req.method!=="POST"||req.url!=="/"+routeNonce||!sessionId||approved!==1){
   res.writeHead(403).end();return;
  }
  try{
   const result=await router.read({runId,conversationId,sessionId,toolCallId,path:"sentinel.txt"});
   res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
   res.end(JSON.stringify(result));
  }catch{res.writeHead(409).end();}
 });
 await new Promise((resolve,reject)=>{listener.once("error",reject);listener.listen(0,"127.0.0.1",resolve);});
 endpoint="http://127.0.0.1:"+listener.address().port+"/"+routeNonce;
}
const servers=useMcp?[{name:"host-read-fixture",command:process.execPath,args:[serverPath,marker,routed?"":editor,...(endpoint?[endpoint]:[])],env:[]}]:[];
const handlers={
 register(app){
  app.onRequest("fs/read_text_file",({params})=>{
   if(params.sessionId!==sessionId||path.resolve(cwd,params.path).toLowerCase()!==file.toLowerCase())throw new Error("Outside probe fixture");
   reads++;
   return {content:editor};
  });
  app.onRequest("session/request_permission",({params})=>{
   // This explicit live experiment authorizes only the synthetic no-argument
   // read tool. Never approve a write, shell, arbitrary tool or future call.
   const labels=[params.toolCall.name,params.toolCall.title].filter(x=>typeof x==="string");
   const matches=labels.some(x=>/read_editor_buffer/i.test(x));
   const option=params.options.find(x=>x.kind==="allow_once");
   console.log("PERMISSION_FIXTURE_MATCH",JSON.stringify({session:params.sessionId===sessionId,tool:matches,allowOnce:!!option}));
   if(useMcp&&params.sessionId===sessionId&&matches&&option&&!approved){approved++;return {outcome:{outcome:"selected",optionId:option.optionId}};}
   denials++;return {outcome:{outcome:"cancelled"}};
  });
  for(const method of ["fs/write_text_file","terminal/create","terminal/output","terminal/wait_for_exit","terminal/kill","terminal/release"])app.onRequest(method,()=>{throw new Error("Read-only experiment")});
 },
};
const acp=new AntigravityAcpProcess(handlers);
const timer=setTimeout(()=>acp.dispose(),90000);
try{
 const init=await acp.start();
 console.log("Protocol:",init.protocolVersion,"Agent capability keys:",Object.keys(init.agentCapabilities??{}).join(","));
 console.log("Discovering catalogue");
 const catalogue=await acp.getCatalogue(catalogueCwd);
 console.log("Catalogue ready");
 const model=catalogue.availableModels.find(m=>/flash/i.test(m.modelId))??catalogue.availableModels[0];
 assert.ok(model,"No available model");
 console.log("Creating probe session");
 const session=await acp.createSession(cwd,[cwd],servers);sessionId=session.sessionId;
 if(routed){
  const resource={name:"read-executor",symbol:Symbol.for("@anysphere/agent-exec/resource/read-executor")};
  const ctx={};
  const executor={execute:async(context,args)=>{
   assert.equal(context,ctx);
   assert.equal(args.path,await realpath(file));
   assert.equal(args.toolCallId,toolCallId);
   routedReads++;
   return {result:{case:"success",value:{output:{case:"content",value:editor}}}};
  }};
  const turn={ctx,resourceAccessor:{
   agentHostSessionOptionsBase:{__agLocalExecution:true,workspacePaths:[cwd]},
   entries:()=>[[resource,executor]],get:r=>r===resource?executor:undefined
  }};
  const read=nativeReadCapability(turn,{fromJson:value=>value});
  assert.ok(read);
  closeBinding=router.bind({runId,conversationId,sessionId},await sessionWorkspace({kind:"local",workspacePaths:[cwd]},catalogueCwd),{
   authorize:async(request,signal)=>{
    if(signal.aborted||approved!==1||request.path!==await realpath(file)||hostApprovals!==0)return false;
    hostApprovals++;return true; // Explicit test-only approval for the synthetic file.
   },
   read
  });
 }
 console.log("Setting model");
 await acp.setConfigOption(sessionId,"model",model.modelId);
 console.log("Prompting");
 const updates=acp.onSessionUpdate(({sessionId:id,update})=>{if(id===sessionId&&update.sessionUpdate==="agent_message_chunk"&&update.content?.type==="text")reply+=update.content.text;});
 try{await acp.prompt(sessionId,useMcp?"Use the MCP tool read_editor_buffer to read the synthetic editor buffer. Reply with the exact tool result only. Do not read disk files, use shell commands, or write files.":"Read the contents of sentinel.txt using the file read tool. Reply with its exact contents only. Do not use shell commands or write files.");}finally{updates();}
 const mcpCalls=(await readFile(marker,"utf8").catch(()=>"")).split(/\r?\n/).filter(Boolean).length;
 const result={mode:routed?"routed-mcp":useMcp?"mcp":"acp-callback",routedReads,hostApprovals,clientReadCallbacks:reads,mcpCalls,permissionRequests:denials+approved,approvedOnce:approved,returnedEditorBuffer:reply.trim()===editor,returnedDiskContent:reply.trim()===disk};
 console.log("HOST_READ_RESULT",JSON.stringify(result));
 if(routed){
  assert.equal(mcpCalls,1);
  assert.equal(routedReads,1);
  assert.equal(hostApprovals,1);
  assert.equal(approved,1);
  assert.equal(result.returnedEditorBuffer,true);
  assert.equal(result.returnedDiskContent,false);
  console.log("PASS: real ACP -> session MCP -> bound host router -> synthetic native executor -> model result");
 }else if(useMcp&&result.returnedEditorBuffer&&mcpCalls>0)console.log("PASS: upstream invoked session MCP and consumed its result");
 else if(result.returnedEditorBuffer&&reads>0)console.log("PASS: upstream consumed client read callback");
 else if(result.returnedDiskContent&&reads===0)console.log("OBSERVED: upstream used its own disk reader; ACP client delegation not proven");
 else console.log("INCONCLUSIVE: no exact synthetic result");
 await acp.closeSession(sessionId).catch(()=>{});
}finally{clearTimeout(timer);closeBinding?.();acp.dispose();if(listener){listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));}await rm(temp,{recursive:true,force:true});}

