import {
  magicComposerReason,
  magicRewriteNote,
} from "@t3tools/client-runtime/state/magic-composer";
import type { MagicComposerRouteTask } from "@t3tools/contracts/magicComposer";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { useProjects } from "../../state/entities";

/** The reviewed plan is owned by the shared client-runtime session. */
export function MagicRouteCard(props: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
  readonly status: string;
  readonly busy: boolean;
  readonly needsConfirmation: boolean;
  readonly canRoute: boolean;
  readonly hasRemainder: boolean;
  readonly rewrite?: ReturnType<typeof magicRewriteNote>;
  readonly onRoute: () => void;
  readonly onIndependent?: (() => void) | undefined;
  readonly reason?: string | undefined;
  readonly onSendHere?: (() => void) | undefined;
  readonly onUndo?: (() => void) | undefined;
  readonly undoAction?: "keepDraft" | "sendHere" | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly onRetryAssessment?: (() => void) | undefined;
  readonly onRetrySendHere?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly details?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const where = (task: MagicComposerRouteTask) => {
    const destination = task.destination;
    switch (destination._tag) {
      case "here":
        return gt`Stays here`;
      case "thread":
        return destination.title
          ? gt`To "${{ title: destination.title }}"`
          : gt`To existing thread`;
      case "fork":
        return gt`Fork of this thread`;
      case "sideChat":
        return gt`Side chat of this thread`;
      case "new": {
        const project =
          projects.find((candidate) => candidate.id === destination.projectId)?.title ??
          destination.projectId;
        return gt`New thread in ${{ project }}`;
      }
    }
  };
  const canChoose = !props.busy && ["review", "holding"].includes(props.status);
  const staysHere =
    props.tasks.length === 0 || props.tasks.every((task) => task.destination._tag === "here");
  const undoPress = props.onUndo ?? props.onSendHere;
  return (
    <View className="mb-1.5 gap-1.5 rounded-xl border border-border bg-subtle px-3 py-2">
      <Text className="text-xs font-t3-medium text-foreground">
        {props.auto && !props.needsConfirmation
          ? props.undoAction === "keepDraft"
            ? gt`Routing now. Undo to keep the draft.`
            : gt`Routing now. Undo to keep it here.`
          : staysHere
            ? gt`Keep this request here`
            : props.tasks.length === 1
              ? gt`Review this task`
              : gt`Review tasks`}
      </Text>
      {props.tasks.map((task) => (
        <View key={task.id} className="gap-0.5">
          <Text numberOfLines={1} className="text-2xs text-foreground-muted">
            <Text className="font-t3-medium text-foreground">{where(task)}</Text>
            {` · ${task.title}`}
            {task.modelSelection
              ? ` · ${task.modelSelection.model}${effort(task.modelSelection.options)}`
              : ""}
          </Text>
          {task.workspaceStrategy !== undefined ||
          (task.dependsOn !== undefined && task.dependsOn.length > 0) ? (
            <Text className="text-2xs text-foreground-muted">
              {task.workspaceStrategy !== undefined ? task.workspaceStrategy.type : ""}
              {task.workspaceStrategy !== undefined &&
              task.dependsOn !== undefined &&
              task.dependsOn.length > 0
                ? " · "
                : ""}
              {task.dependsOn !== undefined && task.dependsOn.length > 0
                ? gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`
                : ""}
            </Text>
          ) : null}
        </View>
      ))}
      {props.rewrite ? (
        <Text className="text-2xs text-foreground-muted">{props.rewrite.label}</Text>
      ) : null}
      {props.rewrite?.text ? (
        <ScrollView className="max-h-32" nestedScrollEnabled>
          <Text className="text-xs text-foreground">{props.rewrite.text}</Text>
        </ScrollView>
      ) : null}
      <Text accessibilityLiveRegion="polite" className="text-2xs text-foreground-muted">
        {props.status}
        {props.hasRemainder ? ` · ${gt`Some text remains in the draft`}` : ""}
      </Text>
      {props.reason ? (
        <Text className="text-2xs text-foreground-muted">
          {magicComposerReason(props.reason, m)}
        </Text>
      ) : null}
      {props.details}
      <View className="flex-row flex-wrap items-center gap-1.5">
        {canChoose && props.onIndependent ? (
          <Button
            size="compact"
            tone="primary"
            label={gt`Send independent tasks`}
            disabled={!canChoose}
            onPress={props.onIndependent}
          />
        ) : null}
        {canChoose && props.canRoute && (!props.auto || props.needsConfirmation) ? (
          <Button
            size="compact"
            tone="primary"
            label={staysHere ? gt`Confirm send` : gt`Route`}
            disabled={!canChoose}
            onPress={props.onRoute}
          />
        ) : null}
        {props.auto && undoPress ? (
          <Button size="compact" tone="primary" label={gt`Undo`} onPress={undoPress} />
        ) : null}
        {!props.auto && props.onSendHere ? (
          <Button size="compact" tone="text" label={gt`Send here`} onPress={props.onSendHere} />
        ) : null}
        {props.onCancel ? (
          <Button size="compact" tone="text" label={gt`Cancel`} onPress={props.onCancel} />
        ) : null}
        {props.onRetryAssessment ? (
          <Button
            size="compact"
            tone="text"
            label={gt`Retry assessment`}
            onPress={props.onRetryAssessment}
          />
        ) : null}
        {props.onRetrySendHere ? (
          <Button
            size="compact"
            tone="text"
            label={gt`Retry send here`}
            onPress={props.onRetrySendHere}
          />
        ) : null}
        {props.onRetry ? (
          <Button size="compact" tone="text" label={gt`Retry not sent`} onPress={props.onRetry} />
        ) : null}
        {props.onRefresh ? (
          <Button size="compact" tone="text" label={gt`Check status`} onPress={props.onRefresh} />
        ) : null}
      </View>
    </View>
  );
}

function effort(
  options: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined,
) {
  const choice = options?.find((option) =>
    ["effort", "reasoningEffort", "reasoning_effort"].includes(option.id),
  );
  if (!choice || typeof choice.value !== "string") return "";
  const value = choice.value.toLowerCase();
  return ` · ${["low", "medium", "high", "max", "xhigh"].includes(value) ? choice.value : "effort selected"}`;
}
