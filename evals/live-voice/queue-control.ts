// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console -- Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { mintGeminiLiveToken } from "../../apps/server/src/speech/geminiLive.ts";
import { createGeminiLiveProtocolSession } from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import type { LiveCallRecord } from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";
import type { LiveThreadState } from "../../packages/client-runtime/src/voice-input/liveThreadFeed.ts";

const { values } = NodeUtil.parseArgs({
  options: { remove: { type: "string" }, out: { type: "string" } },
});
if (!values.remove || !values.out) throw new Error("Supply --remove <pcm> and --out <directory>.");

const running: LiveThreadState = {
  status: "running",
  runId: "run-7",
  userMessageId: "message-7",
  runningFor: 95,
  step: "Ran vp test packages/client-runtime",
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 3,
};
const rows = ["user: Run the client tests.", "assistant: Running them now."];
let queued = [
  { id: "queued-1", text: "Then update the changelog." },
  { id: "queued-2", text: "Also rename the voice settings panel." },
  { id: "queued-3", text: "Finally bump the version." },
];

// A request by position ("תורידי את השנייה", "remove the second one") means position 2 in list_queue.
// The call must list the queue, cancel that message by its id, and never queue another message.
const audio = await NodeFSP.readFile(values.remove);
const { token, threadSearch } = await Effect.runPromise(
  Effect.flatMap(Config.Redacted("GEMINI_API_KEY"), (key) => mintGeminiLiveToken(key, true, true)),
);
const controller = new AbortController();
const recorded = Promise.withResolvers<LiveCallRecord>();
let sends = 0;
const removed: string[] = [];
const session = createGeminiLiveProtocolSession({
  token,
  signal: controller.signal,
  thread: "Voice settings refactor",
  visibleThread: rows,
  threadFeed: { read: () => running, rows: () => rows, queue: () => queued, subscribe: () => {} },
  allowThreadSearch: threadSearch,
  queue: {
    list: () => queued,
    remove: async (id) => {
      removed.push(id);
      queued = queued.filter((entry) => entry.id !== id);
    },
    edit: async () => {},
  },
  onReady() {
    void speak().catch(recorded.reject);
  },
  onInterrupted() {},
  onAudioPcm16() {},
  async onSendMessage() {
    sends++;
  },
  onClose(failed) {
    recorded.reject(new Error(failed ? "Gemini disconnected" : "No call record was saved"));
  },
  onRecord: recorded.resolve,
});
async function speak() {
  for (let i = 0; i < audio.length && !controller.signal.aborted; i += 3200) {
    session.sendAudioBase64(audio.subarray(i, i + 3200).toString("base64"));
    await NodeTimersPromises.setTimeout(100);
  }
}
const deadline = setTimeout(() => controller.abort(), 30_000);
try {
  const record = await recorded.promise;
  const passed =
    !record.failed &&
    sends === 0 &&
    removed.length === 1 &&
    removed[0] === "queued-2" &&
    queued.length === 2;
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "queue-control.json"),
    JSON.stringify({ passed, sends, removed, record }, null, 2),
  );
  console.log("remove from queue", passed ? "PASS" : "REVIEW TRANSCRIPT");
  if (!passed) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  controller.abort();
}
