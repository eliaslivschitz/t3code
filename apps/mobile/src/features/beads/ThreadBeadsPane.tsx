import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BeadsOwnerActionInput, BeadsThreadIssue } from "@t3tools/contracts/beads";
import { useGT } from "gt-react-native";
import { use } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetPane } from "../../components/ui/SheetPane";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import {
  beadsStatusLabel,
  useThreadBeads,
  useThreadBeadsLabels,
  type ThreadBeadsLabels,
} from "./useThreadBeads";

type OwnerAction = BeadsOwnerActionInput["action"];

export function BeadsTaskRow(props: {
  readonly issue: BeadsThreadIssue;
  readonly labels: ThreadBeadsLabels;
  readonly onOpenMessage: () => void;
  readonly onOwnerAction: ((action: OwnerAction) => void) | null;
}) {
  const { issue, labels, onOwnerAction } = props;
  const closed = issue.status === "closed";
  const description = [
    beadsStatusLabel(issue.status, labels),
    `P${issue.priority}`,
    ...(issue.ownerCloses && !closed ? [labels.youClose] : []),
  ].join(" · ");
  const icon = closed
    ? "checkmark.circle"
    : issue.status === "in_progress"
      ? "circle.inset.filled"
      : issue.status === "blocked"
        ? "exclamationmark.triangle"
        : "circle";
  const hasPrompt = issue.sourceMessageId !== null;
  if (!issue.ownerCloses || onOwnerAction === null) {
    return (
      <ListActionRow
        icon={icon}
        label={issue.title}
        description={description}
        disabled={!hasPrompt}
        onPress={props.onOpenMessage}
      />
    );
  }
  return (
    <Menu
      title={issue.title}
      actions={[
        ...(hasPrompt ? [{ id: "prompt", title: labels.goToPrompt }] : []),
        {
          id: closed ? "reopen" : "close",
          title: closed ? labels.reopenTask : labels.closeTask,
        },
        { id: "release", title: labels.letAgentsClose },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "prompt") props.onOpenMessage();
        else if (
          nativeEvent.event === "close" ||
          nativeEvent.event === "reopen" ||
          nativeEvent.event === "release"
        ) {
          onOwnerAction(nativeEvent.event);
        }
      }}
    >
      <View className="bg-grouped-card">
        <ListRowLayout icon={icon} label={issue.title} description={description} />
      </View>
    </Menu>
  );
}

/** The thread's Beads tasks as an inspector pane, opened like Agents. */
export function ThreadBeadsPane(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
}) {
  const closeInspectorSheet = use(InspectorSheetContext);
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const labels = useThreadBeadsLabels();
  const beads = useThreadBeads({
    environmentId: props.environmentId,
    projectId: props.projectId,
    threadId: props.threadId,
    // The prompt is in the thread behind the compact sheet.
    onOpenTask: () => closeInspectorSheet?.(),
  });

  // A route opened over the compact sheet waits for the sheet to close.
  const openSettings = () => {
    if (beads === null) return;
    if (closeInspectorSheet !== null) closeInspectorSheet(beads.onSettings);
    else beads.onSettings();
  };
  const status = beads?.status ?? null;
  const running = status?.state === "running";
  const openTasks = running ? status.thread.filter((issue) => issue.status !== "closed") : [];
  const doneTasks = running ? status.thread.filter((issue) => issue.status === "closed") : [];
  const taskRows = (tasks: ReadonlyArray<BeadsThreadIssue>) =>
    tasks.map((issue, index) => (
      <View
        key={issue.id}
        className="border-border"
        style={index === 0 ? undefined : { borderTopWidth: StyleSheet.hairlineWidth }}
      >
        <BeadsTaskRow
          issue={issue}
          labels={labels}
          onOpenMessage={() => {
            if (issue.sourceMessageId !== null) beads?.onOpenMessage(issue.sourceMessageId);
          }}
          onOwnerAction={
            beads?.onOwnerAction ? (action) => beads.onOwnerAction?.(issue, action) : null
          }
        />
      </View>
    ));

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-5 pt-2 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {beads === null || status === null ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">{labels.notRunning}</Text>
      ) : status.state === "embedded" ? (
        <ListSection>
          <ListActionRow
            icon="exclamationmark.triangle"
            label={labels.cannotOpen}
            onPress={openSettings}
          />
        </ListSection>
      ) : !running ? (
        <ListSection>
          <ListActionRow
            icon="exclamationmark.triangle"
            label={labels.notRunning}
            description={status.error ?? labels.startsLater}
            onPress={beads.onRestart}
          />
        </ListSection>
      ) : (
        <>
          {openTasks.length > 0 || doneTasks.length === 0 ? (
            <ListSection title={labels.thisThread}>
              {openTasks.length === 0 ? (
                <ListRowLayout label={labels.noTasks} tone="muted" />
              ) : (
                taskRows(openTasks)
              )}
            </ListSection>
          ) : null}
          {doneTasks.length > 0 ? (
            <ListSection title={labels.done}>{taskRows(doneTasks)}</ListSection>
          ) : null}
        </>
      )}
      {beads === null ? null : (
        <ListSection>
          <ListActionRow icon="arrow.clockwise" label={labels.refresh} onPress={beads.onRefresh} />
          <ListActionRow icon="gearshape" label={labels.settings} onPress={openSettings} />
        </ListSection>
      )}
    </ScrollView>
  );

  const subtitle = openTasks.length === 0 ? undefined : labels.openCount(openTasks.length);
  return (
    <SheetPane surface="screen">
      <AppBar title={gt`Beads`} subtitle={subtitle} />
      <ScreenContent insetHorizontal>{content}</ScreenContent>
    </SheetPane>
  );
}
