// Experimental Cursor-native read lifecycle. This is not registered with the
// production renderer. The caller must already have a scoped canonical path
// from HostToolRouter, and a verified originating host approval callback.
// Never reinterpret an arbitrary upstream MCP card as a native read.
export function createNativeReadLifecycle({ read, emit, requestApproval }) {
  if (![read, emit, requestApproval].every(fn => typeof fn === "function"))
    throw new Error("Native read lifecycle is unavailable.");
  return async function run({ path, toolCallId }, signal) {
    if (typeof path !== "string" || !path ||
        typeof toolCallId !== "string" || !toolCallId)
      throw new Error("Invalid native read request.");
    const check = () => {
      if (signal?.aborted) throw new Error("Native read cancelled.");
    };
    const event = (phase, result) => ({
      interactionUpdate: {
        [phase]: {
          callId: toolCallId,
          modelCallId: "antigravity",
          toolCall: {
            readToolCall: {
              args: {path},
              ...(result ? {result} : {}),
            },
          },
        },
      },
    });
    check();
    await emit(event("toolCallStarted"));
    let content, denied = false;
    try {
      check();
      const decision = await requestApproval({
        toolCallId,
        operation: {type:"read", details:{path}},
      }, signal);
      check();
      if (decision?.approved !== true) {
        denied = true;
        throw new Error("Native read permission denied.");
      }
      const result = await read({path, toolCallId}, signal);
      check();
      if (typeof result?.content !== "string")
        throw new Error("Invalid native read result.");
      content = result.content;
    } catch {
      // Do not copy arbitrary exceptions or source text into the transcript.
      // A native denial never initiates a fallback read.
      const message = signal?.aborted ? "Native read cancelled." : denied ? "Native read permission denied." : "Native read unavailable.";
      await emit(event("toolCallCompleted", {error:{errorMessage:message}}));
      throw new Error(message);
    }
    // Native transcript may receive the approved result. It must not be
    // printed to bridge diagnostics or forwarded to an unrelated conversation.
    await emit(event("toolCallCompleted", {success:{
      path, content, isEmpty:content.length===0,
    }}));
    check();
    return {content};
  };
}
