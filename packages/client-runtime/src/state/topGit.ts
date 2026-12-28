import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export type TopGitTitleMode = "original" | "concise";

export function createTopGitEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    graph: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:top-git:graph",
      tag: WS_METHODS.topGitGraph,
    }),
    linkThreads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:top-git:link-threads",
      tag: WS_METHODS.topGitLinkThreads,
    }),
    unlinkThreads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:top-git:unlink-threads",
      tag: WS_METHODS.topGitUnlinkThreads,
    }),
  };
}
