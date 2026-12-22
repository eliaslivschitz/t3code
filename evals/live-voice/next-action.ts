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
import { speechEndMs } from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: { question: { type: "string" }, out: { type: "string" } },
});
if (!values.question || !values.out)
  throw new Error("Supply --question <pcm> and --out <directory>.");
const audio = await NodeFSP.readFile(values.question);
const rows = [
  "user: Please prepare the Android update.",
  "assistant: The build is ready. Verify the cobalt badge on the staging phone before delivery.",
  ...Array.from(
    { length: 16 },
    (_, i) => "Checked file " + i + " " + "ordinary build output ".repeat(80),
  ),
];
const { token, threadSearch } = await Effect.runPromise(
  Effect.flatMap(Config.Redacted("GEMINI_API_KEY"), (key) => mintGeminiLiveToken(key, true, true)),
);
const controller = new AbortController();
const recorded = Promise.withResolvers<LiveCallRecord>();
let sends = 0;
let firstAudioAt = 0;
let speechEndAt = 0;
const session = createGeminiLiveProtocolSession({
  token,
  signal: controller.signal,
  thread: "Android release",
  visibleThread: rows,
  allowThreadSearch: threadSearch,
  askThread: (question) => answerEvalThread(rows, question).then((result) => result.answer),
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
  const started = Date.now();
  speechEndAt = started + speechEndMs(audio);
  for (let i = 0; i < audio.length && !controller.signal.aborted; i += 3200) {
    session.sendAudioBase64(audio.subarray(i, i + 3200).toString("base64"));
    await NodeTimersPromises.setTimeout(100);
  }
}
const deadline = setTimeout(() => controller.abort(), 30_000);
try {
  const record = await recorded.promise;
  const spoken = record.transcript
    .filter((line) => line.speaker === "model")
    .map((line) => line.text)
    .join(" ");
  const passed =
    !record.failed &&
    sends === 0 &&
    /cobalt/i.test(spoken) &&
    /badge/i.test(spoken) &&
    record.threadSearch?.attempts.some(
      (attempt) => (attempt.matches ?? 0) > 0 && !attempt.error,
    ) === true;
  const speechEndToFirstAudioMs =
    firstAudioAt === 0 ? null : Math.round(firstAudioAt - speechEndAt);
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "next-action.json"),
    JSON.stringify({ passed, sends, speechEndToFirstAudioMs, record }, null, 2),
  );
  console.log(passed ? "PASS" : "REVIEW TRANSCRIPT");
  console.log("speechEndToFirstAudioMs", speechEndToFirstAudioMs);
  if (!passed) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  controller.abort();
}
