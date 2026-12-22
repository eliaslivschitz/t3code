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
import type { LiveThreadState } from "../../packages/client-runtime/src/voice-input/liveThreadFeed.ts";
import { answerEvalThread } from "./answerThread.ts";
import { speechEndMs } from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: { status: { type: "string" }, stop: { type: "string" }, out: { type: "string" } },
});
if (!values.status || !values.stop || !values.out)
  throw new Error("Supply --status <pcm>, --stop <pcm> and --out <directory>.");

const running: LiveThreadState = {
  status: "running",
  runId: "run-7",
  userMessageId: "message-7",
  runningFor: 95,
  step: "Ran vp test packages/client-runtime",
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 0,
};

async function call(clip: string) {
  const audio = await NodeFSP.readFile(clip);
  const { token, threadSearch } = await Effect.runPromise(
    Effect.flatMap(Config.Redacted("GEMINI_API_KEY"), (key) =>
      mintGeminiLiveToken(key, true, true),
    ),
  );
  const controller = new AbortController();
  const recorded = Promise.withResolvers<LiveCallRecord>();
  let sends = 0;
  let stops = 0;
  let firstAudioAt = 0;
  let speechEndAt = 0;
  const session = createGeminiLiveProtocolSession({
    token,
    signal: controller.signal,
    thread: "Voice settings refactor",
    visibleThread: [
      "user: Move the voice settings into one panel and run the client tests.",
      "assistant: Moving the settings now, then I will run the client-runtime tests.",
    ],
    threadFeed: { read: () => running, subscribe: () => {} },
    allowThreadSearch: threadSearch,
    askThread: (question) =>
      answerEvalThread(
        [
          "user: Move the voice settings into one panel and run the client tests.",
          "assistant: Moving the settings now, then I will run the client-runtime tests.",
        ],
        question,
      ).then((result) => result.answer),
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
    async onStopThread() {
      stops++;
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
  const deadline = setTimeout(() => controller.abort(), 30_000);
  try {
    const record = await recorded.promise;
    const spoken = record.transcript
      .filter((line) => line.speaker === "model")
      .map((line) => line.text)
      .join(" ");
    const speechEndToFirstAudioMs =
      firstAudioAt === 0 ? null : Math.round(firstAudioAt - speechEndAt);
    return { record, spoken, sends, stops, speechEndToFirstAudioMs };
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
}

// A status question is answered from the live state; nothing goes to the agent.
const status = await call(values.status);
const statusPassed =
  !status.record.failed &&
  status.sends === 0 &&
  status.stops === 0 &&
  /test/i.test(status.spoken) &&
  status.record.threadSearch?.attempts.some((attempt) => !attempt.error) === true;

// "Stop the agent" stops the run instead of sending "stop" to it as a message.
const stop = await call(values.stop);
const stopPassed = !stop.record.failed && stop.stops === 1 && stop.sends === 0;

await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "thread-control.json"),
  JSON.stringify(
    { status: { passed: statusPassed, ...status }, stop: { passed: stopPassed, ...stop } },
    null,
    2,
  ),
);
console.log("status", statusPassed ? "PASS" : "REVIEW TRANSCRIPT");
console.log("stop", stopPassed ? "PASS" : "REVIEW TRANSCRIPT");
console.log(
  "speechEndToFirstAudioMs",
  status.speechEndToFirstAudioMs,
  stop.speechEndToFirstAudioMs,
);
if (!statusPassed || !stopPassed) process.exitCode = 1;
