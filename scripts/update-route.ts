#!/usr/bin/env node
// Prints how a feature or a change reaches each device.
//
//   vp run update-route camera            files with "camera" in their path
//   vp run update-route apps/web/src      files in a folder
//   vp run update-route --since main      files changed since main, uncommitted ones included
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";

import { commandOutput } from "./lib/command-output.ts";
import { routeSteps } from "./lib/update-route.ts";

const git = Effect.fn("updateRoute.git")(function* (...args: ReadonlyArray<string>) {
  const output = yield* commandOutput(
    ChildProcess.make("git", ["-c", "core.quotepath=false", ...args], {
      cwd: `${import.meta.dirname}/..`,
      stderr: "inherit",
    }),
  );
  return output.split(/\r?\n/).filter((line) => line.length > 0);
});

const count = (files: ReadonlyArray<string>) =>
  `${files.length} ${files.length === 1 ? "file" : "files"}`;

function places(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const folders = Map.groupBy(files, (file) => file.split("/").slice(0, -1).slice(0, 5).join("/"));
  const lines = [...folders]
    .sort(([, left], [, right]) => right.length - left.length)
    .map(([folder, inside]) =>
      inside.length === 1 ? inside[0]! : `${folder}/ (${count(inside)})`,
    );
  return lines.length > 8 ? [...lines.slice(0, 7), `and ${lines.length - 7} more places`] : lines;
}

const command = Command.make(
  "update-route",
  {
    words: Argument.String("word").pipe(
      Argument.withDescription("Folders, or words that appear in a path, such as camera."),
      Argument.variadic(),
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription("Take the files changed since this ref instead of all files."),
      Flag.optional,
    ),
  },
  Effect.fn("updateRoute")(function* ({ words, since }) {
    if (words.length === 0 && Option.isNone(since)) {
      yield* Console.log("Name a folder, a word such as camera, or --since <ref>.");
      return;
    }
    const wanted = words.map((word) => word.replaceAll("\\", "/").toLowerCase());
    const listed = Option.isSome(since)
      ? [
          ...(yield* git("diff", "--name-only", "--no-renames", "--merge-base", since.value)),
          ...(yield* git("ls-files", "--others", "--exclude-standard")),
        ]
      : yield* git("ls-files");
    const files = listed.filter((file) =>
      wanted.every((word) => file.toLowerCase().includes(word)),
    );
    const steps = routeSteps(files);
    const delivered = new Set(steps.flatMap((step) => step.files)).size;
    for (const step of steps) {
      const lines = places(step.files).map((line) => `    ${line}`);
      yield* Console.log(
        `${step.title}: ${count(step.files)}\n  ${step.owner}\n${lines.join("\n")}\n`,
      );
    }
    yield* Console.log(
      `${count(files)}, ${files.length - delivered} of them for no device: tests, docs, tools, other platforms.`,
    );
  }),
).pipe(Command.withDescription("Prints how a feature or a change reaches each device."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
