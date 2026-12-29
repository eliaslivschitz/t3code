#!/usr/bin/env node
// Heavy jobs on one PC take turns. lib/heavy-queue.ts has the rules, and how to turn that off.
//
//   node scripts/heavy-queue.ts                       who runs and who waits
//   node scripts/heavy-queue.ts android -- <command>  wait, run the command, return its exit code
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  describeJob,
  HEAVY_KINDS,
  HEAVY_TURN_ENV,
  inQueue,
  queueFolder,
  readQueue,
  withHeavyTurn,
} from "./lib/heavy-queue.ts";

// Checking all of an app takes 4 to 7 GB, the types of the RPC client about 9. Other lists take 1 to 4.
const LARGE = [
  "apps/mobile/src",
  "apps/server/src",
  "apps/web/src",
  "packages/client-runtime/src/rpc/client.ts",
];

/** Only a `vp check` of some paths can be small. Without a path it checks the whole repository. */
const isSmallCheck = Effect.fn("heavyQueue.isSmallCheck")(function* (
  command: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const start = command.findIndex((word, at) => word === "check" && command[at - 1] === "vp") + 1;
  const paths = command.slice(start).filter((argument) => !argument.startsWith("-"));
  const covers = (given: string, large: string) =>
    !path.relative(path.resolve(given), path.resolve(large)).startsWith("..");
  return (
    start > 0 &&
    paths.length > 0 &&
    !paths.some((given) => LARGE.some((large) => covers(given, large)))
  );
});

const showQueue = Effect.fn("heavyQueue.show")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* queueFolder;
  if (!(yield* fs.exists(folder))) {
    return yield* Console.log(`The queue is off: there is no folder ${folder}.`);
  }
  const lines = yield* inQueue(folder, (db, now) => {
    const { running, waiting } = readQueue(db, now);
    return [
      ...running.map((job) => `running: ${describeJob(job, now)}`),
      ...waiting.map((job) => `waiting: ${describeJob(job, now)}`),
    ];
  });
  yield* Console.log(lines.join("\n") || "Nothing runs and nothing waits.");
});

const runCommand = Effect.fn("heavyQueue.run")(function* (command: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const spawn = yield* resolveSpawnCommand(command[0]!, command.slice(1));
  const child = yield* spawner.spawn(
    ChildProcess.make(spawn.command, spawn.args, {
      shell: spawn.shell,
      env: HEAVY_TURN_ENV,
      extendEnv: true,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  return yield* child.exitCode;
}, Effect.scoped);

const command = Command.make(
  "heavy-queue",
  {
    kind: Argument.Literals("kind", HEAVY_KINDS).pipe(Argument.optional),
    command: Argument.String("command").pipe(
      Argument.withDescription("The command to run (pass after `--`)."),
      Argument.variadic(),
    ),
  },
  Effect.fn("heavyQueue")(function* ({ kind, command }) {
    if (Option.isNone(kind)) return yield* showQueue();
    if (command.length === 0) return yield* Effect.fail("Pass the command to run after `--`.");
    const run = runCommand(command);
    const free = kind.value === "check" && (yield* isSmallCheck(command));
    const exitCode = yield* free ? run : run.pipe(withHeavyTurn(kind.value, command.join(" ")));
    yield* Effect.sync(() => (process.exitCode = exitCode));
  }),
).pipe(Command.withDescription("Heavy jobs on one PC take turns."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
