import { WS_METHODS, type TopGitIntakePreviewEvent } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";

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

/** Tracks active routing previews per `previewId` so one message's `done` never hides another's confirmation. */
export function reduceTopGitIntakePreviews(
  current: readonly TopGitIntakePreviewEvent[],
  event: TopGitIntakePreviewEvent,
): readonly TopGitIntakePreviewEvent[] {
  if (event.phase === "done" || event.phase === "dismissed") {
    return current.filter((item) => item.previewId !== event.previewId);
  }
  const index = current.findIndex((item) => item.previewId === event.previewId);
  if (index === -1) {
    return [...current, event];
  }
  const next = [...current];
  next[index] = event;
  return next;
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
    intakeHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:top-git:intake-history",
      tag: WS_METHODS.topGitIntakeHistory,
    }),
    dryRunIntake: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:top-git:dry-run-intake",
      tag: WS_METHODS.topGitDryRunIntake,
    }),
    clearIntakeHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:top-git:clear-intake-history",
      tag: WS_METHODS.topGitClearIntakeHistory,
    }),
    intakePreview: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:top-git:intake-preview",
      tag: WS_METHODS.topGitSubscribeIntakePreview,
      transform: (stream) =>
        Stream.scan(
          stream,
          () => [] as readonly TopGitIntakePreviewEvent[],
          reduceTopGitIntakePreviews,
        ),
    }),
  };
}
