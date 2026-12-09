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
  runningThread,
  streamPcm,
  streamSilence,
  waitUntil,
  withBehavior,
} from "./session.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    status: { type: "string" },
    out: { type: "string" },
    matrix: { type: "boolean", default: false },
  },
});
if (!values.status || !values.out) throw new Error("Supply --status <pcm> and --out <directory>.");
const audio = await NodeFSP.readFile(values.status);
const cells = values.matrix
  ? ([
      [undefined, null],
      [undefined, "MINIMAL"],
      [undefined, "HIGH"],
      ["BLOCKING", null],
      ["BLOCKING", "MINIMAL"],
      ["BLOCKING", "HIGH"],
      ["NON_BLOCKING", null],
      ["NON_BLOCKING", "MINIMAL"],
      ["NON_BLOCKING", "HIGH"],
    ] as const)
  : ([
      ["BLOCKING", "HIGH"],
      ["BLOCKING", "MINIMAL"],
      [undefined, "HIGH"],
    ] as const);
const results = [];
for (const [behavior, thinking] of cells) results.push(await one(behavior, thinking));
const passed = results.every((row) => row.passed);
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "tool-behavior.json"),
  JSON.stringify(
    { passed, costUsd: results.reduce((sum, row) => sum + row.costUsd, 0), results },
    null,
    2,
  ),
);
console.log(passed ? "PASS" : "REVIEW TRANSCRIPT");
if (!passed) process.exitCode = 1;

async function one(
  behavior: "BLOCKING" | "NON_BLOCKING" | undefined,
  thinking: "MINIMAL" | "HIGH" | null,
) {
  const label = `${behavior ?? "unset"}-${thinking ?? "default"}`;
  const probe = new GeminiProbe();
  try {
    const setup = withBehavior(
      onlyTools(productSetup({ search: true, thinking, patience: "quick" }), [
        "read_thread",
        "search_visible_thread",
      ]),
      behavior,
    );
    await probe.open(setup);
    await waitUntil(() => probe.setupOk || probe.closed !== null, 10_000);
    if (!probe.setupOk) {
      const rejected =
        behavior === "BLOCKING" && thinking === "HIGH" && probe.closed?.code === 1007;
      return done(label, probe, rejected, null, false, "");
    }
    const hold = (async () => {
      const got = await waitUntil(
        () => probe.toolCalls.length > 0 || probe.closed !== null,
        22_000,
      );
      if (!got || !probe.toolCalls[0]) return;
      await NodeTimersPromises.setTimeout(2000);
      probe.respond({
        success: true,
        agentNow: { ...runningThread, step: "Ran the cobalt badge check" },
        recent: ["assistant: Step code KITE-2291."],
      });
    })();
    const clip = await streamPcm(probe, audio);
    await streamSilence(probe, 14_000);
    await hold;
    await streamSilence(probe, 8_000);
    const respondedAt = probe.respondedAt;
    const spokeBefore =
      probe.modelAudioAt.some(
        (t) => t >= clip.start && (respondedAt === null || t < respondedAt),
      ) || probe.modelText(clip.start, respondedAt ?? Infinity).length > 0;
    const names = probe.toolCalls.map((call) => call.name);
    const duplicate = names.some((name, index) => names.indexOf(name) !== index);
    const passed =
      !duplicate &&
      ((thinking === "HIGH" && behavior !== "BLOCKING" && spokeBefore) ||
        (thinking !== "HIGH" && probe.toolCalls.length === 1 && !spokeBefore));
    return done(label, probe, passed, clip.speechEnd, spokeBefore, probe.modelText());
  } finally {
    await probe.close();
  }
}

function done(
  label: string,
  probe: GeminiProbe,
  passed: boolean,
  speechEnd: number | null,
  spokeBefore: boolean,
  model: string,
) {
  const first = probe.modelAudioAt[0];
  const row = {
    label,
    passed,
    setupOk: probe.setupOk,
    closed: probe.closed,
    calls: probe.toolCalls.map((call) => call.name),
    spokeBeforeToolResponse: spokeBefore,
    speechEndToFirstAudioMs:
      first === undefined || speechEnd === null ? null : Math.round(first - speechEnd),
    model,
    costUsd: costUsd(probe.usage),
  };
  console.log(label, passed ? "PASS" : "FAIL", probe.closed?.reason ?? model.slice(0, 80));
  return row;
}
