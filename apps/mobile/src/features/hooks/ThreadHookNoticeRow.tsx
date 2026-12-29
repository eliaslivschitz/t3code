import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookNotice } from "@t3tools/contracts/lifecycleHooks";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { THREAD_WORK_ROW_MIN_HEIGHT } from "../../lib/layout";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { hookRunIsActive, hookStatusTone } from "@t3tools/client-runtime/lifecycle-hooks";
import { HOOK_STATUS_TEXT_CLASS, useHookLabels } from "./useHookLabels";

function NoticeLink(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.label}
      hitSlop={6}
      onPress={props.onPress}
      className="min-h-7 flex-row items-center gap-1 rounded-full bg-subtle px-2.5 active:opacity-70"
    >
      <Text className="text-xs text-primary-text" numberOfLines={1}>
        {props.label}
      </Text>
      <SymbolView
        name="arrow.up.right"
        size={10}
        tintColorClassName="accent-primary-text"
        type="monochrome"
      />
    </Pressable>
  );
}

/** Subscribes to the cancel permission, so only a row whose run is still live pays for it. */
function CancelHookButton(props: {
  readonly environmentId: EnvironmentId;
  readonly hookRunId: string;
}) {
  const gt = useGT();
  const canCancel = useAtomValue(
    serverEnvironment.lifecycleHooksCancelRun.permissionAtom(props.environmentId),
  );
  const cancel = useAtomCommand(serverEnvironment.lifecycleHooksCancelRun);
  const [cancelling, setCancelling] = useState(false);
  return (
    <Button
      size="compact"
      tone="secondary"
      label={gt`Cancel`}
      loading={cancelling}
      disabled={!canCancel}
      onPress={() => {
        setCancelling(true);
        void cancel({
          environmentId: props.environmentId,
          input: { hookRunId: props.hookRunId },
        }).finally(() => setCancelling(false));
      }}
    />
  );
}

/** The one row a lifecycle hook leaves in its source thread, updated in place as it runs. */
export function ThreadHookNoticeRow(props: {
  readonly environmentId: EnvironmentId;
  readonly hook: LifecycleHookNotice;
  readonly message: string;
}) {
  const { hook } = props;
  const gt = useGT();
  const labels = useHookLabels();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const tone = hookStatusTone(hook.status);
  const reviewerThreadIds = hook.reviewerThreadIds ?? [];

  return (
    <View
      className="gap-1.5 py-1.5"
      style={{ minHeight: THREAD_WORK_ROW_MIN_HEIGHT }}
      accessible={false}
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name="arrow.triangle.branch"
          size={14}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text className="min-w-0 shrink text-sm text-foreground" numberOfLines={1}>
          {gt`Hook · ${{ name: hook.ruleName }}`}
        </Text>
        <Text className={`text-xs font-t3-medium ${HOOK_STATUS_TEXT_CLASS[tone]}`}>
          {labels.status(hook.status)}
        </Text>
      </View>
      {props.message.length > 0 ? (
        <Text className="ml-6 text-xs text-foreground-muted" numberOfLines={3}>
          {props.message}
        </Text>
      ) : null}
      {reviewerThreadIds.length > 0 || hook.workflowRunId || hookRunIsActive(hook.status) ? (
        <View className="ml-6 flex-row flex-wrap items-center gap-2">
          {reviewerThreadIds.map((threadId, index) => (
            <NoticeLink
              key={threadId}
              label={gt`Reviewer ${{ n: index + 1 }}`}
              onPress={() => openThread({ environmentId: props.environmentId, threadId })}
            />
          ))}
          {hook.workflowRunId ? (
            <NoticeLink
              label={gt`Workflow run`}
              onPress={() =>
                navigation.navigate("WorkflowRun", {
                  environmentId: props.environmentId,
                  runId: hook.workflowRunId!,
                })
              }
            />
          ) : null}
          {hookRunIsActive(hook.status) ? (
            <CancelHookButton environmentId={props.environmentId} hookRunId={hook.hookRunId} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
