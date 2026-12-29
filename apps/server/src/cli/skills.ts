import { SkillLibraryError } from "@t3tools/contracts/agentTools";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";

const inspect = Effect.fn("skills.inspect")(function* (
  mode: "list" | "search" | "show",
  query = "",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const lines: string[] = [];
  for (const root of ["skills-disabled", "skills"]) {
    const directory = path.join(home, ".t3", root);
    if (!(yield* fs.exists(directory))) continue;
    for (const name of yield* fs.readDirectory(directory)) {
      if (name.startsWith(".") || !name.toLowerCase().includes(query.toLowerCase())) continue;
      if (mode === "show" && name !== query) continue;
      const file = path.join(directory, name, "SKILL.md");
      if (!(yield* fs.exists(file))) continue;
      if (mode === "show") return yield* Console.log(yield* fs.readFileString(file));
      lines.push(name);
    }
  }
  if (mode === "show") return yield* new SkillLibraryError({ message: "No such personal skill." });
  yield* Console.log([...new Set(lines)].toSorted().join("\n"));
});

export const skillsCommand = Command.make("skills").pipe(
  Command.withDescription("Read local personal skills without enabling them."),
  Command.withSubcommands([
    Command.make("list").pipe(Command.withHandler(() => inspect("list"))),
    Command.make("search", { query: Argument.String("query") }).pipe(
      Command.withHandler(({ query }) => inspect("search", query)),
    ),
    Command.make("show", { name: Argument.String("name") }).pipe(
      Command.withHandler(({ name }) => inspect("show", name)),
    ),
  ]),
);
