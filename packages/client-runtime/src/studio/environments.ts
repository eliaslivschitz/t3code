// oxlint-disable effecttsgo/global-timers -- A message handler waits here in a promise, outside any Effect fiber.
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  sessionGrantsScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentDisplayLabel } from "../connection/routes.ts";
import { runAtomCommand } from "../state/runtime.ts";
import type { StudioEnvironment } from "./coreProtocol.ts";
import { StudioError, type StudioCall, type StudioHost } from "./host.ts";

/** How long a request waits for a computer that is on its way back. */
const RECONNECT_MS = 12_000;

const phaseOf = (host: StudioHost, environmentId: EnvironmentId) =>
  host.registry.get(host.presentations.presentationsAtom).get(environmentId)?.connection.phase;

/**
 * A request does not wake a connection by itself, and a phone that was asleep may have lost it.
 * So this asks for a new attempt and waits for it, before anything is sent.
 */
export async function ensureConnected(
  host: StudioHost,
  environmentId: EnvironmentId,
  signal: AbortSignal,
): Promise<void> {
  const { registry, presentations, catalog } = host;
  const release = registry.mount(presentations.presentationsAtom);
  try {
    if (phaseOf(host, environmentId) === "connected") return;
    void runAtomCommand(registry, catalog.retryNow, environmentId, {
      reportFailure: false,
      reportDefect: false,
    });
    await new Promise<void>((resolve, reject) => {
      const end = (finish: () => void) => {
        clearTimeout(timer);
        stop();
        signal.removeEventListener("abort", give);
        finish();
      };
      const give = () =>
        end(() => reject(new StudioError("not_connected", "That computer is not connected")));
      const timer = setTimeout(give, RECONNECT_MS);
      const stop = registry.subscribe(presentations.presentationsAtom, () => {
        if (phaseOf(host, environmentId) === "connected") end(resolve);
      });
      signal.addEventListener("abort", give);
      if (phaseOf(host, environmentId) === "connected") end(resolve);
    });
  } finally {
    release();
  }
}

/** The person's other computers that are there. One that may only be read is somebody else's. */
export const othersAtom = ({
  host: { presentations, session },
  environmentId,
}: Pick<StudioCall, "host" | "environmentId">) =>
  Atom.make((get): readonly EnvironmentId[] =>
    [...get(presentations.presentationsAtom)].flatMap(([id, { connection }]) => {
      const state = AsyncResult.getOrElse(get(session.sessionStateAtom(id)), () => null);
      return id !== environmentId &&
        connection.phase === "connected" &&
        state !== null &&
        sessionGrantsScope(state, AuthSettingsWriteScope)
        ? [id]
        : [];
    }),
  );

/** Every computer this app knows, with what this device may do there. */
export const environmentsAtom = ({ presentations, session }: StudioHost) =>
  Atom.make((get): readonly StudioEnvironment[] =>
    [...get(presentations.presentationsAtom)].map(([id, { entry, connection, serverConfig }]) => {
      const state = AsyncResult.getOrElse(get(session.sessionStateAtom(id)), () => null);
      const may = (scope: AuthEnvironmentScope) =>
        state !== null && sessionGrantsScope(state, scope);
      return {
        id,
        label: environmentDisplayLabel(entry.target.label, serverConfig?.environment.label),
        state:
          connection.phase === "connected"
            ? "on"
            : connection.phase === "connecting" || connection.phase === "reconnecting"
              ? "connecting"
              : "off",
        shares: serverConfig?.environment.capabilities.userSettingsSync === true,
        can: {
          settings: may(AuthSettingsWriteScope),
          operate: may(AuthOrchestrationOperateScope),
          providers: may(AuthProvidersManageScope),
        },
      };
    }),
  );
