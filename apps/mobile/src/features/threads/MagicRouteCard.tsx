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
import { part, plural, useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { useProjects } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export interface MagicDraftRoute {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
}

export interface MagicRouteProposal<F> {
  /** The thread and prompt the plan was made for; a switch or an edit since then drops it. */
  readonly threadId: ThreadId;
  readonly text: string;
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
  readonly followUp: F;
}

/** Holds a routing plan and runs it on Route or after the undo window. */
export function useMagicRoute<F>(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly readText: () => string;
  /** Gets the text left in the current thread; sends it when the whole plan went through. */
  readonly onDone: (
    unsentText: string,
    sendHere: boolean,
    followUp: F,
    soleDestinationThreadId: ThreadId | null,
  ) => void;
}) {
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: true });
  const forkThread = useAtomCommand(threadEnvironment.forkThreadAtLatest, { reportFailure: true });
  const [proposal, setProposal] = useState<MagicRouteProposal<F> | null>(null);
  const [routing, setRouting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownThreadRef = useRef<ThreadId | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a pending plan and its auto-route timer when the composer switches threads or unmounts
  useEffect(() => {
    shownThreadRef.current = input.threadId;
    return () => {
      shownThreadRef.current = null;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      setProposal(null);
    };
  }, [input.threadId]);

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
    });

  const apply = (current: MagicRouteProposal<F>) => {
    clearTimer();
    if (routing) return;
    if (shownThreadRef.current !== current.threadId || input.readText() !== current.text) {
      setProposal(null);
      return;
    }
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
          result.soleDestinationThreadId,
        );
      })
      .finally(() => setRouting(false));
  };

  return {
    proposal,
    routing,
    propose: (next: MagicRouteProposal<F>) => {
      // An assessment that finished after the composer moved on is stale.
      if (shownThreadRef.current !== next.threadId) return;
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
        return gt`Stays here`;
      case "thread":
        return gt`To "${{ title: destination.title }}"`;
      case "fork":
        return gt`Fork of this thread`;
      case "new": {
        const project =
          projects.find((candidate) => candidate.id === destination.projectId)?.title ??
          destination.projectId;
        return gt`New thread in ${{ project }}`;
      }
    }
  };
  return (
    <View className="mb-1.5 gap-1.5 rounded-xl border border-border bg-subtle px-3 py-2">
      <Text className="text-xs font-t3-medium text-foreground">
        {props.auto
          ? gt`Routing now. Undo to keep it all here.`
          : gt`${plural(
              { count: props.tasks.length },
              {
                one: "Send this somewhere else?",
                other: part`Split into ${{ count: props.tasks.length }} tasks?`,
              },
            )}`}
      </Text>
      {props.tasks.map((task) => (
        <Text key={task.id} numberOfLines={1} className="text-2xs text-foreground-muted">
          <Text className="font-t3-medium text-foreground">{where(task)}</Text>
          {` · ${task.title}`}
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
