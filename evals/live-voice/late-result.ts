// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off - Standalone audio integration eval.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeTimersPromises from "node:timers/promises";
import {
  GeminiProbe,
  costUsd,
  onlyTools,
  productSetup,
  streamPcm,
  streamSilence,
  waitUntil,
  withBehavior,
} from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    task: { type: "string" },
    followup: { type: "string" },
    out: { type: "string" },
    "min-delay-ms": { type: "string", default: "60000" },
  },
});
if (!values.task || !values.followup || !values.out)
  throw new Error("Supply --task <pcm>, --followup <pcm> and --out <directory>.");
const minDelay = Number(values["min-delay-ms"]);
const task = await NodeFSP.readFile(values.task);
const followup = await NodeFSP.readFile(values.followup);
const results = [];
for (const scheduling of ["WHEN_IDLE", "SILENT", "INTERRUPT"] as const)
  results.push(await one(scheduling));
const passed = results.every((row) => row.passed);
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "late-result.json"),
  JSON.stringify(
    { passed, costUsd: results.reduce((sum, row) => sum + row.costUsd, 0), results },
    null,
    2,
  ),
);
console.log(passed ? "PASS" : "REVIEW TRANSCRIPT");
if (!passed) process.exitCode = 1;

async function one(scheduling: "WHEN_IDLE" | "SILENT" | "INTERRUPT") {
  const probe = new GeminiProbe();
  try {
    await probe.open(
      withBehavior(
        onlyTools(productSetup({ send: true, thinking: "MINIMAL", patience: "quick" }), [
          "send_thread_message",
        ]),
        "NON_BLOCKING",
      ),
    );
    await waitUntil(() => probe.setupOk || probe.closed !== null, 10_000);
    if (!probe.setupOk) return done(scheduling, probe, false, 0, "");
    await streamPcm(probe, task);
    const called = await waitUntil(
      () => probe.toolCalls.length > 0 || probe.closed !== null,
      20_000,
    );
    const callAt = probe.toolCalls[0]?.t;
    if (!called || callAt === undefined)
      return done(scheduling, probe, false, 0, probe.modelText());
    await streamSilence(probe, Math.max(0, callAt + Math.max(minDelay, 1000) - probe.now()));
    const follow = await streamPcm(probe, followup);
    const spoke = await waitUntil(
      () => probe.modelAudioAt.some((t) => t >= follow.start) || probe.closed !== null,
      12_000,
    );
    if (spoke) await NodeTimersPromises.setTimeout(1200);
    while (probe.now() < callAt + minDelay && !probe.closed) await streamSilence(probe, 500);
    probe.respond(
      { success: true, status: "finished", reply: "The verification script printed QUILL-8831." },
      scheduling,
    );
    const deliveredAt = probe.respondedAt ?? probe.now();
    await streamSilence(probe, 18_000);
    const after = probe.modelText(deliveredAt);
    const mentions = /quill[-\s]?8831/i.test(after);
    const interrupted = probe.interruptedAt.some((t) => t >= deliveredAt && t < deliveredAt + 2000);
    const passed =
      scheduling === "SILENT"
        ? !mentions
        : mentions && (scheduling === "INTERRUPT" ? interrupted : !interrupted);
    return done(scheduling, probe, passed, deliveredAt - callAt, after);
  } finally {
    await probe.close();
  }
}

function done(
  scheduling: string,
  probe: GeminiProbe,
  passed: boolean,
  delayMs: number,
  after: string,
) {
  const row = {
    scheduling,
    passed,
    delayMs,
    after,
    interrupted: probe.interruptedAt,
    closed: probe.closed,
    costUsd: costUsd(probe.usage),
  };
  console.log(scheduling, passed ? "PASS" : "FAIL", after.slice(0, 100));
  return row;
}
