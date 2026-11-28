import test from "node:test";
import assert from "node:assert/strict";
import {parseNativeHistory,nativeSnapshot,nativeHistoryFingerprint,nativeHistoryCursor,nativeHistoryDelta} from "../src/context/NativeHistory.ts";
test("validates native history, rejects hidden fields, and fingerprints rolling visible turns",()=>{
 const h=parseNativeHistory({source:"native-turns",totalTurns:1,entries:[
  {role:"user",text:"same",hidden:"secret"},
  {role:"assistant",text:"reply",toolResults:[{name:"readToolCall",summary:"secret"}]}
 ]});
 const s=nativeSnapshot("c",h);
 assert.equal(s.messages.length,2);
 assert.doesNotMatch(JSON.stringify(s),/secret/);
 const a=nativeHistoryFingerprint(s.messages,1);
 assert.equal(a,nativeHistoryFingerprint([{role:"user",text:"same"},{role:"assistant",text:"reply"}],1));
 assert.notEqual(a,nativeHistoryFingerprint(s.messages,2));
 assert.notEqual(a,nativeHistoryFingerprint([{role:"user",text:"changed"},{role:"assistant",text:"reply"}],1));
 assert.throws(()=>parseNativeHistory({source:"native-turns",totalTurns:1,entries:[{role:"assistant",text:"x"}]}));
});

const pair = turn => [
 {role:"user",text:"question " + turn},
 {role:"assistant",text:"answer " + turn},
];
const history = (totalTurns, turnIndices) => parseNativeHistory({
 source:"native-turns", totalTurns, turnIndices, entries:turnIndices.flatMap(pair),
});

test("reuses the sync cursor and imports only turns added by Cursor",()=>{
 const cursor=nativeHistoryCursor(history(2,[1,2]),pair(3));
 assert.deepEqual(nativeHistoryDelta(history(3,[1,2,3]),cursor),[]);
 const continued=history(5,[1,2,3,5]);
 assert.deepEqual(nativeHistoryDelta(continued,cursor),continued.entries.slice(-2));
 const legacy={nativeHistoryFingerprint:cursor.nativeHistoryFingerprint,lastVisibleMessageCount:6};
 assert.deepEqual(nativeHistoryDelta(continued,legacy),continued.entries.slice(-2));
 continued.entries[1].text="edited history";
 assert.equal(nativeHistoryDelta(continued,cursor),undefined);
 assert.equal(nativeHistoryDelta(history(2,[1,2]),cursor),undefined);
});

test("a rolling history window can verify a retained turn without reimporting old messages",()=>{
 const cursor=nativeHistoryCursor(history(24,Array.from({length:23},(_,i)=>i+2)),pair(25));
 const continued=history(27,Array.from({length:24},(_,i)=>i+4));
 assert.deepEqual(nativeHistoryDelta(continued,cursor),continued.entries.slice(-4));
 continued.entries.at(-5).text="changed anchor";
 assert.equal(nativeHistoryDelta(continued,cursor),undefined);
 assert.throws(()=>history(28,[1,27]),/invalid native history turn indices/i);
});
