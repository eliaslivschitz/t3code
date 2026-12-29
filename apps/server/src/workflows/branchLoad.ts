import { worstHostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as HostResources from "../resourceTelemetry/HostResources.ts";

export const branchLoad = Effect.gen(function* () {
  const host = yield* Effect.serviceOption(HostResources.HostResources);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const folder = environment.T3_HEAVY_QUEUE_DIR || path.join(home, ".t3", "heavy-queue");
  const file = path.join(folder, "queue.sqlite");
  const available = yield* HostProcess.AvailableMemoryBytes;
  const total = yield* HostProcess.TotalMemoryBytes;
  return Effect.gen(function* () {
    if (available() < total() * 0.1) return true;
    if (
      Option.isSome(host) &&
      worstHostPressureLevel(yield* host.value.readPressure) === "severe"
    ) {
      return true;
    }
    if (!(yield* fs.exists(file))) return false;
    const now = yield* Clock.currentTimeMillis;
    // scripts/lib/heavy-queue.ts expires heartbeats after 90s. Give even a queued build room
    // to start. Its writer owns all setup and cleanup, including creation of the database.
    return yield* Effect.try({
      try: () => {
        const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          return (
            db.prepare("SELECT 1 FROM jobs WHERE seenAt >= ? LIMIT 1").get(now - 90_000) !==
            undefined
          );
        } finally {
          db.close();
        }
      },
      catch: () => "queue-unavailable" as const,
    });
  }).pipe(Effect.orElseSucceed(() => true));
});
