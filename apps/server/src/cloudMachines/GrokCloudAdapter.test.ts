import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { GROK_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";
import { makeGrokCloudAdapter } from "./GrokCloudAdapter.ts";

/** A pushed commit of a public GitHub project, so the message is allowed to leave. */
const FAKE_GIT = `
import { mkdirSync } from "node:fs";
const args = process.argv.slice(2);
const answers = {
  "rev-parse --verify HEAD": "${"a".repeat(40)}",
  "symbolic-ref --short -q HEAD": "main",
  "remote": "origin",
  "config branch.main.remote": "origin",
  "remote get-url origin": "https://github.com/t3-fake/project",
};
if (args.includes("clone")) mkdirSync(args.at(-1));
else if (args[0] === "for-each-ref") console.log("refs/remotes/origin/main");
else console.log(answers[args.join(" ")] ?? "");
`;

/** \`grok cloud send --format json\` as recorded from Grok 2.0.1. */
const FAKE_GROK = `
const { FAKE_TURN: turn } = process.env;
if (process.env.CURSOR_API_KEY !== "key" || !process.env.GROK_HOME) process.exit(2);
console.error("Checking git status\\nCreating cloud agent");
if (turn === "limit") {
  console.error("Error: Failed to start the cloud agent: the backend answered 429: You've hit your usage limit.");
  process.exit(1);
}
if (turn === "crash") process.exit(1);
console.log(JSON.stringify({ bcId: "bc-" + turn, status: "CREATING" }));
`;

const STEPS = [
  ["status", { status: "RUNNING" }],
  ["thinking", { text: "Hm" }],
  ["assistant", { text: "Loo" }],
  ["assistant", { text: "king." }],
  ["tool_call", { status: "running" }],
  ["tool_call", { status: "completed" }],
  ["assistant", { text: "Done." }],
  ["done", {}],
] as const;

const fixture = Effect.fn("GrokCloudContract.fixture")(function* (turn = "done") {
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    prefix: "t3-fake-grok-cloud-",
  });
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const starting = yield* Deferred.make<void>();
  const calls: Array<string> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const respond = (body: string, status = 200) =>
        HttpClientResponse.fromWeb(request, new Response(body, { status }));
      const url = new URL(request.url);
      if (url.host === "github.com") return respond("");
      const [, kind, run, action] =
        /^\/v1\/agents\/bc-(\w+)\/runs(?:\/([\w-]+))?(?:\/(\w+))?$/u.exec(url.pathname) ?? [];
      const works = kind === "hang" || kind === "late";
      const status = works ? "RUNNING" : kind === "break" ? "ERROR" : "FINISHED";
      const answer = {
        id: "run-1",
        status,
        ...(status === "FINISHED" ? { result: "Done." } : {}),
        ...(status === "ERROR" ? { error: { message: "The model is not supported." } } : {}),
      };
      calls.push(`${request.method} ${action ?? run ?? "runs"}`);
      if (action === "cancel") return respond("{}");
      if (action === "stream") {
        const events = STEPS.map(
          ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
        ).join("");
        return works
          ? HttpClientResponse.fromWeb(
              request,
              new Response(Stream.toReadableStream(Stream.never), { status: 200 }),
            )
          : respond(events);
      }
      if (run !== undefined) return respond(JSON.stringify(answer));
      return request.method === "POST"
        ? respond(JSON.stringify({ run: { ...answer, status: "RUNNING" } }), 201)
        : respond(JSON.stringify({ items: kind === "late" && calls.length === 1 ? [] : [answer] }));
    }),
  );
  writeFakeCli({ directory, name: "git", source: FAKE_GIT });
  const pathName = Object.keys(environment).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const delimiter = path.sep === "\\" ? ";" : ":";
  const adapter = yield* makeGrokCloudAdapter({
    instanceId: ProviderInstanceId.make("grok-cloud-contract"),
    binaryPath: Deferred.succeed(starting, undefined).pipe(
      Effect.as(
        writeFakeCli({ directory, name: "grok", source: FAKE_GROK, env: { FAKE_TURN: turn } }),
      ),
    ),
    environment: {
      ...environment,
      [pathName]: `${directory}${delimiter}${environment[pathName] ?? ""}`,
    },
    apiKey: Effect.succeed("key"),
  }).pipe(Effect.provideService(HttpClient.HttpClient, http));
  return { adapter, starting, calls };
});

AdapterContract.suite("GrokCloudAdapter", {
  driver: GROK_CLOUD_DRIVER,
  defaultModel: "grok-4.7",
  layer: Layer.empty,
  liveClock: true,
  idle: () => fixture(),
  basicTurn: () => fixture(),
  multiTurn: () => fixture(),
  interruptTurn: () => fixture("hang"),
  turnFailure: () => fixture("break"),
  usageLimitFailure: () => fixture("limit"),
  transportCrashMidTurn: () =>
    fixture("crash").pipe(Effect.map((crash) => ({ ...crash, triggerCrash: Effect.void }))),
  runtimeRequest: { unsupported: "Grok Cloud asks for no approvals" },
  hungOpen: { unsupported: "Opening a session starts no process" },
});

it.live("reports each step once, then the answer", () =>
  Effect.gen(function* () {
    const { adapter } = yield* fixture();
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const harness = yield* AdapterHarness.open(adapter, { cwd, model: "grok-4.7" });
    const thread = yield* harness.ensureThread();
    const { turn } = yield* thread.turn("Fix it.");
    const text = harness.assistantText(turn);
    assert.deepEqual(text.match(/Looking\.|Done\./gu), ["Looking.", "Done."]);
  }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
);

it.live("a Stop while the agent is being started ends its work in the cloud", () =>
  Effect.gen(function* () {
    const { adapter, starting, calls } = yield* fixture("late");
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const harness = yield* AdapterHarness.open(adapter, { cwd, model: "grok-4.7" });
    const thread = yield* harness.ensureThread();
    const turn = yield* thread.startTurn("Fix it.");
    yield* Deferred.await(starting);
    yield* turn.interrupt();
    assert.equal((yield* turn.awaitTerminal()).status, "interrupted");
    assert.deepEqual(calls, ["GET runs", "GET runs", "POST cancel"]);
  }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
);
