import { BEADS_ABANDON_REASON_MAX_LENGTH } from "@t3tools/contracts/beads";
import {
  abandonReason,
  branchWord,
  branchesWord,
  laneWord,
  listedTasks,
  projectTaskBoard,
  taskStatusWord,
  tasksBlocked,
  type TaskLane,
  type TaskRow,
} from "@t3tools/project-dashboard-dom/tasks";
import { isolateText } from "@t3tools/shared/projectDashboardCopy";
import type { ProjectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import type { ProjectPageAction } from "./project-page-bridge";
import type { ProjectWorkPage } from "./project-tasks-bridge";

function Notice({ children }: { readonly children: string }) {
  return (
    <AppText textRole="footnote" className="px-4 py-3 text-foreground-muted">
      {children}
    </AppText>
  );
}

function countsText(
  row: TaskRow,
  labels: ProjectTaskLabels,
  locale: string,
  branchesKnown: boolean,
) {
  const { counts } = row;
  if (counts.linked === 0) return branchesKnown && labels.noBranches;
  const n = (value: number, word: string) => `${value.toLocaleString(locale)} ${word}`;
  return [
    n(counts.linked, branchesWord(counts.linked, labels)),
    n(counts.merged, labels.mergedWord),
    n(counts.open, labels.unmergedWord),
    counts.gone > 0 && n(counts.gone, labels.goneWord),
    counts.abandoned > 0 && n(counts.abandoned, labels.abandonedWord),
  ]
    .filter(Boolean)
    .join(" · ");
}

function TaskRows({
  rows,
  lane,
  work,
  locale,
  titles,
  branchesKnown,
  onAction,
}: {
  readonly rows: ReadonlyArray<TaskRow>;
  readonly lane: TaskLane;
  readonly work: ProjectWorkPage["tasks"];
  readonly locale: string;
  readonly titles: ReadonlyMap<string, string>;
  readonly branchesKnown: boolean;
  readonly onAction: (action: ProjectPageAction) => void;
}) {
  const gt = useGT();
  const { labels, canChange, pending } = work;
  const [openId, setOpenId] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const names = (ids: ReadonlyArray<string>) =>
    ids.map((id) => isolateText(titles.get(id) ?? id)).join(", ");
  const promptAbandon = (issueId: string, branch: string, initial: string) =>
    Alert.prompt(
      labels.abandon,
      labels.abandonHint,
      [
        { text: labels.cancel, style: "cancel" },
        {
          text: labels.abandon,
          style: "destructive",
          onPress: (value?: string) => {
            const reason = abandonReason(value ?? "");
            if (reason === "") return;
            if (reason.length <= BEADS_ABANDON_REASON_MAX_LENGTH) {
              onAction({ kind: "branch-action", action: "abandon", issueId, branch, reason });
              return;
            }
            // The prompt has already closed; OK reopens it with what the owner typed.
            Alert.alert(labels.abandon, labels.abandonTooLong, [
              { text: gt`OK`, onPress: () => promptAbandon(issueId, branch, value ?? "") },
            ]);
          },
        },
      ],
      "plain-text",
      initial,
    );
  return (
    <ListSection title={`${laneWord(lane, labels)} ${rows.length.toLocaleString(locale)}`}>
      {rows.map((row) => {
        const { task } = row;
        const expanded = openId === task.id;
        const waiting = task.waitingOwner && task.status !== "closed";
        const description = [
          taskStatusWord(task.status, labels),
          waiting && labels.waitingForYou,
          task.ownerCloses && task.status !== "closed" && labels.ownerCloses,
          row.branches.some((branch) => branch.sharedWith.length > 0) && labels.shared,
          countsText(row, labels, locale, branchesKnown),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <View key={task.id} className="border-t border-border-subtle">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setOpenId(expanded ? null : task.id)}
              className="active:opacity-70"
            >
              <ListRowLayout
                label={task.title}
                description={description}
                tone={lane === "done" ? "muted" : "default"}
                accessory={
                  <SymbolView
                    name={expanded ? "chevron.up" : "chevron.down"}
                    size={15}
                    tintColorClassName="accent-icon-muted"
                  />
                }
              />
            </Pressable>
            {waiting && canChange ? (
              <ListActionRow
                label={labels.closeTask}
                disabled={pending}
                accessibilityLabel={`${labels.closeTask} ${isolateText(task.title)}`}
                onPress={() => onAction({ kind: "task-close", issueId: task.id })}
              />
            ) : null}
            {waiting && canChange ? (
              <ListActionRow
                label={labels.keepTask}
                disabled={pending}
                accessibilityLabel={`${labels.keepTask} ${isolateText(task.title)}`}
                onPress={() => onAction({ kind: "task-keep", issueId: task.id })}
              />
            ) : null}
            {expanded && branchesKnown && row.branches.length === 0 ? (
              <Notice>{labels.noBranches}</Notice>
            ) : null}
            {expanded
              ? row.branches.map((branch) => {
                  const others = branch.sharedWith.filter((id) => !branch.alsoWaiting.includes(id));
                  const lines = [
                    [
                      branchWord(branch.state, labels),
                      branch.sharedWith.length > 0 && labels.shared,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    branch.state === "abandoned" && branch.abandonReason,
                    branch.alsoWaiting.length > 0 &&
                      `${labels.alsoWaiting} ${names(branch.alsoWaiting)}`,
                    others.length > 0 && `${labels.sharedWith} ${names(others)}`,
                  ].filter((line): line is string => typeof line === "string" && line !== "");
                  return (
                    <View key={branch.branch}>
                      <ListRowLayout
                        icon="arrow.triangle.branch"
                        label={branch.branch}
                        description={lines.join("\n")}
                      />
                      {canChange && branch.state === "open" ? (
                        <ListActionRow
                          label={labels.abandon}
                          tone="danger"
                          disabled={pending}
                          accessibilityLabel={`${labels.abandon} ${isolateText(branch.branch)}`}
                          onPress={() => promptAbandon(task.id, branch.branch, "")}
                        />
                      ) : null}
                      {canChange && branch.state === "abandoned" ? (
                        <ListActionRow
                          label={labels.restore}
                          disabled={pending}
                          accessibilityLabel={`${labels.restore} ${isolateText(branch.branch)}`}
                          onPress={() =>
                            onAction({
                              kind: "branch-action",
                              action: "restore",
                              issueId: task.id,
                              branch: branch.branch,
                            })
                          }
                        />
                      ) : null}
                    </View>
                  );
                })
              : null}
          </View>
        );
      })}
    </ListSection>
  );
}

/**
 * The tasks view on the native project screen, in its own rows. Android shows the shared page's
 * tasks view instead; both read the same `useProjectWork` state.
 */
export function ProjectTasksSection({
  work,
  locale,
  onAction,
}: {
  readonly work: ProjectWorkPage["tasks"];
  readonly locale: string;
  readonly onAction: (action: ProjectPageAction) => void;
}) {
  const { data, pending, error, labels, canRefresh } = work;
  const [showDone, setShowDone] = useState(false);
  const running = listedTasks(data);
  const board = running
    ? projectTaskBoard(running.tasks, running.branches, running.branchesError === null)
    : null;
  const titles = new Map(running?.tasks.map((task) => [task.id, task.title]) ?? []);
  const blocked = tasksBlocked(data, labels);
  const lanes = {
    work,
    locale,
    titles,
    branchesKnown: running?.branchesError === null,
    onAction,
  };
  return (
    <>
      <ListSection title={labels.tasks}>
        <ListActionRow
          icon="arrow.clockwise"
          label={labels.refreshTasks}
          loading={pending}
          disabled={!canRefresh}
          onPress={() => onAction({ kind: "tasks-refresh" })}
        />
        {error ? <Notice>{error}</Notice> : null}
        {data === null && pending ? <Notice>{labels.loading}</Notice> : null}
        {blocked ? <Notice>{blocked}</Notice> : null}
        {running?.branchesError ? (
          <Notice>{`${labels.branchesUnread} ${running.branchesError}`}</Notice>
        ) : null}
        {running?.closedError ? (
          <Notice>{`${labels.closedUnread} ${running.closedError}`}</Notice>
        ) : null}
        {running && running.tasks.length === 0 && !running.closedError ? (
          <Notice>{labels.noTasks}</Notice>
        ) : null}
        {running?.truncated ? <Notice>{labels.truncated}</Notice> : null}
      </ListSection>
      {board ? (
        <>
          <TaskRows rows={board.open} lane="open" {...lanes} />
          <TaskRows rows={board.waiting} lane="waiting" {...lanes} />
          {board.done.length > 0 ? (
            <ListSection>
              <ListActionRow
                label={showDone ? labels.hideDone : labels.showDone}
                detail={board.done.length.toLocaleString(locale)}
                onPress={() => setShowDone(!showDone)}
              />
            </ListSection>
          ) : null}
          {showDone ? <TaskRows rows={board.done} lane="done" {...lanes} /> : null}
        </>
      ) : null}
    </>
  );
}
