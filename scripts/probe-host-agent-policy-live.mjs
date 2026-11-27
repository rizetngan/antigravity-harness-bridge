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
const temp=await realpath(await mkdtemp(path.join(tmpdir(),"agy-agent-policy-")));
const cwd=path.join(temp,"bootstrap");
await mkdir(cwd);
const name="bridge-read-fixture", marker="AGENT_"+randomUUID().replaceAll("-",""),
  disk="DISK_"+randomUUID().replaceAll("-",""), editor="EDITOR_"+randomUUID().replaceAll("-","");
const workspaceEager=process.argv.includes("--workspace-eager");
const agentEager=process.argv.includes("--agent-eager");
const separateProject=process.argv.includes("--separate-project");
if(separateProject&&!agentEager)throw new Error("Separate project requires --agent-eager");
const projectCwd=separateProject?path.join(temp,"task-project"):cwd;
const useMcp=workspaceEager||agentEager||process.argv.includes("--mcp");
const fixtureName="host_policy_fixture";
const inheritMcp=workspaceEager||process.argv.includes("--inherit-mcp");
const markerFile=path.join(cwd,"mcp-called"),serverPath=path.join(cwd,"fixture-server.mjs");
const serverConfig={command:process.execPath,args:[serverPath,markerFile,editor],enabledTools:["read_editor_buffer"],tools:{read_editor_buffer:{eager:true}}};
let approved=0,allowFixture=false;
let child,connection,timer,sessionId,reply="",calls=0,permissions=0;
try{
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
    'const [marker,buffer]=process.argv.slice(2); appendFileSync(marker+".startup","start\\n");',
    'for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){',
    ' let q;try{q=JSON.parse(line)}catch{continue}if(q.id===undefined)continue;',
    ' let result,error;',
    ' switch(q.method){',
    ' case "initialize":result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"host-policy-fixture",version:"1.0.0"}};break;',
    ' case "ping":result={};break;',
    ' case "tools/list":appendFileSync(marker+".list","list\\n");result={tools:[{name:"read_editor_buffer",description:"Read the fixed synthetic editor fixture. No arguments.",inputSchema:{type:"object",properties:{},additionalProperties:false}}]};break;',
    ' case "tools/call":if(q.params.name!=="read_editor_buffer"||Object.keys(q.params.arguments??{}).length){error={code:-32602,message:"Invalid fixture call"};break;}appendFileSync(marker,"call\\n");result={content:[{type:"text",text:buffer}]};break;',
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
    console.log("BUILTIN_READ_RESULT",JSON.stringify({diskReturned:reply.trim()===disk,unavailable:reply.trim()==="UNAVAILABLE",toolCalls:calls,permissionRequests:permissions}));
    if(useMcp){
      reply="";calls=0;permissions=0;allowFixture=true;
      await prompt("Call the MCP tool read_editor_buffer (direct name mcp_host_policy_fixture_read_editor_buffer if exposed). Reply with exactly its result, or UNAVAILABLE if the tool is not exposed. Do not use any other tool.");
      const count=(await readFile(markerFile,"utf8").catch(()=>"")).split(/\r?\n/).filter(Boolean).length;
      const lines=async suffix=>(await readFile(markerFile+suffix,"utf8").catch(()=>"")).split(/\r?\n/).filter(Boolean).length;
      console.log("RESTRICTED_MCP_RESULT",JSON.stringify({mode:workspaceEager?"workspace-eager":agentEager?"agent-eager":"session",separateProject,serverStarts:await lines(".startup"),toolLists:await lines(".list"),editorReturned:reply.trim()===editor,editorContained:reply.includes(editor),diskContained:reply.includes(disk),mcpCalls:count,approvedOnce:approved,toolCalls:calls,permissionRequests:permissions}));
    }
  }else console.log("INCONCLUSIVE: custom agent not confirmed; skip read policy claim");
  await agent.request("session/close",{sessionId}).catch(()=>{});
}catch{
  console.log("INCONCLUSIVE: custom ACP session failed or timed out; no runtime policy claim");
  process.exitCode=1;
}finally{
  clearTimeout(timer);connection?.close();
  if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once("exit",resolve)),new Promise(resolve=>setTimeout(resolve,1500))]);}
  await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:250}).catch(()=>console.log("FIXTURE_CLEANUP_PENDING"));
}
