import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { AntigravityAcpProcess } from "../src/acp/AntigravityAcpProcess.ts";

// Synthetic 1×1 red PNG, kept in memory throughout the probe.
const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const cwd = tmpdir();
const acp = new AntigravityAcpProcess(undefined, { cwd, clientCapabilities: {} });
const timeout = setTimeout(() => acp.dispose(), 60_000);
let sessionId;
try {
  const init = await acp.start();
  const image = init.agentCapabilities?.promptCapabilities?.image === true;
  const catalogue = await acp.getCatalogue(cwd);
  console.log(JSON.stringify({
    promptCapabilitiesImage: image,
    models: catalogue.availableModels.map(({ modelId, supportedInputTypes }) => ({ modelId, supportedInputTypes: supportedInputTypes ?? [] })),
  }));
  assert.ok(image || catalogue.availableModels.some(model => model.supportedInputTypes?.some(type => /^image(?:\/|$)/i.test(type))));
  ({ sessionId } = await acp.createSession(cwd));
  if (process.env.AGY_IMAGE_PROBE_MODEL) await acp.setConfigOption(sessionId, "model", process.env.AGY_IMAGE_PROBE_MODEL);
  let reply = "";
  acp.onSessionUpdate(event => {
    if (event.sessionId === sessionId && event.update.sessionUpdate === "agent_message_chunk" && event.update.content.type === "text") {
      reply += event.update.content.text;
    }
  });
  const result = await acp.prompt(sessionId, [
    { type: "image", data, mimeType: "image/png" },
    { type: "text", text: "Name the color of the attached image. Answer with one English color word only." },
  ]);
  assert.match(reply, /\bred\b/i, "The agent did not identify the synthetic image.");
  console.log(JSON.stringify({ image: "image/png", identifiedColor: "red", stopReason: result.stopReason }));
} catch {
  console.error("The ACP image probe did not complete successfully.");
  process.exitCode = 1;
} finally {
  if (sessionId) await acp.closeSession(sessionId).catch(() => undefined);
  clearTimeout(timeout);
  acp.dispose();
}
