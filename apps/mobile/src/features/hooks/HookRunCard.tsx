import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type LifecycleHookRun, lifecycleHookRunAction } from "@t3tools/contracts/lifecycleHooks";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  hookDecisionSummary,
  hookRunIsActive,
  hookStatusTone,
} from "@t3tools/client-runtime/lifecycle-hooks";
import { HOOK_STATUS_TEXT_CLASS, useHookLabels } from "./useHookLabels";

const OUTPUT_PREVIEW_LINES = 6;

function LinkRow(props: {
  readonly label: string;
  readonly detail?: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={4}
      className="min-h-9 flex-row items-center gap-2 active:opacity-70"
    >
      <Text className="shrink text-sm text-primary-text" numberOfLines={1}>
        {props.label}
      </Text>
      {props.detail ? (
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {props.detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** One hook run: what fired, where it went, and what came back. */
export function HookRunCard(props: {
  readonly environmentId: EnvironmentId;
  readonly run: LifecycleHookRun;
  readonly canCancel: boolean;
  readonly cancelling: boolean;
  readonly onCancel: (hookRunId: string) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenWorkflowRun: (runId: string) => void;
}) {
  const { run } = props;
  const gt = useGT();
  const messages = useMessages();
  const labels = useHookLabels();
  const [openReply, setOpenReply] = useState<string | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);
  const tone = hookStatusTone(run.status);
  const result = run.result;
  const output = result?.output?.trim() ?? "";
  const decision = hookDecisionSummary(run, messages);

  return (
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="flex-1 text-base text-foreground" numberOfLines={1}>
          {run.ruleName}
        </Text>
        <Text className={`text-sm font-t3-medium ${HOOK_STATUS_TEXT_CLASS[tone]}`}>
          {labels.status(run.status)}
        </Text>
      </View>
      <Text className="text-xs text-foreground-muted">
        {gt`${{ action: labels.action(lifecycleHookRunAction(run)) }} · after ${{ outcome: labels.outcome(run.outcome).toLowerCase() }} · ${{ time: formatRelativeTimeLabel(run.updatedAt, messages) }}`}
      </Text>
      {decision === null ? null : <Text className="text-sm text-foreground">{decision}</Text>}
      {run.reason ? <Text className="text-sm text-foreground-muted">{run.reason}</Text> : null}
      <LinkRow label={gt`Source thread`} onPress={() => props.onOpenThread(run.threadId)} />

      {(result?.reviewers ?? []).map((reviewer, index) => {
        const label =
          reviewer.model ?? reviewer.providerInstanceId ?? gt`Reviewer ${{ n: index + 1 }}`;
        const reply = reviewer.reply?.trim() ?? "";
        return (
          <View key={reviewer.threadId} className="gap-1">
            <View className="flex-row items-center gap-3">
              <View className="min-w-0 flex-1">
                <LinkRow
                  label={label}
                  {...(reviewer.status ? { detail: labels.reviewerStatus(reviewer.status) } : {})}
                  onPress={() => props.onOpenThread(reviewer.threadId)}
                />
              </View>
              {reply.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: openReply === reviewer.threadId }}
                  hitSlop={6}
                  onPress={() =>
                    setOpenReply((current) =>
                      current === reviewer.threadId ? null : reviewer.threadId,
                    )
                  }
                >
                  <Text className="text-xs text-foreground-muted">
                    {openReply === reviewer.threadId ? gt`Hide reply` : gt`Show reply`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            {openReply === reviewer.threadId ? (
              <Text selectable className="rounded-xl bg-subtle px-3 py-2 text-sm text-foreground">
                {reply}
              </Text>
            ) : null}
          </View>
        );
      })}

      {result?.workflowRunId ? (
        <LinkRow
          label={gt`Workflow run`}
          onPress={() => props.onOpenWorkflowRun(result.workflowRunId!)}
        />
      ) : null}

      {result && (result.exitCode !== undefined || result.timedOut) ? (
        <Text className="text-xs text-foreground-muted">
          {result.timedOut
            ? gt`Timed out`
            : result.exitCode === null || result.exitCode === undefined
              ? gt`No exit code`
              : gt`Exit code ${{ code: result.exitCode }}`}
        </Text>
      ) : null}
      {output.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={outputOpen ? gt`Collapse output` : gt`Expand output`}
          onPress={() => setOutputOpen((open) => !open)}
        >
          <Text
            selectable={outputOpen}
            numberOfLines={outputOpen ? undefined : OUTPUT_PREVIEW_LINES}
            className="rounded-xl bg-subtle px-3 py-2 font-mono text-xs text-foreground"
          >
            {output}
          </Text>
        </Pressable>
      ) : null}
      {result?.pendingChildren ? (
        <Text className="text-xs text-foreground-muted">
          {gt`Child threads still running: ${{ count: result.pendingChildren }}`}
        </Text>
      ) : null}

      {hookRunIsActive(run.status) ? (
        <Button
          size="compact"
          tone="secondary"
          label={gt`Cancel`}
          loading={props.cancelling}
          disabled={!props.canCancel}
          onPress={() => props.onCancel(run.id)}
        />
      ) : null}
    </View>
  );
}
