import { createHash } from "node:crypto";
import type { CursorConversationMessage, CursorConversationSnapshot } from "./CursorConversationReader.js";
import { visibleMessageText } from "./ContextSnapshot.ts";

export interface NativeHistory {
  source: "native-turns";
  totalTurns: number;
  entries: CursorConversationMessage[];
  turnIndices?: number[];
}

const WINDOW_TURNS = 24;

export function parseNativeHistory(input: unknown): NativeHistory | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object") throw new Error("Invalid native history.");
  const value = input as Record<string, unknown>;
  if (value.source !== "native-turns" || !Number.isSafeInteger(value.totalTurns) ||
      Number(value.totalTurns) < 0 || !Array.isArray(value.entries) || value.entries.length > WINDOW_TURNS * 2 ||
      value.entries.length % 2 !== 0 || value.entries.length > Number(value.totalTurns) * 2) {
    throw new Error("Invalid native history envelope.");
  }
  const totalTurns = Number(value.totalTurns);
  const firstIndex = Math.max(0, totalTurns - WINDOW_TURNS) + 1;
  let turnIndices: number[] | undefined;
  if (value.turnIndices !== undefined) {
    if (!Array.isArray(value.turnIndices) || value.turnIndices.length * 2 !== value.entries.length ||
        value.turnIndices.some((index, i, all) => !Number.isSafeInteger(index) ||
          index < firstIndex || index > totalTurns || (i > 0 && index <= all[i - 1]))) {
      throw new Error("Invalid native history turn indices.");
    }
    turnIndices = value.turnIndices;
  } else if (value.entries.length === Math.min(WINDOW_TURNS, totalTurns) * 2) {
    turnIndices = Array.from({ length: value.entries.length / 2 }, (_, i) => firstIndex + i);
  }
  const entries = value.entries.map((entry: any, index: number): CursorConversationMessage => {
    const role = index % 2 ? "assistant" : "user";
    if (!entry || entry.role !== role || typeof entry.text !== "string" || entry.text.length > 6000) {
      throw new Error("Invalid native history message.");
    }
    const toolResults = Array.isArray(entry.toolResults) ? entry.toolResults.slice(0,30)
      .filter((tool: any) => tool && typeof tool.name === "string")
      .map((tool: any) => ({ name: tool.name.slice(0,100), status: "recorded" })) : [];
    return {
      id: "native-" + index, role, text: entry.text, fileRefs: [], toolResults,
      imageCount: Number.isSafeInteger(entry.imageCount) ? Math.max(0, Math.min(100, entry.imageCount)) : 0,
    };
  });
  return { source: "native-turns", totalTurns, entries, turnIndices };
}

export function nativeSnapshot(composerId: string, history: NativeHistory): CursorConversationSnapshot {
  return { composerId, messages: history.entries, agentMessages: [], workspaceUris: [],
    missingMessages: 0, missingAgentBlobs: 0, agentBlobCount: history.totalTurns };
}

// Only a digest and count are stored; the conversation text is not duplicated on disk.
export function nativeHistoryFingerprint(messages: HistoryMessage[], turnCount: number): string {
  return createHash("sha256").update(JSON.stringify({
    turnCount, entries: messages.slice(-WINDOW_TURNS * 2).map(message => [message.role, visibleMessageText(message).slice(0,6000)]),
  })).digest("hex");
}

type HistoryMessage = Pick<CursorConversationMessage, "role" | "text"> & { imageCount?: number };

export function nativeHistoryCursor(history: NativeHistory, completed: HistoryMessage[]) {
  const totalTurns = history.totalTurns + completed.length / 2;
  const firstVisiblePair = history.turnIndices?.findIndex(index => index > totalTurns - WINDOW_TURNS);
  const previous = firstVisiblePair === -1 ? [] : history.entries.slice((firstVisiblePair ?? 0) * 2);
  const window = [...previous, ...completed].slice(-WINDOW_TURNS * 2);
  return {
    lastVisibleMessageCount: window.length,
    nativeHistoryTurnCount: totalTurns,
    nativeHistoryFingerprint: nativeHistoryFingerprint(window, totalTurns),
    nativeHistoryLastTurnFingerprint: nativeHistoryFingerprint(completed.slice(-2), totalTurns),
  };
}

export function nativeHistoryDelta(history: NativeHistory, cursor: {
  lastVisibleMessageCount: number;
  nativeHistoryFingerprint?: string;
  nativeHistoryTurnCount?: number;
  nativeHistoryLastTurnFingerprint?: string;
}): CursorConversationMessage[] | undefined {
  if (cursor.nativeHistoryFingerprint === nativeHistoryFingerprint(history.entries, history.totalTurns)) return [];
  // Older records can prove a prefix while their entire visible history is still present.
  const syncedTurns = cursor.nativeHistoryTurnCount ?? cursor.lastVisibleMessageCount / 2;
  if (!history.turnIndices || history.totalTurns <= syncedTurns) return undefined;
  const lastSyncedPair = history.turnIndices.indexOf(syncedTurns);
  if (lastSyncedPair === -1) return undefined;
  const prefix = history.entries.slice(0, (lastSyncedPair + 1) * 2);
  const matches = prefix.length === cursor.lastVisibleMessageCount
    ? cursor.nativeHistoryFingerprint === nativeHistoryFingerprint(prefix, syncedTurns)
    : prefix.length < cursor.lastVisibleMessageCount &&
      cursor.nativeHistoryLastTurnFingerprint === nativeHistoryFingerprint(prefix.slice(-2), syncedTurns);
  return matches ? history.entries.slice(prefix.length) : undefined;
}
