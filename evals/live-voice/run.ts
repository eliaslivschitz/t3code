// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console, effecttsgo/global-timers -- Standalone WebSocket and child-process integration eval.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { createGeminiLiveProtocolSession } from "../../packages/client-runtime/src/voice-input/geminiLive.ts";
import { defaultLivePreferences } from "../../packages/client-runtime/src/voice-input/geminiLiveHistory.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const { values } = NodeUtil.parseArgs({
  options: {
    origin: { type: "string" },
    task: { type: "string" },
    followup: { type: "string" },
    out: { type: "string" },
  },
});
if (
  !values.origin ||
  !values.task ||
  !values.followup ||
  !values.out ||
  !process.env.T3_VOICE_EVAL_SESSION
)
  throw new Error("Supply --origin, --task, --followup, --out and T3_VOICE_EVAL_SESSION.");

const origin = new URL(values.origin);
if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname))
  throw new Error("Use the local T3 host.");
const task = await NodeFSP.readFile(values.task);
const followup = await NodeFSP.readFile(values.followup);
const out = values.out;
await NodeFSP.mkdir(out, { recursive: true });
for (const provider of ["gemini", "openai"] as const) {
  const endpoint = new URL(
    "/api/voice/" + provider + "/live-token?threadMessage=1&threadSearch=1",
    origin,
  );
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + process.env.T3_VOICE_EVAL_SESSION },
  });
  if (!res.ok) throw new Error(provider + " token request failed: " + res.status);
  const { token } = (await res.json()) as { token: string };
  const controller = new AbortController();
  const expected = String(NodeCrypto.randomInt(11000, 99000));
  let recording: Promise<void> | undefined;
  const done = Promise.withResolvers<void>();
  const sent: string[] = [];
  let followupSent = false,
    reported = false,
    bytes = 0;
  const session = createGeminiLiveProtocolSession({
    token,
    provider,
    signal: controller.signal,
    preferences: { ...defaultLivePreferences, voice: provider === "openai" ? "marin" : "Zephyr" },
    thread: "Verification",
    visibleThread: [],
    allowThreadSearch: true,
    onReady() {
      void speak(task).catch(done.reject);
    },
    onAudioPcm16(frame) {
      bytes += frame.bytes.length;
    },
    onInterrupted() {},
    async onSendMessage(text) {
      sent.push(text);
      return (publish, signal) => {
        if (sent.length !== 1) return;
        const child = NodeChildProcess.spawn(
          process.execPath,
          ["-e", "setTimeout(()=>console.log(process.argv[1]),14000)", expected],
          { signal, stdio: ["ignore", "pipe", "ignore"] },
        );
        let output = "";
        child.stdout.on("data", (chunk) => {
          output += chunk;
        });
        child.on("error", (error) => {
          if (!signal.aborted) done.reject(error);
        });
        child.on("close", (code) => {
          if (signal.aborted) return;
          reported = true;
          publish({ status: code === 0 ? "completed" : "failed", text: output.trim() });
        });
        void NodeTimersPromises.setTimeout(1200)
          .then(() => speak(followup))
          .then(() => {
            followupSent = true;
          })
          .catch(done.reject);
      };
    },
    onClose(failed) {
      if (failed) done.reject(new Error(provider + " disconnected"));
      else done.resolve();
    },
    onRecord(record) {
      const spoken = record.transcript
        .filter((line) => line.speaker === "model")
        .map((line) => line.text)
        .join(" ")
        .replace(/(?<=\d),(?=\d{3}\b)/g, "");
      const paris = spoken.search(/paris/i),
        number = spoken.indexOf(expected);
      const passed =
        sent.length === 1 && followupSent && reported && bytes > 0 && paris >= 0 && number > paris;
      recording = NodeFSP.writeFile(
        NodePath.join(out, provider + ".json"),
        JSON.stringify(
          { provider, expected, sent, bytes, transcript: record.transcript, passed },
          null,
          2,
        ),
      ).then(() => {
        console.log(provider, passed ? "PASS" : "REVIEW TRANSCRIPT");
        if (!passed) process.exitCode = 1;
      });
    },
  });
  async function speak(pcm: Buffer) {
    for (let i = 0; i < pcm.length && !controller.signal.aborted; i += 3200) {
      session.sendAudioBase64(pcm.subarray(i, i + 3200).toString("base64"));
      await NodeTimersPromises.setTimeout(100);
    }
  }
  const timeout = setTimeout(() => controller.abort(), 50000);
  try {
    await done.promise;
    if (!recording) throw new Error(provider + " did not save a call record");
    await recording;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
