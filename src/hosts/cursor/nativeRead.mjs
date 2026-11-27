// Cursor-specific read-only capability. The caller must first authorize and
// canonicalize the path against the current session roots; the native reader
// retains its own Cursor Ignore, admin-block, encoding and buffer checks.
export function nativeReadCapability(turn, ReadArgs) {
  const accessor = turn?.resourceAccessor;
  const options = accessor?.agentHostSessionOptionsBase;
  if (options?.__agLocalExecution !== true ||
      !Array.isArray(options.workspacePaths) || !options.workspacePaths.length ||
      typeof accessor.entries !== "function" || typeof accessor.get !== "function" ||
      typeof ReadArgs?.fromJson !== "function" || !turn.ctx) return undefined;
  const matches = [...accessor.entries()].filter(([resource]) =>
    resource?.name === "read-executor" &&
    resource.symbol === Symbol.for("@anysphere/agent-exec/resource/read-executor"));
  if (matches.length !== 1) return undefined;
  const executor = accessor.get(matches[0][0]);
  if (typeof executor?.execute !== "function") return undefined;
  return async function read({ path, toolCallId }, requestSignal) {
    const signals = [turn.abortController?.signal, turn.ctx?.signal, requestSignal].filter(Boolean);
    const cancelled = () => signals.some(signal => signal.aborted);
    if (cancelled()) throw new Error("Cursor read cancelled.");
    if (typeof path !== "string" || !path || typeof toolCallId !== "string" || !toolCallId)
      throw new Error("Invalid Cursor read request.");
    const result = await executor.execute(turn.ctx, ReadArgs.fromJson({ path, toolCallId },
      { ignoreUnknownFields: false }));
    if (cancelled()) throw new Error("Cursor read cancelled.");
    if (result?.result?.case !== "success" ||
        result.result.value?.output?.case !== "content" ||
        typeof result.result.value.output.value !== "string" ||
        (result.result.value.truncated === true || result.result.value.redacted === true))
      throw new Error("Cursor native read denied, unavailable or incomplete.");
    return { content: result.result.value.output.value };
  };
}
