import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  overviewHistory,
  threadWorkTree,
  type ThreadWorkTree,
} from "@t3tools/client-runtime/thread-overview";
import { msg } from "gt-i18n";
import { type ReactNode, useMemo, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  steadyShellsHoldingEnvironmentIdsAtom,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { TREE_TEXT_INSET, TreeBranch, TreeCard, TreeRow } from "../../ui/TreeRow.tsx";

const marks = {
  active: ["circle.inset.filled", "working"],
  waiting: ["clock", "warning"],
  failed: ["exclamationmark.circle", "danger"],
  done: ["checkmark.circle", "done"],
  neutral: ["circle", "muted"],
} as const;

function WorkMark({ tone }: { readonly tone: ThreadWorkTree["tone"] }) {
  const theme = useTheme();
  const [name, color] = marks[tone];
  return <Icon name={name} size={15} color={theme[color]} />;
}

const CHILD_PREVIEW = 3;
const CHILD_PAGE = 20;

type BranchProps = {
  readonly tree: ThreadWorkTree;
  readonly branch: ThreadWorkTree["branches"][number];
  readonly level: number;
  readonly last: boolean;
};

function WorkRow({
  tree,
  branch,
  level,
  last,
  children,
}: BranchProps & { readonly children?: ReactNode }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const longText = branch.text.length > 120 || branch.text.includes("\n");
  const longDetail = branch.detail.length > 70 || branch.detail.includes("\n");
  const expandable = longText || longDetail || (children != null && branch.children.length > 0);
  const active = branch.tone === "active";
  return (
    <>
      <TreeRow
        level={level}
        leading={<WorkMark tone={branch.tone} />}
        title={branch.label}
        branch={{ last, active }}
        stem={branch.children.length === 0 || (children != null && !expanded) ? null : { active }}
        onPress={expandable ? () => setExpanded(!expanded) : undefined}
        disclosure={expanded ? "chevron.up" : "chevron.down"}
        footer={
          <View layout={{ gap: 4 }}>
            {branch.text ? (
              <Text
                fontSize={14}
                lineHeight={20}
                color={theme.foreground}
                numberOfLines={longText && !expanded ? 3 : 0}
              >
                {branch.text}
              </Text>
            ) : null}
            {branch.detail ? (
              <Text
                fontSize={13}
                lineHeight={18}
                color={theme.secondary}
                numberOfLines={longDetail && !expanded ? 2 : 0}
              >
                {branch.detail}
              </Text>
            ) : null}
            {expandable ? (
              <Text fontSize={13} fontWeight="medium" color={theme.primaryText}>
                {expanded ? tree.less : tree.more}
              </Text>
            ) : null}
          </View>
        }
      />
      {expanded ? children : null}
    </>
  );
}

function WorkBranch(props: BranchProps) {
  const { tree, branch, level, last } = props;
  const [limit, setLimit] = useState(CHILD_PREVIEW);
  const children = branch.children.slice(0, limit);
  const more = children.length < branch.children.length;
  return (
    <TreeBranch level={level} continues={!last} active={branch.tone === "active"}>
      <WorkRow {...props}>
        {children.map((child, index) => (
          <WorkBranch
            key={child.id}
            branch={child}
            level={level + 1}
            last={index === children.length - 1}
            tree={tree}
          />
        ))}
        {branch.children.length > CHILD_PREVIEW ? (
          <View layout={{ paddingLeft: TREE_TEXT_INSET, flexDirection: "row", flexWrap: "wrap" }}>
            {more ? (
              <Button label={tree.more} tone="text" onPress={() => setLimit(limit + CHILD_PAGE)} />
            ) : null}
            {limit > CHILD_PREVIEW ? (
              <Button label={tree.less} tone="text" onPress={() => setLimit(CHILD_PREVIEW)} />
            ) : null}
          </View>
        ) : null}
      </WorkRow>
    </TreeBranch>
  );
}

export function ThreadWorkTreeScreen() {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const threadRef = useRoute().params as DetailRoutes["ThreadWorkTree"];
  const thread = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef));
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const history = useAtomValue(environmentThreadDetails.historyAtom(threadRef));
  const status = useAtomValue(environmentThreadDetails.statusAtom(threadRef));
  const error = useAtomValue(environmentThreadDetails.errorAtom(threadRef));
  const unconfirmed = useAtomValue(steadyShellsHoldingEnvironmentIdsAtom).has(
    threadRef.environmentId,
  );
  const cached = status !== "live" || unconfirmed || error !== null;
  const partial = history.hasMoreHistory || (history.gaps?.length ?? 0) > 0;
  const tree = useMemo(
    () => (thread ? threadWorkTree(thread.projection, m, locale, partial, shell, cached) : null),
    [thread, m, locale, partial, shell, cached],
  );
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!tree) {
    return (
      <ScrollPage paddingHorizontal={20} paddingTop={16} background={theme.screen}>
        <Text fontSize={14} color={theme.secondary}>
          {error
            ? threadErrorText(error, m)
            : status === "deleted"
              ? m(msg("Thread page unavailable"))
              : m(msg("Loading…"))}
        </Text>
      </ScrollPage>
    );
  }
  const requests = overviewHistory(history, tree.anchors);
  const loadEarlier = async () => {
    setLoading(true);
    try {
      const results = await Promise.all(
        requests.map((request) =>
          runAtomCommand(appAtomRegistry, threadEnvironment.loadEarlierHistory, {
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, ...request },
          }),
        ),
      );
      setFailed(
        results.some((result) => result._tag === "Failure" || result.value._tag === "error"),
      );
    } finally {
      setLoading(false);
    }
  };
  const busy = loading || history.loading;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Thread page")), subtitle: shell?.title }} />
      <ScrollPage lazy paddingHorizontal={16} paddingTop={12} paddingBottom={24}>
        <Text
          key="title"
          fontWeight="bold"
          fontSize={18}
          color={theme.foreground}
          layout={{ paddingBottom: 12 }}
        >
          {tree.title}
        </Text>
        <TreeCard key="status" joinsBelow={tree.branches.length > 0}>
          <WorkRow
            level={0}
            last
            tree={tree}
            branch={{
              id: "status",
              label: tree.status,
              text: tree.detail,
              detail: tree.stats,
              tone: tree.tone,
              children: tree.branches,
            }}
          />
        </TreeCard>
        {tree.branches.map((branch, index) => {
          const last = index === tree.branches.length - 1;
          return (
            <TreeCard key={branch.id} joinsAbove joinsBelow={!last}>
              <WorkBranch tree={tree} branch={branch} level={1} last={last} />
            </TreeCard>
          );
        })}
        {tree.method ? (
          <Text key="method" fontSize={13} color={theme.secondary} layout={{ paddingTop: 12 }}>
            {tree.method}
          </Text>
        ) : null}
        {requests.length > 0 ? (
          <Button
            key="load"
            label={
              busy
                ? m(msg("Loading…"))
                : failed || history.error
                  ? m(msg("Try again"))
                  : m(msg("Load more"))
            }
            tone="text"
            disabled={busy}
            onPress={() => void loadEarlier()}
          />
        ) : null}
      </ScrollPage>
    </View>
  );
}
