import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { call as callKernel32 } from "./windowsJob.ts";

const PROCESS_SET_QUOTA = 0x0100;
const QUOTA_LIMITS_HARDWS_MIN_ENABLE = 0x1;
const QUOTA_LIMITS_HARDWS_MAX_DISABLE = 0x8;

const keepInMemory = (pid: number, bytes: number) => {
  const target = callKernel32("OpenProcess", [PROCESS_SET_QUOTA, 0, pid], true) as bigint;
  if (target === 0n) return false;
  try {
    const minimum = BigInt(Math.floor(bytes));
    return (
      callKernel32(
        "SetProcessWorkingSetSizeEx",
        [
          target,
          minimum,
          minimum * 2n,
          QUOTA_LIMITS_HARDWS_MIN_ENABLE | QUOTA_LIMITS_HARDWS_MAX_DISABLE,
        ],
        false,
      ) !== 0
    );
  } finally {
    callKernel32("CloseHandle", [target], false);
  }
};

/**
 * Agents and their builds can take every core and most of the memory of a Windows PC. Windows then
 * runs the server late and moves its memory to disk, so it freezes and clients lose it. This puts a
 * process ahead of that work and keeps up to `residentBytes` of it in memory. What it starts still
 * runs at normal priority. Other systems allow neither without root.
 */
export const keepResponsive = Effect.fn("process.keepResponsive")(
  function* (pid: number, residentBytes: number) {
    // A server run from source is for development and must not slow the installed one.
    if (import.meta.url.endsWith(".ts") || (yield* HostProcess.Platform) !== "win32") return;
    const kept = yield* Effect.sync(() => {
      NodeOS.setPriority(pid, NodeOS.constants.priority.PRIORITY_ABOVE_NORMAL);
      return keepInMemory(pid, residentBytes);
    });
    if (kept) return;
    yield* Effect.logWarning("Windows did not keep a process in memory", { pid, residentBytes });
  },
  (effect, pid) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Windows did not let a process run ahead of agents", { pid, cause }),
      ),
    ),
);

/** The server's usual size on a busy PC, less where that would be a large part of the memory. */
export const keepServerResponsive = Effect.gen(function* () {
  const totalMemoryBytes = yield* HostProcess.TotalMemoryBytes;
  yield* keepResponsive(process.pid, Math.min(1.5 * 1024 ** 3, totalMemoryBytes() / 16));
});
