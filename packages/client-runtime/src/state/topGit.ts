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

const MAX_RETAINED_DONE_PREVIEWS = 3;

export function hasNavigableTopGitPreviewTarget(event: TopGitIntakePreviewEvent): boolean {
  return event.topics.some(
    (topic) => topic.targetThreadId !== undefined && topic.targetThreadId !== event.threadId,
  );
}

/**
 * Tracks active routing previews per `previewId` so one message's `done` never hides another's
 * confirmation, while keeping completed previews that have a navigable target thread visible until dismissed.
 */
export function reduceTopGitIntakePreviews(
  current: readonly TopGitIntakePreviewEvent[],
  event: TopGitIntakePreviewEvent,
): readonly TopGitIntakePreviewEvent[] {
  if (
    event.phase === "dismissed" ||
    (event.phase === "done" && !hasNavigableTopGitPreviewTarget(event))
  ) {
    return current.filter((item) => item.previewId !== event.previewId);
  }
  const index = current.findIndex((item) => item.previewId === event.previewId);
  let next: TopGitIntakePreviewEvent[];
  if (index === -1) {
    next = [...current, event];
  } else {
    next = [...current];
    next[index] = event;
  }
  if (event.phase === "done") {
    let doneCount = 0;
    for (const item of next) {
      if (item.phase === "done") doneCount += 1;
    }
    if (doneCount > MAX_RETAINED_DONE_PREVIEWS) {
      let toDrop = doneCount - MAX_RETAINED_DONE_PREVIEWS;
      next = next.filter((item) => {
        if (item.phase === "done" && toDrop > 0) {
          toDrop -= 1;
          return false;
        }
        return true;
      });
    }
  }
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
