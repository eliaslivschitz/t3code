import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  message: Schema.String,
}) {}

/**
 * What a command prints. `ChildProcessSpawner.string` returns the output of a failed command as if
 * it had worked, so a broken `git diff` would read as "nothing changed".
 */
export const commandOutput = Effect.fn("commandOutput")(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command);
  const [output, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      child.exitCode,
      Stream.runDrain(child.stderr),
    ],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) return yield* new CommandError({ message: `It exited with ${exitCode}.` });
  return output;
}, Effect.scoped);
