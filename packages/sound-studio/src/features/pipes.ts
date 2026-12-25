import type { Pipe } from "../pipe.ts";
import { actions } from "./actions.ts";
import { aloud } from "./aloud.ts";
import { beads } from "./beads.ts";
import { camera } from "./camera.ts";
import { context } from "./context.ts";
import { development } from "./development.ts";
import { dictation } from "./dictation.ts";
import { magic } from "./magic.ts";
import { memory } from "./memory.ts";
import { tasks } from "./tasks.ts";
import { threads } from "./threads.ts";

/** Every pipeline of the system that opens on the canvas, in the order of the list. */
export const PIPES: readonly Pipe[] = [
  camera,
  magic,
  threads,
  development,
  tasks,
  memory,
  actions,
  beads,
  dictation,
  context,
];
/** The ones about the device in hand, for an app that has them. An agent has no such device. */
export const OF_DEVICE: readonly Pipe[] = [aloud];
