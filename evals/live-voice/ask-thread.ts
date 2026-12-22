// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, effecttsgo/global-date -- Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { mintGeminiLiveToken } from "../../apps/server/src/speech/geminiLive.ts";
import {
  buildGeminiLiveSetupMessage,
  createGeminiLiveProtocolSession,
} from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import {
  defaultLivePreferences,
  type LiveCallRecord,
} from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";

import { answerEvalThread } from "./answerThread.ts";
import { gradeAskThreadWait } from "./askThreadGrade.ts";
import { speechEndMs } from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    question: { type: "string" },
    out: { type: "string" },
    language: { type: "string" },
  },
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
const { token, threadSearch } = await Effect.runPromise(
  Effect.flatMap(Config.Redacted("GEMINI_API_KEY"), (key) => mintGeminiLiveToken(key, true, true)),
);
const controller = new AbortController();
const recorded = Promise.withResolvers<LiveCallRecord>();
let sends = 0;
let firstAudibleAt = 0;
let firstAudibleKind: "filler" | "cue" | "answer" | null = null;
let speechEndAt = 0;
let responded = false;
let modelCaption = "";
let modelAudioBeforeResponse = false;
const asks: { question: string; answer: string; milliseconds: number }[] = [];
const session = createGeminiLiveProtocolSession({
  token,
  signal: controller.signal,
  thread: "Amber ledger",
  visibleThread: rows,
  ...(values.language
    ? { preferences: { ...defaultLivePreferences, language: values.language } }
    : {}),
  allowThreadSearch: threadSearch,
  askThread: async (question) => {
    const result = await answerEvalThread(rows, question);
    asks.push({ question, ...result });
    responded = true;
    return result.answer;
  },
  onReady() {
    void speak().catch(recorded.reject);
  },
  onInterrupted() {},
  onEvent(event) {
    if (event.type === "caption" && event.speaker === "model" && !responded)
      modelCaption = event.text;
  },
  onAudioPcm16(frame) {
    const at = Date.now();
    if (firstAudibleAt === 0) {
      firstAudibleAt = at;
      firstAudibleKind = frame.cue ? "cue" : responded ? "answer" : "filler";
    }
    if (!frame.cue && !responded) modelAudioBeforeResponse = true;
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
    firstAudibleAt === 0 ? null : Math.round(firstAudibleAt - speechEndAt);
  const grade = gradeAskThreadWait({
    failed: record.failed,
    sends,
    asks: asks.length,
    answer,
    spoken,
    fillerBeforeResponse: modelCaption.trim().length > 0 || modelAudioBeforeResponse,
    searchOk: record.threadSearch?.attempts.some((attempt) => !attempt.error) === true,
  });
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "ask-thread.json"),
    JSON.stringify(
      {
        ...grade,
        sends,
        asks,
        latencies,
        speechEndToFirstAudioMs,
        firstAudibleKind,
        spoken,
        record,
      },
      null,
      2,
    ),
  );
  console.log(grade.passed ? "PASS" : "REVIEW TRANSCRIPT");
  console.log(
    "filler",
    grade.fillerSpoken,
    "fillerWithoutCall",
    grade.fillerWithoutCall,
    "first",
    firstAudibleKind,
  );
  console.log("speechEndToFirstAudioMs", speechEndToFirstAudioMs);
  if (latencies.length > 0) console.log("ask_thread ms", latencies.join(","));
  if (!grade.passed) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  controller.abort();
}
