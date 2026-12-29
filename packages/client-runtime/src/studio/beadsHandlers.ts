import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import type { StudioBeadsOps, StudioBeadsTopics } from "./beadsProtocol.ts";
import { follow, valueOf } from "./coreHandlers.ts";
import type { OpHandlers, StudioCall, StudioHost, TopicHandlers } from "./host.ts";

type Where = Pick<StudioCall, "host" | "environmentId">;
const hasBeads = ({ server }: StudioHost) => server.beadsStatus !== undefined;

const statusOf = ({ host, environmentId }: Where) =>
  host.server.beadsStatus!({ environmentId, input: {} });
/** The numbers of the databases that run. Asking for the numbers of another one would start it. */
const runningOf = ({ host, environmentId }: Where, get: <A>(atom: Atom.Atom<A>) => A) =>
  new Map(
    (valueOf(get(statusOf({ host, environmentId })))?.projects ?? []).flatMap(
      ({ projectId, state }) =>
        state === "running" && host.server.beadsProjectStatus
          ? [
              [
                projectId,
                host.server.beadsProjectStatus({ environmentId, input: { projectId } }),
              ] as const,
            ]
          : [],
    ),
  );
function refresh(where: Where) {
  const { registry } = where.host;
  for (const numbers of runningOf(where, (atom) => registry.get(atom)).values())
    registry.refresh(numbers);
  registry.refresh(statusOf(where));
}

export const beadsOps: OpHandlers<StudioBeadsOps> = {
  "beads.refresh": {
    offered: hasBeads,
    input: Schema.Null,
    run: async (call) => {
      refresh(call);
      return null;
    },
  },
};

export const beadsTopics: TopicHandlers<StudioBeadsTopics> = {
  "beads.state": {
    offered: hasBeads,
    input: Schema.Null,
    watch: (call, _input, emit) => {
      const { host, environmentId } = call;
      let on: boolean | undefined;
      const stops = [
        follow(
          host,
          Atom.make((get) => {
            const status = valueOf(get(statusOf(call))),
              running = runningOf(call, get);
            return (
              status && {
                bd: status.binary.path !== null,
                dolt: status.binary.doltFound,
                projects: status.projects.map(({ projectId, name, state }) => {
                  const numbers = running.get(projectId);
                  return {
                    id: projectId,
                    name,
                    state,
                    counts: (numbers && valueOf(get(numbers))?.counts) ?? null,
                  };
                }),
              }
            );
          }),
          emit,
          (state) => state,
        ),
        // Turning it on or off changes every state there.
        host.registry.subscribe(
          host.server.settingsValueAtom(environmentId),
          (settings) => {
            const next = settings?.beads.enabled;
            if (on !== undefined && next !== undefined && next !== on) refresh(call);
            on = next ?? on;
          },
          { immediate: true },
        ),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  },
};
