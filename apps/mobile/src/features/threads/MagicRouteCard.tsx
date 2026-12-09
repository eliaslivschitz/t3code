import {
  applyMagicRoutePlan,
  MAGIC_ROUTE_UNDO_MS,
} from "@t3tools/client-runtime/state/magic-composer";
import type {
  EnvironmentId,
  MagicComposerRouteTask,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { useProjects } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { workItemEnvironment } from "../../state/workItems";

export interface MagicDraftRoute {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
}

export interface MagicRouteProposal<F> {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
  readonly followUp: F;
}

/** Holds a routing plan, runs it on Route or after the undo window, and records work items. */
export function useMagicRoute<F>(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Gets the text left in the current thread; sends it when the whole plan went through. */
  readonly onDone: (unsentText: string, sendHere: boolean, followUp: F) => void;
}) {
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: true });
  const forkThread = useAtomCommand(threadEnvironment.forkThreadAtLatest, { reportFailure: true });
  const createWorkItem = useAtomCommand(workItemEnvironment.create, { reportFailure: false });
  const [proposal, setProposal] = useState<MagicRouteProposal<F> | null>(null);
  const [routing, setRouting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending auto-route timer on unmount
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const run = (tasks: ReadonlyArray<MagicComposerRouteTask>) =>
    applyMagicRoutePlan({
      environmentId: input.environmentId,
      creationSource: "mobile",
      source: {
        threadId: input.threadId,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      },
      tasks,
      startTurn,
      forkThread,
      createWorkItem,
    });

  const apply = (current: MagicRouteProposal<F>) => {
    clearTimer();
    setRouting(true);
    void run(current.tasks)
      .then((result) => {
        setProposal(null);
        const unsent = [result.hereText, ...result.failedTasks.map((task) => task.text)]
          .filter((text) => text.length > 0)
          .join("\n\n");
        input.onDone(
          unsent,
          result.failedTasks.length === 0 && result.hereText.length > 0,
          current.followUp,
        );
      })
      .finally(() => setRouting(false));
  };

  return {
    proposal,
    routing,
    propose: (next: MagicRouteProposal<F>) => {
      clearTimer();
      setProposal(next);
      if (next.auto) {
        timerRef.current = setTimeout(() => apply(next), MAGIC_ROUTE_UNDO_MS);
      }
    },
    route: () => {
      if (proposal) apply(proposal);
    },
    /** Undo or "Send here": drop the plan and return its follow-up for a normal send. */
    keepHere: () => {
      clearTimer();
      const current = proposal;
      setProposal(null);
      return current;
    },
    cancel: () => {
      clearTimer();
      setProposal(null);
    },
    recordStaying: (tasks: ReadonlyArray<MagicComposerRouteTask>) => void run(tasks),
  };
}

export function MagicRouteCard(props: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
  readonly busy: boolean;
  readonly onRoute: () => void;
  readonly onSendHere: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const projects = useProjects();
  const where = (task: MagicComposerRouteTask) => {
    const destination = task.destination;
    switch (destination._tag) {
      case "here":
        return gt`here`;
      case "thread":
        return gt`thread "${{ title: destination.title }}"`;
      case "fork":
        return gt`a fork of this thread`;
      case "new": {
        const project =
          projects.find((candidate) => candidate.id === destination.projectId)?.title ??
          destination.projectId;
        return gt`new thread in ${{ project }}`;
      }
    }
  };
  return (
    <View className="mb-1.5 gap-1.5 rounded-xl border border-border bg-subtle px-3 py-2">
      <Text className="text-xs font-t3-medium text-foreground">
        {props.auto
          ? gt`Routing now. Undo to keep it all here.`
          : gt`Split into ${{ count: props.tasks.length }} tasks?`}
      </Text>
      {props.tasks.map((task) => (
        <Text key={task.id} numberOfLines={1} className="text-2xs text-foreground-muted">
          {task.title} → {where(task)}
        </Text>
      ))}
      <View className="flex-row items-center gap-1.5">
        {props.auto ? null : (
          <Button
            size="compact"
            tone="primary"
            label={gt`Route`}
            disabled={props.busy}
            onPress={props.onRoute}
          />
        )}
        <Button
          size="compact"
          tone={props.auto ? "primary" : "text"}
          label={props.auto ? gt`Undo` : gt`Send here`}
          disabled={props.busy}
          onPress={props.onSendHere}
        />
        {props.auto ? null : (
          <Button
            size="compact"
            tone="text"
            label={gt`Cancel`}
            disabled={props.busy}
            onPress={props.onCancel}
          />
        )}
      </View>
    </View>
  );
}
