/**
 * Makes the copies of the studio's canvases equal, on this device and on every connected computer.
 * The computers need not know each other, so each app carries over what one of them lacks.
 */
import { ADAPTIVE_DEVELOPMENT_PUBLICATIONS } from "@t3tools/contracts/adaptiveDevelopment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { STUDIO_CANVAS_MAX_LENGTH, type StudioCanvas } from "@t3tools/contracts/studioCanvases";
import { canvasesBeyond, joinCanvases, type Canvases } from "@t3tools/shared/studioCanvases";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { runAtomCommand } from "../state/runtime.ts";
import type { DeviceCanvases } from "./cameraCanvases.ts";
import type { StudioHost } from "./host.ts";

// Publishing on one server must not change another server's workflow catalog.
const portable = (canvas: StudioCanvas) =>
  canvas.kind !== `named/${ADAPTIVE_DEVELOPMENT_PUBLICATIONS}`;

export function syncCanvases(
  host: Pick<StudioHost, "registry" | "presentations"> & {
    readonly canvases: NonNullable<StudioHost["canvases"]> & {
      readonly put: {
        readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
      };
    };
  },
  /** The copy of this device, where it has one of its own. */
  mine?: DeviceCanvases,
): () => void {
  const { registry, presentations, canvases } = host;
  /** A computer that this app may only read belongs to somebody else. */
  const connectedAtom = Atom.make((get) =>
    [...get(presentations.presentationsAtom)].flatMap(([id, { connection, serverConfig }]) =>
      connection.phase === "connected" &&
      serverConfig?.environment.capabilities.studioCanvases &&
      get(canvases.put.permissionAtom(id))
        ? [id]
        : [],
    ),
  ).pipe(Atom.withEquality(Equal.equals));
  const computersAtom = Atom.make((get) => {
    const ids = get(connectedAtom);
    // One computer alone has nobody to share with, so nothing is read from it.
    if (ids.length + (mine ? 1 : 0) < 2) return [];
    return ids.flatMap((id) => {
      const result = get(canvases.canvases({ environmentId: id, input: {} })),
        theirs = AsyncResult.getOrElse(result, () => null);
      return theirs ? [{ id, theirs }] : [];
    });
  });

  /** One try for each connection: a computer that refuses is not asked again in a loop. */
  const tried = new Map<EnvironmentId, readonly StudioCanvas[]>();
  const together = () =>
    registry
      .get(computersAtom)
      .reduce<Canvases>(
        (all, { theirs }) => joinCanvases(all, [...theirs.values()].filter(portable)),
        mine ? new Map([...mine.snapshot()].filter(([, canvas]) => portable(canvas))) : new Map(),
      );
  function send() {
    const computers = registry.get(computersAtom),
      all = together();
    for (const id of tried.keys())
      if (!computers.some((computer) => computer.id === id)) tried.delete(id);
    for (const { id, theirs } of computers) {
      const missing = canvasesBeyond(all, theirs).filter(
        // The computer would refuse all of them for one that is too large.
        ({ value }) => JSON.stringify(value).length <= STUDIO_CANVAS_MAX_LENGTH,
      );
      if (missing.length === 0 || Equal.equals(tried.get(id), missing)) continue;
      tried.set(id, missing);
      void runAtomCommand(
        registry,
        canvases.put,
        { environmentId: id, input: { canvases: missing } },
        { reportFailure: false, reportDefect: false },
      );
    }
  }
  const stops = [
    // Only sends: what the phone could not store would otherwise come back to it without end.
    mine?.subscribe(send),
    registry.subscribe(
      computersAtom,
      () => {
        mine?.take(together().values());
        send();
      },
      { immediate: true },
    ),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}
