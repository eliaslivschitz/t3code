import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  hasNavigableTopGitPreviewTarget,
  resolveTopGitTitle,
} from "@t3tools/client-runtime/state/top-git";
import {
  type EnvironmentId,
  type ThreadId,
  type TopGitConfirmSplitAction,
  type TopGitIntakePreviewEvent,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { topGitEnvironment, useTopGitTitleMode } from "../../state/topGit";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

function SingleMobileTopGitIntakePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly event: TopGitIntakePreviewEvent;
}) {
  const { event } = props;
  const gt = useGT();
  const registry = use(RegistryContext);
  const openLinkedThread = useOpenLinkedThread();
  const { mode: titleMode } = useTopGitTitleMode();
  const [busy, setBusy] = useState(false);
  const [deselected, setDeselected] = useState<ReadonlySet<string>>(() => new Set());
  const isDone = event.phase === "done";
  const hasNavigableTarget = hasNavigableTopGitPreviewTarget(event);
  const navigableTopics = event.topics.filter(
    (topic) => topic.targetThreadId !== undefined && topic.targetThreadId !== props.threadId,
  );
  const openTargetThread = (targetThreadId: ThreadId) => {
    openLinkedThread?.({
      environmentId: String(props.environmentId),
      threadId: String(targetThreadId),
    });
  };

  const selectedTopicIds = event.topics
    .filter((topic) => !deselected.has(topic.id))
    .map((topic) => topic.id);

  const toggleTopic = (topicId: string) => {
    const next = new Set(deselected);
    if (next.has(topicId)) {
      next.delete(topicId);
    } else {
      next.add(topicId);
    }
    setDeselected(next);
  };

  const runAction = async (action: TopGitConfirmSplitAction) => {
    if (busy) return;
    if (action === "confirm" && selectedTopicIds.length === 0) return;
    setBusy(true);
    const input =
      action === "confirm"
        ? {
            previewId: event.previewId,
            threadId: props.threadId,
            action,
            selectedTopicIds,
          }
        : {
            previewId: event.previewId,
            threadId: props.threadId,
            action,
          };
    try {
      await runAtomCommand(registry, topGitEnvironment.confirmSplit, {
        environmentId: props.environmentId,
        input,
      });
    } catch {
      // Command errors are surfaced by the client runtime.
    }
    setBusy(false);
  };

  const phaseLabel =
    event.phase === "triaging"
      ? gt`Analyzing`
      : event.phase === "awaiting-confirm"
        ? gt`Quick confirm`
        : event.phase === "done"
          ? gt`Routed`
          : gt`Routing`;

  const localizedSummary =
    event.phase === "triaging"
      ? gt`Evaluating routing and split plan...`
      : event.phase === "awaiting-confirm"
        ? gt`Multiple independent topics detected. Confirm split or keep together?`
        : event.phase === "routing"
          ? gt`Routing topics into dedicated threads...`
          : event.phase === "done"
            ? navigableTopics.length === 1 && navigableTopics[0]?.targetAction === "attach-task"
              ? gt`Attached to an existing task in another thread.`
              : navigableTopics.length === 1
                ? gt`Routed to a dedicated thread.`
                : gt`Topics routed into dedicated threads.`
            : event.summary;

  const localizeQuestion = (id: string, fallback: string) => {
    if (id === "routing") return gt`Route to new task, existing task, or chat only?`;
    if (id === "kind") return gt`Technical auto-verify or owner decision?`;
    if (id === "split") return gt`Split into independent threads and tasks?`;
    return fallback;
  };

  const localizeAnswer = (answer: string | null) => {
    if (answer === null) return "...";
    if (answer === "new_task") return gt`New task`;
    if (answer === "chat_only") return gt`Chat only`;
    if (answer === "technical") return gt`Technical`;
    if (answer === "product-decision") return gt`Owner decision`;
    if (answer === "multi_topic_split") return gt`Split topics`;
    if (answer === "single_topic") return gt`Single topic`;
    if (answer.startsWith("attach:")) {
      return `${gt`Attach task`} ${answer.slice("attach:".length)}`;
    }
    return answer;
  };

  return (
    <View className="mx-3 mb-2 gap-2 rounded-2xl border border-border-subtle bg-surface px-3.5 py-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="min-w-0 flex-1 text-xs font-t3-semibold text-foreground" numberOfLines={1}>
          {isDone
            ? gt`Routed`
            : `${gt`Temporary routing preview`} · ${phaseLabel}${
                event.confidence !== undefined ? ` (${Math.round(event.confidence * 100)}%)` : ""
              }`}
        </Text>
        <Chip
          size="small"
          label={
            isDone ? gt`Dismiss` : event.requiresConfirm ? gt`Skip tracking` : gt`Cancel routing`
          }
          disabled={busy}
          onPress={() => void runAction("dismiss")}
        />
      </View>

      {localizedSummary ? (
        <Text className="text-xs text-foreground-muted">{localizedSummary}</Text>
      ) : null}

      {!isDone && event.questions.length > 0 ? (
        <View className="gap-1 border-t border-border-subtle pt-1.5">
          {event.questions.map((item) => (
            <View key={item.id} className="flex-row items-center justify-between gap-2">
              <Text className="min-w-0 flex-1 text-2xs text-foreground-muted" numberOfLines={1}>
                {localizeQuestion(item.id, item.question)}
              </Text>
              <Text className="text-2xs font-t3-medium text-foreground">
                {localizeAnswer(item.answer)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {event.topics.length >= 2 || hasNavigableTarget ? (
        <View className="gap-1.5 border-t border-border-subtle pt-1.5">
          {event.topics.map((topic) => {
            const selected = !deselected.has(topic.id);
            const title = resolveTopGitTitle(topic, titleMode);
            const targetThreadId =
              topic.targetThreadId !== undefined && topic.targetThreadId !== props.threadId
                ? topic.targetThreadId
                : null;
            const targetLabel =
              topic.targetAction === "new-thread"
                ? gt`New thread`
                : topic.targetAction === "attach-task"
                  ? gt`Attach task`
                  : gt`This thread`;
            if (!event.requiresConfirm) {
              return (
                <View key={topic.id} className="flex-row items-center justify-between gap-2">
                  <Text
                    className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {title}
                  </Text>
                  {targetThreadId !== null ? (
                    <Chip
                      size="small"
                      selected={isDone}
                      label={gt`Take me to thread`}
                      onPress={() => openTargetThread(targetThreadId)}
                    />
                  ) : (
                    <Text className="text-2xs text-foreground-muted">{targetLabel}</Text>
                  )}
                </View>
              );
            }
            return (
              <View key={topic.id} className="flex-row items-center justify-between gap-2 py-1">
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected, disabled: busy }}
                  disabled={busy}
                  onPress={() => toggleTopic(topic.id)}
                  className="min-w-0 flex-1 flex-row items-center gap-2"
                >
                  <View
                    className={
                      selected
                        ? "h-4 w-4 items-center justify-center rounded border border-primary bg-primary"
                        : "h-4 w-4 items-center justify-center rounded border border-border-subtle"
                    }
                  >
                    {selected ? (
                      <Text className="text-2xs font-t3-bold text-primary-foreground">✓</Text>
                    ) : null}
                  </View>
                  <Text
                    className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {title}
                  </Text>
                </Pressable>
                {targetThreadId !== null ? (
                  <Chip
                    size="small"
                    label={gt`Take me to thread`}
                    onPress={() => openTargetThread(targetThreadId)}
                  />
                ) : (
                  <Text className="text-2xs text-foreground-muted">{targetLabel}</Text>
                )}
              </View>
            );
          })}
        </View>
      ) : null}

      {event.requiresConfirm ? (
        <View className="flex-row flex-wrap items-center gap-2 border-t border-border-subtle pt-2">
          <Chip
            size="small"
            selected
            label={gt`Split topics`}
            disabled={busy || selectedTopicIds.length === 0}
            onPress={() => void runAction("confirm")}
          />
          <Chip
            size="small"
            label={gt`Keep in thread`}
            disabled={busy}
            onPress={() => void runAction("keep-in-thread")}
          />
        </View>
      ) : null}
    </View>
  );
}

export function TopGitIntakePreviewCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const subscription = useAtomValue(
    topGitEnvironment.intakePreview({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const previews = AsyncResult.getOrElse(
    subscription,
    () => [] as readonly TopGitIntakePreviewEvent[],
  );
  if (previews.length === 0) {
    return null;
  }

  return (
    <>
      {previews.map((event) => (
        <SingleMobileTopGitIntakePreview
          key={event.previewId}
          environmentId={props.environmentId}
          threadId={props.threadId}
          event={event}
        />
      ))}
    </>
  );
}
