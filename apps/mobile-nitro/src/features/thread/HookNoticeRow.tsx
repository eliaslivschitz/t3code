import type { EnvironmentId, LifecycleHookNotice, ThreadId } from "@t3tools/contracts";
import { hookRunIsActive } from "@t3tools/client-runtime/lifecycle-hooks";
import { msg } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { hookStatusColor, hookStatusLabel } from "../hooks/hookPresentation.ts";
import { HookThreadLink } from "../hooks/HookThreadLink.tsx";
import { useCancelHookRun } from "../hooks/useCancelHookRun.ts";

const ROW_LAYOUT = { gap: 4, paddingTop: 6, paddingBottom: 6 } as const;
const HEAD_LAYOUT = { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 } as const;
const LINKS_LAYOUT = { flexDirection: "row", flexWrap: "wrap", gap: 12, paddingLeft: 26 } as const;
const BODY_LAYOUT = { paddingLeft: 26 } as const;

/** Only a run that is still live subscribes to the cancel permission. */
function CancelHookRun(props: {
  readonly environmentId: EnvironmentId;
  readonly hookRunId: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { canCancel, isCancelling, cancel } = useCancelHookRun(props.environmentId);
  if (!canCancel) return null;
  const cancelling = isCancelling(props.hookRunId);
  return (
    <Pressable
      onPress={() => void cancel(props.hookRunId)}
      layout={{ minHeight: 28, justifyContent: "center", paddingLeft: 6 }}
    >
      <Text fontSize={13} fontWeight="medium" color={cancelling ? theme.tertiary : theme.danger}>
        {cancelling ? m(msg("Cancelling…")) : m(msg("Cancel"))}
      </Text>
    </Pressable>
  );
}

/** A lifecycle hook's notice on the thread it fired for, updated in place as the run settles. */
export function HookNoticeRow(props: {
  readonly environmentId: EnvironmentId;
  readonly hook: LifecycleHookNotice;
  readonly message: string;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { hook } = props;
  const active = hookRunIsActive(hook.status);
  const statusColor = hookStatusColor(theme, hook.status);
  const reviewerThreadIds = hook.reviewerThreadIds ?? [];
  const workflowRunId = hook.workflowRunId;
  return (
    <View layout={ROW_LAYOUT}>
      <View layout={HEAD_LAYOUT}>
        <View layout={{ width: 20 }}>
          <Icon name="bolt.circle" size={14} color={theme.iconSubtle} />
        </View>
        <Text fontSize={14} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
          {m(msg`Hook · ${{ name: hook.ruleName }}`)}
        </Text>
        <Text fontSize={13} fontWeight="medium" color={statusColor}>
          {hookStatusLabel(hook.status, m)}
        </Text>
        {active ? (
          <CancelHookRun environmentId={props.environmentId} hookRunId={hook.hookRunId} />
        ) : null}
      </View>
      {props.message === "" ? null : (
        <View layout={BODY_LAYOUT}>
          <Text fontSize={14} color={theme.secondary} numberOfLines={4}>
            {props.message}
          </Text>
        </View>
      )}
      {reviewerThreadIds.length === 0 && workflowRunId === undefined ? null : (
        <View layout={LINKS_LAYOUT}>
          {reviewerThreadIds.map((threadId, index) => (
            <HookThreadLink
              key={threadId}
              threadId={threadId}
              label={m(msg`Reviewer ${{ number: index + 1 }}`)}
              onOpen={props.onOpenThread}
            />
          ))}
          {workflowRunId === undefined ? null : (
            <Pressable
              onPress={() =>
                navigation.push("WorkflowRun", {
                  environmentId: props.environmentId,
                  runId: workflowRunId,
                  title: m(msg("Workflow")),
                })
              }
              layout={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 }}
            >
              <Text fontSize={13} color={theme.primary}>
                {m(msg("Workflow run"))}
              </Text>
              <Icon name="arrow.up.right" size={10} color={theme.primary} />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
