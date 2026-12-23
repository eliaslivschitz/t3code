// oxlint-disable effecttsgo/node-builtin-import -- the camera editor is a child process of this server.
// oxlint-disable effecttsgo/global-timers, effecttsgo/global-console -- restart runs at the child-process callback boundary.
// desktop-only: camera edit is a host worker with no client surface
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

const RESTART_MS = 2_000;
const STANDBY_MS = 5 * 60_000;

/** The camera journal is tailed by a child of this server. A crash there cannot take T3 down. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const executable = yield* HostProcess.ExecutablePath;
    const isExecutable = yield* HostProcess.IsExecutable;
    const environment = yield* HostProcess.Environment;
    const { devUrl } = yield* ServerConfig.ServerConfig;
    // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
    const entry = NodeURL.fileURLToPath(
      new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
    );
    const args = [...(isExecutable ? [] : [entry]), "__camera-edit"];
    let stopping = false;
    let child: NodeChildProcess.ChildProcess | undefined;

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopping = true;
        child?.kill();
      }),
    );

    const spawnWorker = () => {
      let started: NodeChildProcess.ChildProcess;
      try {
        started = NodeChildProcess.spawn(executable, args, {
          stdio: ["ignore", "inherit", "inherit"],
          windowsHide: true,
          env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "camera edit worker did not start";
        console.error(`[camera-edit] ${message}`);
        if (!stopping) setTimeout(spawnWorker, RESTART_MS);
        return;
      }
      child = started;
      started.once("error", (error) => {
        console.error(`[camera-edit] ${error.message}`);
      });
      started.once("exit", (code, signal) => {
        if (child === started) child = undefined;
        if (stopping) return;
        // Exit 0 means the editor of another server on this computer holds the lock. It may stop one
        // day, so ask again. A dev server never waits to take the videos over.
        const standby = code === 0 && signal === null;
        if (standby && devUrl) return;
        if (!standby)
          console.error(
            `[camera-edit] worker stopped (${signal ?? code ?? "unknown"}); restarting`,
          );
        setTimeout(
          () => {
            if (!stopping) spawnWorker();
          },
          standby ? STANDBY_MS : RESTART_MS,
        ).unref();
      });
    };

    spawnWorker();
  }),
);
