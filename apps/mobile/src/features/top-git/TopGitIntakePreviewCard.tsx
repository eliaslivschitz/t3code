import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  isActiveTopGitIntakePreview,
  resolveTopGitTitle,
} from "@t3tools/client-runtime/state/top-git";
import {
  type EnvironmentId,
  type ThreadId,
  type TopGitConfirmSplitAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { topGitEnvironment, useTopGitTitleMode } from "../../state/topGit";

export function TopGitIntakePreviewCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const { mode: titleMode } = useTopGitTitleMode();
  const subscription = useAtomValue(
    topGitEnvironment.intakePreview({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const [busy, setBusy] = useState(false);
  const [deselectedByPreview, setDeselectedByPreview] = useState<{
    readonly previewId: string;
    readonly ids: ReadonlySet<string>;
  } | null>(null);

  const event = AsyncResult.getOrElse(subscription, () => null);
  if (!isActiveTopGitIntakePreview(event)) {
    return null;
  }

  const deselected =
    deselectedByPreview?.previewId === event.previewId
      ? deselectedByPreview.ids
      : new Set<string>();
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
    setDeselectedByPreview({ previewId: event.previewId, ids: next });
  };

  const runAction = async (action: TopGitConfirmSplitAction) => {
    if (busy) return;
    if (action === "confirm" && selectedTopicIds.length === 0) return;
    setBusy(true);
    try {
      await runAtomCommand(registry, topGitEnvironment.confirmSplit, {
        environmentId: props.environmentId,
        input: {
          previewId: event.previewId,
          threadId: props.threadId,
          action,
          ...(action === "confirm" ? { selectedTopicIds } : {}),
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const phaseLabel =
    event.phase === "triaging"
      ? gt`Analyzing`
      : event.phase === "awaiting-confirm"
        ? gt`Quick confirm`
        : gt`Routing`;

  return (
    <View className="mx-3 mb-2 gap-2 rounded-2xl border border-border-subtle bg-surface px-3.5 py-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="min-w-0 flex-1 text-xs font-t3-semibold text-foreground" numberOfLines={1}>
          {gt`Temporary routing preview`} · {phaseLabel}
          {event.confidence !== undefined ? ` (${Math.round(event.confidence * 100)}%)` : ""}
        </Text>
        <Chip
          size="small"
          label={gt`Dismiss`}
          disabled={busy}
          onPress={() => void runAction("dismiss")}
        />
      </View>

      {event.summary ? (
        <Text className="text-xs text-foreground-muted">{event.summary}</Text>
      ) : null}

      {event.questions.length > 0 ? (
        <View className="gap-1 border-t border-border-subtle pt-1.5">
          {event.questions.map((item) => (
            <View key={item.id} className="flex-row items-center justify-between gap-2">
              <Text className="min-w-0 flex-1 text-2xs text-foreground-muted" numberOfLines={1}>
                {item.question}
              </Text>
              <Text className="text-2xs font-t3-medium text-foreground">
                {item.answer ?? "..."}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {event.topics.length >= 2 ? (
        <View className="gap-1 border-t border-border-subtle pt-1.5">
          {event.topics.map((topic) => {
            const selected = !deselected.has(topic.id);
            const title = resolveTopGitTitle(topic, titleMode);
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
                  <Text className="text-2xs text-foreground-muted">{targetLabel}</Text>
                </View>
              );
            }
            return (
              <Pressable
                key={topic.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected, disabled: busy }}
                disabled={busy}
                onPress={() => toggleTopic(topic.id)}
                className="flex-row items-center justify-between gap-2 py-1"
              >
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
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
                </View>
                <Text className="text-2xs text-foreground-muted">{targetLabel}</Text>
              </Pressable>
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
