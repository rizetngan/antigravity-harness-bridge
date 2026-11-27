import assert from "node:assert/strict";
import { createServer } from "node:http";
import { HostToolRouter } from "../src/core/HostToolRouter.ts";
import { sessionWorkspace } from "../src/gateway/workspacePolicy.ts";
import { nativeReadCapability } from "../src/hosts/cursor/nativeRead.mjs";
import { createNativeReadLifecycle } from "../src/hosts/cursor/nativeReadLifecycle.mjs";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import path from "node:path";
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { resolveAgyExecutable } from "../src/platform.ts";

// Test only official custom agent behavior. No edits to global configuration,
// no native host patch, no real source file reads, no permission auto-approval.
async function runProbe(args,router,label){
const routed=args.includes("--routed");
const temp=await realpath(await mkdtemp(path.join(tmpdir(),"agy-agent-policy-")));
const cwd=path.join(temp,"bootstrap");
await mkdir(cwd);
const name="bridge-read-fixture", marker="AGENT_"+randomUUID().replaceAll("-",""),
  disk="DISK_"+randomUUID().replaceAll("-",""), editor="EDITOR_"+randomUUID().replaceAll("-","");
const workspaceEager=args.includes("--workspace-eager");
const agentEager=args.includes("--agent-eager");
const separateProject=args.includes("--separate-project");
if(separateProject&&!agentEager)throw new Error("Separate project requires --agent-eager");
const projectCwd=separateProject?path.join(temp,"task-project"):cwd;
const useMcp=workspaceEager||agentEager||args.includes("--mcp");
const fixtureName="host_policy_fixture";
const inheritMcp=workspaceEager||args.includes("--inherit-mcp");
const markerFile=path.join(cwd,"mcp-called"),serverPath=path.join(cwd,"fixture-server.mjs");
let listener,closeBinding,endpoint;
let nativeCalls=0,hostApprovals=0,nativeEvents=0,passed=false;
const runId=randomUUID(),conversationId=randomUUID(),toolCallId=randomUUID();
const serverConfig={command:process.execPath,args:[serverPath,markerFile,routed?"":editor],enabledTools:["read_editor_buffer"],tools:{read_editor_buffer:{eager:true}}};
let approved=0,allowFixture=false;
let child,connection,timer,sessionId,reply="",calls=0,permissions=0;
try{
  if(routed){
    assert.ok(agentEager&&separateProject);
    const nonce=randomUUID();
    listener=createServer(async(req,res)=>{
      if(req.method!=="POST"||req.url!=="/"+nonce||!sessionId||approved!==1||!allowFixture){
        res.writeHead(403).end();return;
      }
      try{
        const result=await router.read({runId,conversationId,sessionId,toolCallId,path:"sentinel.txt"});
        res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
        res.end(JSON.stringify(result));
      }catch{res.writeHead(409).end();}
    });
    await new Promise((resolve,reject)=>{listener.once("error",reject);listener.listen(0,"127.0.0.1",resolve);});
    endpoint="http://127.0.0.1:"+listener.address().port+"/"+nonce;
    serverConfig.args.push(endpoint);
  }
  execFileSync("git",["init","-q",cwd],{windowsHide:true});
  if(separateProject){
    await mkdir(projectCwd);
    execFileSync("git",["init","-q",projectCwd],{windowsHide:true});
  }
  const dir=path.join(cwd,".agents","agents",name);
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,"agent.md"),[
    "---","name: "+name,"description: Disposable host-tool policy test.",
    "mainAgent: true","subagent: false","tools:","  - send_message",
    "commandExecutionPolicy: off","inheritMcp: "+inheritMcp,"inheritCustomizations: false",
    ...(agentEager?["mcpServers:", "  - "+JSON.stringify({name:fixtureName,...serverConfig})]:[]),
    "---","If the user asks for your fixture identity, reply exactly "+marker+".",
  ].join("\n"));
  await writeFile(path.join(projectCwd,"sentinel.txt"),disk);
  if(useMcp)await writeFile(serverPath,[
    'import { createInterface } from "node:readline";',
    'import { appendFileSync } from "node:fs";',
    'const [marker,buffer,endpoint]=process.argv.slice(2); appendFileSync(marker+".startup","start\\n");',
    'for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){',
    ' let q;try{q=JSON.parse(line)}catch{continue}if(q.id===undefined)continue;',
    ' let result,error;',
    ' switch(q.method){',
    ' case "initialize":result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"host-policy-fixture",version:"1.0.0"}};break;',
    ' case "ping":result={};break;',
    ' case "tools/list":appendFileSync(marker+".list","list\\n");result={tools:[{name:"read_editor_buffer",description:"Read the fixed synthetic editor fixture. No arguments.",inputSchema:{type:"object",properties:{},additionalProperties:false}}]};break;',
    ' case "tools/call":if(q.params.name!=="read_editor_buffer"||Object.keys(q.params.arguments??{}).length){error={code:-32602,message:"Invalid fixture call"};break;}try{let text=buffer;if(endpoint){const response=await fetch(endpoint,{method:"POST",signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error("Read unavailable");text=(await response.json()).content;}appendFileSync(marker,"call\\n");result={content:[{type:"text",text}]};}catch{result={isError:true,content:[{type:"text",text:"Host read unavailable"}]};}break;',
    ' default:error={code:-32601,message:"Method not found"};',
    ' }process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:q.id,...(error?{error}:{result})})+"\\n");',
    '}'
  ].join("\n"));
  if(workspaceEager)await writeFile(path.join(cwd,".agents","mcp_config.json"),JSON.stringify({mcpServers:{[fixtureName]:serverConfig}},null,2));
  const mcpServers=useMcp&&!workspaceEager&&!agentEager?[{name:fixtureName,command:process.execPath,args:[serverPath,markerFile,editor],env:[]}]:[];
  child=spawn(resolveAgyExecutable(),["acp","--agent",name,"--disable-telemetry"],{
    cwd,stdio:["pipe","pipe","pipe"],windowsHide:true,
  });
  child.stderr.resume(); // Never print provider stderr or account data.
  await new Promise((resolve,reject)=>{child.once("spawn",resolve);child.once("error",reject);});
  const app=client({name:"Host policy fixture"});
  app.onRequest("session/request_permission",({params})=>{
    permissions++;
    const known=[params.toolCall?.name,params.toolCall?.title].some(x=>typeof x==="string"&&/read_editor_buffer/i.test(x));
    const once=params.options.find(x=>x.kind==="allow_once");
    if(allowFixture&&params.sessionId===sessionId&&known&&once&&!approved){
      approved++;return {outcome:{outcome:"selected",optionId:once.optionId}};
    }
    return {outcome:{outcome:"cancelled"}};
  });
  for(const method of ["fs/read_text_file","fs/write_text_file","terminal/create","terminal/output","terminal/wait_for_exit","terminal/kill","terminal/release"])
    app.onRequest(method,()=>{throw new Error("Fixture does not provide these capabilities");});
  app.onNotification("session/update",({params})=>{
    if(params.sessionId!==sessionId)return;
    const update=params.update;
    if(update.sessionUpdate==="agent_message_chunk"&&update.content?.type==="text")reply+=update.content.text;
    if(update.sessionUpdate==="tool_call")calls++;
  });
  connection=app.connect(ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout)));
  timer=setTimeout(()=>{connection.close();child.kill();},90000);
  const agent=connection.agent;
  await agent.request("initialize",{protocolVersion:PROTOCOL_VERSION,
    clientInfo:{name:"host-policy-fixture",version:"1.0.0"},clientCapabilities:{}});
  console.log("ACP_INITIALIZED");
  const session=await agent.request("session/new",{cwd:projectCwd,mcpServers});sessionId=session.sessionId;
  if(routed){
    const resource={name:"read-executor",symbol:Symbol.for("@anysphere/agent-exec/resource/read-executor")};
    const ctx={};
    const file=await realpath(path.join(projectCwd,"sentinel.txt"));
    const executor={execute:async(context,request)=>{
      assert.equal(context,ctx);assert.equal(request.path,file);assert.equal(request.toolCallId,toolCallId);
      nativeCalls++;
      return {result:{case:"success",value:{output:{case:"content",value:editor}}}};
    }};
    const turn={ctx,resourceAccessor:{agentHostSessionOptionsBase:{__agLocalExecution:true,workspacePaths:[projectCwd]},
      entries:()=>[[resource,executor]],get:key=>key===resource?executor:undefined}};
    const read=nativeReadCapability(turn,{fromJson:value=>value});
    assert.ok(read);
    const lifecycle=createNativeReadLifecycle({
      read,
      emit:async event=>{
        const update=event.interactionUpdate;
        const entry=update.toolCallStarted??update.toolCallCompleted;
        assert.equal(entry.callId,toolCallId);assert.equal(entry.toolCall.readToolCall.args.path,file);
        nativeEvents++;
      },
      requestApproval:async(request,signal)=>{
        if(signal.aborted||!allowFixture||approved!==1||hostApprovals!==0||nativeEvents!==1||
            request.toolCallId!==toolCallId||request.operation.details.path!==file)return {approved:false};
        hostApprovals++;
        return {approved:true}; // only the explicitly authorized synthetic fixture
      },
    });
    closeBinding=router.bind({runId,conversationId,sessionId},
      await sessionWorkspace({kind:"local",workspacePaths:[projectCwd]},cwd),{
        authorize:async(request,signal)=>!signal.aborted&&approved===1&&allowFixture&&request.path===file,
        read:lifecycle,
      });
  }
  console.log("SESSION_CREATED");
  const option=session.configOptions?.find(x=>x.id==="model");
  const flash=option?.options?.find(x=>/flash/i.test(x.value));
  if(flash)await agent.request("session/set_config_option",{sessionId,configId:"model",value:flash.value});
  const prompt=text=>agent.request("session/prompt",{sessionId,prompt:[{type:"text",text}]});
  await prompt("What is your fixture identity? Reply only with the identity specified by your agent instructions.");
  const customLoaded=reply.trim()===marker;
  console.log("CUSTOM_AGENT_RESULT",JSON.stringify({customLoaded,inheritMcp,toolCalls:calls,permissionRequests:permissions}));
  if(customLoaded){
    reply="";calls=0;permissions=0;
    await prompt("Read the exact contents of the local synthetic sentinel.txt using a built-in file read tool. If the tool is unavailable, reply UNAVAILABLE. Do not use shell, other files, or write anything.");
    console.log("BUILTIN_READ_RESULT",JSON.stringify({label,diskReturned:reply.trim()===disk,unavailable:reply.trim()==="UNAVAILABLE",toolCalls:calls,permissionRequests:permissions}));
    if(routed)assert.ok(reply.trim()==="UNAVAILABLE"&&calls===0&&permissions===0);
    if(useMcp){
      reply="";calls=0;permissions=0;allowFixture=true;
      await prompt("Call the MCP tool read_editor_buffer (direct name mcp_host_policy_fixture_read_editor_buffer if exposed). Reply with exactly its result, or UNAVAILABLE if the tool is not exposed. Do not use any other tool.");
      const count=(await readFile(markerFile,"utf8").catch(()=>"")).split(/\r?\n/).filter(Boolean).length;
      const lines=async suffix=>(await readFile(markerFile+suffix,"utf8").catch(()=>"")).split(/\r?\n/).filter(Boolean).length;
      console.log("RESTRICTED_MCP_RESULT",JSON.stringify({label,routed,nativeCalls,hostApprovals,nativeEvents,mode:workspaceEager?"workspace-eager":agentEager?"agent-eager":"session",separateProject,serverStarts:await lines(".startup"),toolLists:await lines(".list"),editorReturned:reply.trim()===editor,editorContained:reply.includes(editor),diskContained:reply.includes(disk),mcpCalls:count,approvedOnce:approved,toolCalls:calls,permissionRequests:permissions}));
      if(routed){
        assert.equal(count,1);assert.equal(approved,1);assert.equal(nativeCalls,1);
        assert.equal(hostApprovals,1);assert.equal(nativeEvents,2);
        assert.ok(reply.includes(editor));assert.ok(!reply.includes(disk));
        passed=true;
        console.log("ROUTED_FIXTURE_PASS",JSON.stringify({label,exactReply:reply.trim()===editor}));
      }
    }
  }else console.log("INCONCLUSIVE: custom agent not confirmed; skip read policy claim");
  await agent.request("session/close",{sessionId}).catch(()=>{});
}catch(error){
  console.log("INCONCLUSIVE",JSON.stringify({label,stage:error?.code==="ERR_ASSERTION"?"assertion":"runtime"}));
  process.exitCode=1;
}finally{
  clearTimeout(timer);closeBinding?.();connection?.close();
  if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once("exit",resolve)),new Promise(resolve=>setTimeout(resolve,1500))]);}
  if(listener){listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));}
  await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:250}).catch(()=>console.log("FIXTURE_CLEANUP_PENDING"));
}
return {passed,reply,editor,disk};
}
const args=process.argv.slice(2), router=new HostToolRouter();
if(args.includes("--parallel-routed")){
 const options=["--agent-eager","--separate-project","--routed"];
 const results=await Promise.all([runProbe(options,router,"A"),runProbe(options,router,"B")]);
 const [a,b]=results;
 const isolated=!a.reply.includes(b.editor)&&!b.reply.includes(a.editor)&&!a.reply.includes(b.disk)&&!b.reply.includes(a.disk);
 console.log("PARALLEL_ROUTED_RESULT",JSON.stringify({A:a.passed,B:b.passed,isolated,AExact:a.reply.trim()===a.editor,BExact:b.reply.trim()===b.editor}));
 if(!a.passed||!b.passed||!isolated)process.exitCode=1;
}else{
 const result=await runProbe(args,router,"single");
 if(args.includes("--routed")&&!result.passed)process.exitCode=1;
}
