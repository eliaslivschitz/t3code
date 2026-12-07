import { WS_METHODS, type TopGitIntakePreviewEvent } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export type TopGitTitleMode = "original" | "concise";

export function resolveTopGitTitle(
  item: { readonly title: string; readonly conciseTitle?: string | undefined },
  mode: TopGitTitleMode,
): string {
  if (mode === "concise" && item.conciseTitle && item.conciseTitle.trim().length > 0) {
    return item.conciseTitle;
  }
  return item.title;
}

export function isActiveTopGitIntakePreview(
  event: TopGitIntakePreviewEvent | null | undefined,
): event is TopGitIntakePreviewEvent {
  return (
    event !== null && event !== undefined && event.phase !== "done" && event.phase !== "dismissed"
  );
}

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
    confirmSplit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:top-git:confirm-split",
      tag: WS_METHODS.topGitConfirmSplit,
    }),
    intakePreview: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:top-git:intake-preview",
      tag: WS_METHODS.topGitSubscribeIntakePreview,
    }),
  };
}
