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
  options: { status: { type: "string" }, out: { type: "string" } },
});
if (!values.status || !values.out) throw new Error("Supply --status <pcm> and --out <directory>.");
const audio = await NodeFSP.readFile(values.status);
const result = await run();
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(values.out, "resume-pending.json"),
  JSON.stringify(result, null, 2),
);
console.log(result.passed ? "PASS" : "REVIEW TRANSCRIPT");
if (!result.passed) process.exitCode = 1;

async function run() {
  const first = new GeminiProbe();
  const setup = () =>
    withBehavior(
      onlyTools(productSetup({ search: true, thinking: "MINIMAL", patience: "quick" }), [
        "read_thread",
      ]),
      "NON_BLOCKING",
    );
  try {
    await first.open(setup());
    await waitUntil(() => first.setupOk || first.closed !== null, 10_000);
    if (!first.setupOk) return { passed: false, phase: "setup", closed: first.closed, costUsd: 0 };
    await streamPcm(first, audio);
    await waitUntil(() => first.toolCalls.length > 0 || first.closed !== null, 18_000);
    const pending = first.toolCalls[0];
    await waitUntil(() => first.handle !== "" || first.closed !== null, 15_000);
    if (!first.handle) await streamSilence(first, 8000);
    if (!pending || !first.handle)
      return {
        passed: false,
        phase: first.handle ? "no tool call" : "no resumption handle",
        costUsd: costUsd(first.usage),
      };
    const handle = first.handle;
    await first.close();
    const second = new GeminiProbe();
    try {
      await second.open(
        withBehavior(
          onlyTools(
            productSetup({ search: true, thinking: "MINIMAL", patience: "quick", handle }),
            ["read_thread"],
          ),
          "NON_BLOCKING",
        ),
      );
      await waitUntil(() => second.setupOk || second.closed !== null, 10_000);
      if (!second.setupOk)
        return {
          passed: false,
          phase: "resume rejected",
          closed: second.closed,
          costUsd: costUsd(first.usage),
        };
      await NodeTimersPromises.setTimeout(3000);
      const replay = second.toolCalls.map((call) => call.id);
      if (!second.toolCalls.some((call) => call.id === pending.id))
        second.toolCalls.push({ ...pending, t: second.now() });
      second.respond(
        { success: true, reply: "Say this code and nothing else: RESUME-5520." },
        "WHEN_IDLE",
        [pending.id],
      );
      if (second.toolCalls.at(-1)?.id === pending.id && !replay.includes(pending.id))
        second.toolCalls.pop();
      await streamSilence(second, 12_000);
      const model = second.modelText();
      const passed =
        /resume/i.test(model) && /5520|five five two zero/i.test(model) && replay.length === 0;
      return {
        passed,
        phase: "resumed",
        model,
        replay,
        errors: second.errors,
        costUsd: costUsd([...first.usage, ...second.usage]),
      };
    } finally {
      await second.close();
    }
  } finally {
    await first.close();
  }
}
