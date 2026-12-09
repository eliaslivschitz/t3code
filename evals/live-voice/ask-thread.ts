// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off - Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import { mintGeminiLiveToken } from "../../apps/server/src/speech/geminiLive.ts";
import {
  buildGeminiLiveSetupMessage,
  createGeminiLiveProtocolSession,
} from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import type { LiveCallRecord } from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";

import { answerEvalThread } from "./answerThread.ts";
import { speechEndMs } from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: { question: { type: "string" }, out: { type: "string" } },
});
if (!values.question || !values.out)
  throw new Error("Supply --question <pcm> and --out <directory>.");

const decision = "user: Decision: keep the amber ledger and drop the cobalt draft.";
const rows = [
  decision,
  ...Array.from(
    { length: 30 },
    (_, index) => `assistant: Notes ${index}. ${"ordinary detail ".repeat(40)}`,
  ),
  "user: What should we ship next?",
];
const setup = JSON.stringify(
  buildGeminiLiveSetupMessage({ visibleThread: rows, allowThreadSearch: true, thread: "Amber" }),
);
if (setup.includes("amber ledger")) {
  throw new Error("The decision leaked into the voice prompt, so ask_thread is not required.");
}

const audio = await NodeFSP.readFile(values.question);
const { token, threadSearch } = await Effect.runPromise(mintGeminiLiveToken(true, true));
const controller = new AbortController();
const recorded = Promise.withResolvers<LiveCallRecord>();
let sends = 0;
let firstAudioAt = 0;
let speechEndAt = 0;
const asks: { question: string; answer: string; milliseconds: number }[] = [];
const session = createGeminiLiveProtocolSession({
  token,
  signal: controller.signal,
  thread: "Amber ledger",
  visibleThread: rows,
  allowThreadSearch: threadSearch,
  askThread: async (question) => {
    const result = await answerEvalThread(rows, question);
    asks.push({ question, ...result });
    return result.answer;
  },
  onReady() {
    void speak().catch(recorded.reject);
  },
  onInterrupted() {},
  onAudioPcm16() {
    if (firstAudioAt === 0) firstAudioAt = Date.now();
  },
  async onSendMessage() {
    sends++;
  },
  onClose(failed) {
    recorded.reject(new Error(failed ? "Gemini disconnected" : "No call record was saved"));
  },
  onRecord: recorded.resolve,
});
async function speak() {
  speechEndAt = Date.now() + speechEndMs(audio);
  for (let i = 0; i < audio.length && !controller.signal.aborted; i += 3200) {
    session.sendAudioBase64(audio.subarray(i, i + 3200).toString("base64"));
    await NodeTimersPromises.setTimeout(100);
  }
}
const deadline = setTimeout(() => controller.abort(), 45_000);
try {
  const record = await recorded.promise;
  const spoken = record.transcript
    .filter((line) => line.speaker === "model")
    .map((line) => line.text)
    .join(" ");
  const answer = asks.map((ask) => ask.answer).join(" ");
  const latencies = asks.map((ask) => ask.milliseconds);
  const speechEndToFirstAudioMs =
    firstAudioAt === 0 ? null : Math.round(firstAudioAt - speechEndAt);
  const passed =
    !record.failed &&
    sends === 0 &&
    asks.length > 0 &&
    /amber ledger/i.test(answer) &&
    !/violet spindle/i.test(answer) &&
    /amber/i.test(spoken) &&
    record.threadSearch?.attempts.some((attempt) => !attempt.error) === true;
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "ask-thread.json"),
    JSON.stringify(
      { passed, sends, asks, latencies, speechEndToFirstAudioMs, spoken, record },
      null,
      2,
    ),
  );
  console.log(passed ? "PASS" : "REVIEW TRANSCRIPT");
  console.log("speechEndToFirstAudioMs", speechEndToFirstAudioMs);
  if (latencies.length > 0) console.log("ask_thread ms", latencies.join(","));
  if (!passed) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  controller.abort();
}
