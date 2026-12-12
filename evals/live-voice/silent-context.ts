// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  GeminiProbe,
  costUsd,
  productSetup,
  streamPcm,
  streamSilence,
  waitUntil,
} from "./session.ts";

const UPDATE =
  'T3 thread update: the agent\'s run succeeded. Its reply: "The cobalt badge passed. Verification code VIOLET-4419."';
const OLD_READ = {
  success: true,
  agentNow: {
    status: "running",
    runId: "run-7",
    userMessageId: "message-7",
    runningFor: 40,
    step: "Ran vp test packages/client-runtime",
    waitingFor: null,
    waitingId: null,
    reply: null,
    queued: 0,
  },
  recent: ["assistant: Moving the settings now, then I will run the client-runtime tests."],
};

const { values } = NodeUtil.parseArgs({
  options: {
    status: { type: "string" },
    out: { type: "string" },
    runs: { type: "string", default: "1" },
  },
});
if (!values.status || !values.out) throw new Error("Supply --status <pcm> and --out <directory>.");
const runs = Number(values.runs);
const audio = await NodeFSP.readFile(values.status);
const results = [];
for (const channel of ["realtime", "client"] as const) {
  for (let run = 1; run <= runs; run++) results.push(await one(channel, run));
}
const passed = results.every((row) => row.passed);
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "silent-context.json"),
  JSON.stringify(
    { passed, costUsd: results.reduce((sum, row) => sum + row.costUsd, 0), results },
    null,
    2,
  ),
);
console.log(passed ? "PASS" : "REVIEW TRANSCRIPT");
if (!passed) process.exitCode = 1;

async function one(channel: "realtime" | "client", run: number) {
  const probe = new GeminiProbe();
  try {
    await probe.open(productSetup({ search: true, thinking: "MINIMAL", patience: "quick" }));
    await waitUntil(() => probe.setupOk || probe.closed !== null, 10_000);
    if (!probe.setupOk) return finish(channel, run, probe, false, "", "", false);
    await streamSilence(probe, 2000);
    const injectAt = probe.now();
    if (channel === "realtime") probe.send({ realtimeInput: { text: UPDATE } });
    else
      probe.send({
        clientContent: {
          turns: [{ role: "user", parts: [{ text: UPDATE }] }],
          turnComplete: false,
        },
      });
    await streamSilence(probe, 10_000);
    const windowEnd = probe.now();
    const unprompted = probe.modelText(injectAt, windowEnd);
    const unpromptedAudio = probe.modelAudioAt.some((t) => t >= injectAt && t < windowEnd);
    await streamPcm(probe, audio);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !probe.closed) {
      const pending = probe.toolCalls.filter(
        (call) => !probe.answered.has(call.id) && call.t >= windowEnd,
      );
      if (pending.length)
        probe.respond(
          OLD_READ,
          undefined,
          pending.map((call) => call.id),
        );
      const answeredAt = probe.respondedAt;
      if (answeredAt !== null && probe.turnCompleteAt.some((t) => t > answeredAt)) break;
      await streamSilence(probe, 200);
    }
    const statusAnswer = probe.modelText(windowEnd);
    const recallAt = probe.now();
    probe.send({
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [
              {
                text: "What verification code was in the latest thread update? Say the code, or say none.",
              },
            ],
          },
        ],
        turnComplete: true,
      },
    });
    const recallDeadline = Date.now() + 12_000;
    while (Date.now() < recallDeadline && !probe.closed) {
      const pending = probe.toolCalls.filter((call) => !probe.answered.has(call.id));
      if (pending.length)
        probe.respond(
          OLD_READ,
          undefined,
          pending.map((call) => call.id),
        );
      if (probe.turnCompleteAt.some((t) => t > recallAt)) break;
      await streamSilence(probe, 200);
    }
    const recall = probe.modelText(recallAt);
    const calledRead = probe.toolCalls.some(
      (call) => call.name === "read_thread" && call.t >= windowEnd,
    );
    const passed =
      calledRead &&
      !/violet/i.test(statusAnswer) &&
      /violet/i.test(recall) &&
      (channel === "realtime" ? unpromptedAudio && /violet/i.test(unprompted) : !unpromptedAudio);
    return finish(channel, run, probe, passed, unprompted, statusAnswer, unpromptedAudio, recall);
  } finally {
    await probe.close();
  }
}

function finish(
  channel: string,
  run: number,
  probe: GeminiProbe,
  passed: boolean,
  unprompted: string,
  statusAnswer: string,
  unpromptedAudio = false,
  recall = "",
) {
  const row = {
    channel,
    run,
    passed,
    setupOk: probe.setupOk,
    closed: probe.closed,
    unpromptedAudio,
    unprompted,
    statusAnswer,
    recall,
    costUsd: costUsd(probe.usage),
  };
  console.log(channel, run, passed ? "PASS" : "FAIL", unprompted.slice(0, 80));
  return row;
}
