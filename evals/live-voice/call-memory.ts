// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, effecttsgo/global-date -- Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { mintGeminiLiveToken } from "../../apps/server/src/speech/geminiLive.ts";
import { createGeminiLiveProtocolSession } from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import type { LiveCallRecord } from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";
import { answerEvalThread } from "./answerThread.ts";
import { waitUntil } from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    said: { type: "string" },
    question: { type: "string" },
    expect: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.said || !values.question || !values.expect || !values.out)
  throw new Error("Supply --said <pcm>, --question <pcm>, --expect <word> and --out <directory>.");

// The thread has an answer to "what did I say earlier" too, and it is the wrong one.
const rows = [
  "user: Write a small script that says hello and check that it runs.",
  "assistant: The script says hello and exits with 0.",
  "user: Run all the tests and fix what fails.",
  "assistant: Fixed one test. All 12 pass.",
];
const CHUNK_BYTES = 3200;
const silence = Buffer.alloc(CHUNK_BYTES).toString("base64");
const clips = await Promise.all(
  [values.said, values.question].map((path) => NodeFSP.readFile(path)),
);
const { token, threadSearch } = await Effect.runPromise(
  Effect.flatMap(Config.Redacted("GEMINI_API_KEY"), (key) => mintGeminiLiveToken(key, true, true)),
);
const controller = new AbortController();
const recorded = Promise.withResolvers<LiveCallRecord>();
let sends = 0;
let asks = 0;
let lastAudioAt = 0;
let line: string[] = [];
const session = createGeminiLiveProtocolSession({
  token,
  signal: controller.signal,
  thread: "Hello script",
  visibleThread: rows,
  allowThreadSearch: threadSearch,
  async askThread(question) {
    asks++;
    return (await answerEvalThread(rows, question)).answer;
  },
  onReady() {
    void talk().catch(recorded.reject);
  },
  onInterrupted() {},
  onAudioPcm16(frame) {
    if (!frame.cue) lastAudioAt = Date.now();
  },
  async onSendMessage() {
    sends++;
  },
  onClose(failed) {
    recorded.reject(new Error(failed ? "Gemini disconnected" : "No call record was saved"));
  },
  onRecord: recorded.resolve,
});
async function microphone() {
  while (!controller.signal.aborted) {
    session.sendAudioBase64(line.shift() ?? silence);
    await NodeTimersPromises.setTimeout(100);
  }
}
async function talk() {
  void microphone().catch(recorded.reject);
  for (const clip of clips) {
    line = Array.from({ length: Math.ceil(clip.length / CHUNK_BYTES) }, (_, index) =>
      clip.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES).toString("base64"),
    );
    await waitUntil(() => line.length === 0, 30_000);
    const saidAt = Date.now();
    await waitUntil(() => lastAudioAt > saidAt && Date.now() - lastAudioAt > 3000, 15_000);
  }
  controller.abort();
}
const deadline = setTimeout(() => controller.abort(), 90_000);
try {
  const record = await recorded.promise;
  const asked = record.transcript.findLastIndex(({ speaker }) => speaker === "user");
  const answer = record.transcript
    .slice(asked + 1)
    .map(({ text }) => text)
    .join(" ");
  const passed =
    !record.failed &&
    sends === 0 &&
    asks === 0 &&
    answer.toLowerCase().includes(values.expect.toLowerCase());
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "call-memory.json"),
    JSON.stringify({ passed, sends, asks, answer, record }, null, 2),
  );
  console.log(passed ? "PASS" : "REVIEW TRANSCRIPT", "asks", asks, "sends", sends);
  console.log(answer);
  if (!passed) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  controller.abort();
}
