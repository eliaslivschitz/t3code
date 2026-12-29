import { WS_METHODS } from "@t3tools/contracts/rpc";
import { canvasKey, type Canvases } from "@t3tools/shared/studioCanvases";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createStudioCanvasEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** All canvases of one computer as they are now, the deleted ones too. */
    canvases: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:studio-canvases",
      tag: WS_METHODS.studioCanvasesSubscribe,
      transform: (events) =>
        events.pipe(
          Stream.scan(
            (): Canvases => new Map(),
            (all, { type, canvases }): Canvases =>
              new Map([
                ...(type === "snapshot" ? [] : all),
                ...canvases.map((canvas) => [canvasKey(canvas), canvas] as const),
              ]),
          ),
          // The empty start is not an answer of the computer.
          Stream.drop(1),
        ),
    }),
    put: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:studio-canvases:put",
      tag: WS_METHODS.studioCanvasesPut,
    }),
  };
}
