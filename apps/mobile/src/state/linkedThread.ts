import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  connectLinkedEnvironment,
  type LinkedThreadTarget,
} from "@t3tools/client-runtime/linked-thread";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { connectPairingUrl, reachesEnvironment } from "../connection/onboarding";
import { linkedEnvironmentPrefillAtom } from "../features/connection/linkedEnvironmentPrefill";
import { buildPairingUrl } from "../features/connection/pairing";
import { isEmbeddedTailscaleAvailable } from "../lib/native/tailnet";
import { environmentPresentations } from "./presentation";
import { peerLinkEnvironment, useLinkedEnvironments } from "./peerLinks";
import { useEnvironmentQuery } from "./query";
import { useAtomCommand } from "./use-atom-command";

const NO_PRESENTATIONS_ATOM: typeof environmentPresentations.presentationsAtom = Atom.make(
  new Map(),
).pipe(Atom.withLabel("mobile-linked-thread-reach:empty-presentations"));

/**
 * What places a delegated task's thread: this app's own connections, and the links `environmentId`
 * holds. Links are listed only while a task runs somewhere this app is not connected to.
 */
export function useLinkedThreadReach(
  environmentId: EnvironmentId,
  subagents: ReadonlyArray<Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">>,
) {
  // Only subscribe to environment presentations when a remote child exists so host churn elsewhere
  // does not re-render local subagent rows or sheets.
  const hasRemote = subagents.some(
    (subagent) => subagent.childThreadId === null && subagent.remoteChild !== undefined,
  );
  const presentationById = useAtomValue(
    hasRemote ? environmentPresentations.presentationsAtom : NO_PRESENTATIONS_ATOM,
  );
  const ownConnection = (id: EnvironmentId) => {
    const own = presentationById.get(id);
    return own && { connected: own.connection.phase === "connected" };
  };
  const remote = hasRemote
    ? subagents.flatMap((subagent) =>
        subagent.childThreadId === null &&
        subagent.remoteChild !== undefined &&
        ownConnection(subagent.remoteChild.environmentId)?.connected !== true
          ? [subagent.remoteChild.environmentId]
          : [],
      )
    : [];
  const links = useLinkedEnvironments(remote.length > 0 ? environmentId : null, remote);
  return { ownConnection, isLinked: (id: EnvironmentId) => links.has(id) };
}

export type LinkedEnvironmentConnectState =
  | { readonly phase: "idle" | "connecting" }
  | { readonly phase: "unreachable"; readonly label: string; readonly tailnet: boolean };

export function isTailscaleHostUrl(url: string) {
  return /^https:\/\/t3host-[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net(?::443)?\/?$/i.test(url);
}

function otherHostRoute(url: string) {
  try {
    return !isTailscaleHostUrl(url) && !isLocalLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Connects this app to the environment `target` lives in. One step when the linking environment
 * can get a pairing for this app; otherwise the caller opens the add-environment screen, which
 * reads what was learned about the machine.
 */
export function useConnectLinkedEnvironment(
  target: Pick<LinkedThreadTarget, "viaEnvironmentId" | "environmentId" | "label">,
) {
  const setPrefill = useAtomSet(linkedEnvironmentPrefillAtom);
  const mayPair = useAtomValue(
    peerLinkEnvironment.pairClient.permissionAtom(target.viaEnvironmentId),
  );
  const quiet = { reportFailure: false, reportDefect: false } as const;
  const requestPairing = useAtomCommand(peerLinkEnvironment.pairClient, quiet);
  const reaches = useAtomCommand(reachesEnvironment, quiet);
  const pair = useAtomCommand(connectPairingUrl, quiet);
  const [state, setState] = useState<LinkedEnvironmentConnectState>({ phase: "idle" });
  const connect = async () => {
    setState({ phase: "connecting" });
    let tailnet = false;
    const outcome = await connectLinkedEnvironment({
      label: target.label,
      requestPairing: async () => {
        // Without it the linking environment refuses; the user can still pair by hand.
        if (!mayPair) return null;
        const result = await requestPairing({
          environmentId: target.viaEnvironmentId,
          input: { environmentId: target.environmentId },
        });
        if (result._tag !== "Success") return null;
        const pairing = result.value;
        if (!isEmbeddedTailscaleAvailable()) return pairing;
        // A host's USB forward belongs to the linking machine. Never redeem its code on this phone's loopback.
        const direct = pairing.urls.filter(isTailscaleHostUrl);
        tailnet = direct.length > 0;
        return !tailnet
          ? pairing
          : { ...pairing, urls: [...direct, ...pairing.urls.filter(otherHostRoute)] };
      },
      reaches: async (host) => {
        const result = await reaches({ host, environmentId: target.environmentId });
        return result._tag === "Success" && result.value;
      },
      pair: async ({ host, pairingCode }) => {
        const result = await pair({
          pairingUrl: buildPairingUrl(host, pairingCode),
          expectedEnvironmentId: target.environmentId,
        });
        return result._tag === "Success";
      },
    });
    setState(
      outcome.type === "unreachable"
        ? { phase: "unreachable", label: outcome.label, tailnet }
        : { phase: "idle" },
    );
    if (outcome.type === "manual") {
      setPrefill({ environmentId: target.environmentId, label: outcome.label, host: outcome.host });
    }
    return outcome;
  };
  return { state, connect };
}

/**
 * The thread of `target`, streamed through the environment that links to it. The stream runs only
 * while `active`; what it last showed stays, so coming back to the screen shows it at once.
 */
export function useLinkedThreadView(target: LinkedThreadTarget, active: boolean) {
  const viewTarget = {
    environmentId: target.viaEnvironmentId,
    input: { environmentId: target.environmentId, threadId: target.threadId },
  };
  const live = useEnvironmentQuery(active ? peerLinkEnvironment.threadView(viewTarget) : null);
  const view = useAtomValue(peerLinkEnvironment.lastThreadView(viewTarget));
  return {
    view,
    /** Why the stream is not running: it ended, or it waits to ask again. */
    error: live.failure ?? view?.error ?? null,
    /** Asks again now. */
    retry: live.refresh,
  };
}
