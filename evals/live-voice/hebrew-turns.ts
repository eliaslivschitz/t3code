// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeTimersPromises from "node:timers/promises";
import { createGeminiLiveProtocolSession } from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import {
  defaultLivePreferences,
  type LiveCallRecord,
} from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";
import type { LiveThreadState } from "../../packages/client-runtime/src/voice-input/liveThreadFeed.ts";
import { mintLocked, productSetup, speechEndMs, waitUntil } from "./session.ts";

const rows = [
  "user: What is still running in the background?",
  "assistant: magpie-gateway is still defined as a hidden scheduled task. It was not deleted. Two terminal windows remain, and neither is a T3 service.",
];
const state: LiveThreadState = {
  status: "running",
  runId: "run-7",
  userMessageId: "message-7",
  runningFor: 40,
  step: "Checked scheduled tasks",
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 0,
};

const { values } = NodeUtil.parseArgs({
  options: {
    he1: { type: "string" },
    he2: { type: "string" },
    he3: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.he1 || !values.he2 || !values.he3 || !values.out)
  throw new Error("Supply --he1, --he2, --he3 and --out.");
const clips = {
  he1: await NodeFSP.readFile(values.he1),
  he2: await NodeFSP.readFile(values.he2),
  he3: await NodeFSP.readFile(values.he3),
};
const turns = await call(async (send, _audio, heardAfter) => {
  const latencies = [];
  for (const clip of [clips.he1, clips.he2, clips.he3]) {
    const started = Date.now();
    await play(send, clip);
    const speechEnd = started + speechEndMs(clip);
    await play(send, Buffer.alloc(3200), 140);
    latencies.push(heardAfter(speechEnd));
  }
  return latencies;
});
const barge = await call(async (send, audio, heardAfter) => {
  const latencies = [];
  const started = Date.now();
  await play(send, clips.he1);
  const speechEnd = started + speechEndMs(clips.he1);
  for (let i = 0; i < 200 && audio() === 0; i++) await play(send, Buffer.alloc(3200));
  latencies.push(heardAfter(speechEnd));
  if (audio() === 0) return latencies;
  await NodeTimersPromises.setTimeout(700);
  const bargeStart = Date.now();
  await play(send, clips.he3);
  const bargeEnd = bargeStart + speechEndMs(clips.he3);
  await play(send, Buffer.alloc(3200), 140);
  latencies.push(heardAfter(bargeEnd));
  return latencies;
});
const checking = /checking[\s\S]{0,80}checking|אבדוק[\s\S]{0,80}אבדוק|בודק[\s\S]{0,60}בודק/i;
const turnsPassed =
  !turns.failed && turns.userLines >= 3 && !checking.test(turns.model) && turns.interrupted === 0;
const bargePassed = !barge.failed && barge.interrupted === 1 && !checking.test(barge.model);
const passed = turnsPassed && bargePassed;
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "hebrew-turns.json"),
  JSON.stringify({ passed, turns, barge }, null, 2),
);
console.log("turns", turnsPassed ? "PASS" : "REVIEW TRANSCRIPT");
console.log("barge", bargePassed ? "PASS" : "REVIEW TRANSCRIPT");
console.log("turns speechEndToFirstAudioMs", turns.speechEndToFirstAudioMs.join(","));
console.log("barge speechEndToFirstAudioMs", barge.speechEndToFirstAudioMs.join(","));
if (!passed) process.exitCode = 1;

async function call(
  speak: (
    send: (chunk: Buffer) => void,
    audio: () => number,
    heardAfter: (speechEnd: number) => number | null,
  ) => Promise<Array<number | null>>,
) {
  const token = await mintLocked(
    productSetup({
      send: true,
      search: true,
      thinking: "MINIMAL",
      patience: "balanced",
      language: "he",
      thread: "Background windows",
      visibleThread: rows,
      feed: state,
    }),
  );
  const controller = new AbortController();
  const recorded = Promise.withResolvers<LiveCallRecord>();
  let interrupted = 0;
  let modelAudio = 0;
  let ready = false;
  const audioTimes: number[] = [];
  const session = createGeminiLiveProtocolSession({
    token,
    signal: controller.signal,
    preferences: { ...defaultLivePreferences, language: "he" },
    thread: "Background windows",
    visibleThread: rows,
    readVisibleThread: () => rows,
    threadFeed: { read: () => state, rows: () => rows, queue: () => [], subscribe: () => {} },
    allowThreadSearch: true,
    onSendMessage: async () => {},
    onReady: () => {
      ready = true;
    },
    onInterrupted: () => {
      interrupted++;
    },
    onAudioPcm16: () => {
      modelAudio++;
      audioTimes.push(Date.now());
    },
    onClose: () => {},
    onRecord: recorded.resolve,
  });
  await waitUntil(() => ready, 15_000);
  const speechEndToFirstAudioMs = await speak(
    (chunk) => {
      session.sendAudioBase64(chunk.toString("base64"));
    },
    () => modelAudio,
    (speechEnd) => {
      const first = audioTimes.find((at) => at >= speechEnd);
      return first === undefined ? null : Math.round(first - speechEnd);
    },
  );
  controller.abort();
  const record = await Promise.race([
    recorded.promise,
    NodeTimersPromises.setTimeout(5000).then(() => null),
  ]);
  const transcript = record?.transcript ?? [];
  return {
    failed: record?.failed ?? true,
    interrupted,
    userLines: transcript.filter((line) => line.speaker === "user").length,
    user: transcript
      .filter((line) => line.speaker === "user")
      .map((line) => line.text)
      .join(" | "),
    model: transcript
      .filter((line) => line.speaker === "model")
      .map((line) => line.text)
      .join(" "),
    speechEndToFirstAudioMs,
  };
}

async function play(send: (chunk: Buffer) => void, pcm: Buffer, times = 1) {
  for (let time = 0; time < times; time++) {
    for (let offset = 0; offset < pcm.length; offset += 3200) {
      const chunk = pcm.subarray(offset, Math.min(pcm.length, offset + 3200));
      send(chunk);
      await NodeTimersPromises.setTimeout(Math.max(20, Math.round((chunk.length / 3200) * 100)));
    }
  }
}
