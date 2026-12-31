import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { makeCodexCloudAdapter } from "./CodexCloudAdapter.ts";
import { CODEX_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";

/** `codex exec --cloud --json` as recorded from Codex 0.180.0, answering the prompt on stdin. */
const FAKE_CODEX = `
import { readFileSync } from "node:fs";
const prompt = readFileSync(0, "utf8");
const say = (event) => console.log(JSON.stringify(event));
const args = process.argv.slice(2);
if (!args.includes("--cloud") || args.at(-1) !== "-") {
  console.error("unexpected arguments: " + args.join(" "));
  process.exit(2);
}
if (args[1] === "resume" && args.at(-2) !== "cloud-thread-1") {
  console.error("unknown thread");
  process.exit(1);
}
if (args[1] === "resume" && args.includes("--model")) {
  say({ type: "error", message: "Cloud resume uses the thread's saved environment and model" });
  process.exit(1);
}
say({ type: "thread.started", thread_id: "cloud-thread-1" });
say({ type: "turn.started" });
if (prompt.includes("hang")) {
  setInterval(() => {}, 1_000);
} else if (prompt.includes("crash")) {
  process.exit(1);
} else if (prompt.includes("limit")) {
  say({ type: "turn.failed", error: { message: "You've hit your usage limit." } });
  process.exit(1);
} else if (prompt.includes("break")) {
  say({ type: "turn.failed", error: { message: "The model is not supported." } });
  process.exit(1);
} else {
  say({
    type: "item.completed",
    item: { id: "item_0", type: "agent_message", text: prompt.includes("repeat") ? prompt : "Done.", phase: "final_answer" },
  });
  say({ type: "turn.completed", usage: {} });
}
`;

const fixture = Effect.fn("CodexCloudContract.fixture")(function* (prompt?: string) {
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    prefix: "t3-fake-codex-cloud-",
  });
  const adapter = yield* makeCodexCloudAdapter({
    instanceId: ProviderInstanceId.make("codex-cloud-contract"),
    binaryPath: writeFakeCli({ directory, name: "codex", source: FAKE_CODEX }),
    environment: yield* HostProcess.Environment,
  });
  return { adapter, ...(prompt === undefined ? {} : { prompt }) };
});

AdapterContract.suite("CodexCloudAdapter", {
  driver: CODEX_CLOUD_DRIVER,
  defaultModel: "gpt-6.3-astra",
  layer: FetchHttpClient.layer,
  liveClock: true,
  idle: () => fixture(),
  basicTurn: () => fixture(),
  multiTurn: () => fixture(),
  interruptTurn: () => fixture("hang"),
  turnFailure: () => fixture("break"),
  usageLimitFailure: () => fixture("limit"),
  transportCrashMidTurn: () =>
    fixture("crash").pipe(Effect.map((crash) => ({ ...crash, triggerCrash: Effect.void }))),
  runtimeRequest: { unsupported: "Codex Cloud asks for no approvals" },
  hungOpen: { unsupported: "Opening a session starts no process" },
});

it.live("keeps what was said on this computer out of the cloud", () =>
  Effect.gen(function* () {
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "t3-codex-cloud-history-",
    });
    const { adapter } = yield* fixture();
    const harness = yield* AdapterHarness.open(adapter, { cwd, model: "gpt-6.3-astra" });
    const thread = yield* harness.ensureThread();
    const history = "Local file contents.\n\n";
    const { turn } = yield* thread.turn(`${history}Please repeat this.`, {
      inlineContextLength: history.length,
    });
    const received = harness.assistantText(turn);
    assert.include(received, "Please repeat this.");
    assert.notInclude(received, "Local file contents.");
  }).pipe(
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer.pipe(Layer.provideMerge(AdapterHarness.testLayer()))),
  ),
);
