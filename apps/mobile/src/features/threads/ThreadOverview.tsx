import { useAtomValue } from "@effect/atom-react";
import {
  overviewCopy,
  overviewMessage,
  toggleOverviewAction,
  overviewHistory,
  overviewPage,
  threadOverview,
  threadWorkTree,
} from "@t3tools/client-runtime/thread-overview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages, useGT } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { ThreadPageSlotContext } from "./threadPageSlot";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useQuietThreadShell } from "../../state/entities";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadClosing } from "./ThreadClosing";
import { ThreadResponseTimes } from "./ThreadResponseTimes";
import { ThreadStatistics } from "./ThreadStatistics";
import { useStartSideChat } from "./useStartSideChat";
import { BeadsTaskRow } from "../beads/ThreadBeadsPane";
import { useThreadBeads, useThreadBeadsLabels } from "../beads/useThreadBeads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ThreadWorkTreeView } from "./ThreadWorkTreeView";

const icons = {
  tasks: "checklist",
  messages: "text.bubble",
  files: "folder",
  skills: "doc.text",
  tools: "wrench.and.screwdriver",
  failures: "exclamationmark.triangle",
} as const;
const actions = [
  "square.grid.2x2",
  "list.number",
  "wand.and.stars",
  "checklist",
  "magnifyingglass",
  "doc.text",
  "arrow.triangle.branch",
  "list.number",
  "arrow.up.right",
  "checklist",
  "exclamationmark.triangle",
] as const;
export function ThreadOverview({
  threadRef,
  onBack,
  reload,
  onOpenPage,
}: {
  threadRef: ScopedThreadRef;
  onBack: () => void;
  reload: () => void;
  /** Missing while the thread has no page of its own. */
  onOpenPage: (() => void) | undefined;
}) {
  const projection = useQuietThreadStructure(threadRef)?.projection;
  const history = useAtomValue(environmentThreadDetails.historyAtom(threadRef));
  const status = useAtomValue(environmentThreadDetails.statusAtom(threadRef));
  const slot = use(ThreadPageSlotContext);
  const barInset = useContentTopInset();
  const inset = slot ? 0 : barInset;
  const [expanded, setExpanded] = useState<string | null>(null);

  const [selected, setSelected] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);
  const beads = useThreadBeads({
    ...threadRef,
    projectId: projection?.thread.projectId ?? null,
    onOpenTask: onBack,
  });
  const labels = useThreadBeadsLabels();
  const gt = useGT();
  const [allBeads, setAllBeads] = useState(false);
  const issues = beads?.status.thread ?? [];
  const openIssues = issues.filter((issue) => issue.status !== "closed");
  const m = useMessages();
  const locale = useFormattingLocale();
  const copy = overviewCopy(m);
  const shell = useQuietThreadShell(threadRef);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const startSideChat = useStartSideChat();
  const send = () => {
    const message = overviewMessage(threadRef.threadId, selected, copy.actions);
    if (!shell || !message || sending) return;
    setSending(true);
    void startSideChat(threadRef, message, {
      runtimeMode: shell.runtimeMode,
      modelSelection: shell.modelSelection,
    })
      .then((ok) => {
        if (ok) {
          setSelected([]);
          setSent(true);
        }
      })
      .finally(() => {
        setSending(false);
      });
  };

  const [sectionId, setSectionId] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory);
  if (!projection) return null;
  const data = threadOverview(projection, m, locale);
  const { section, rows, more } = overviewPage(data, sectionId, search, limit);
  const requests = overviewHistory(history, data.anchors);
  const select = (id: string) => {
    setExpanded(null);
    setSectionId(id);
    setSearch("");
    setLimit(20);
  };
  const loadMore = () => {
    setLoading(true);
    void Promise.all(
      requests.map((request) =>
        load({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, ...request },
        }),
      ),
    )
      .then((results) => {
        setFailed(results.some((r) => r._tag === "Failure" || r.value._tag === "error"));
      })
      .finally(() => {
        setLoading(false);
      });
  };
  return (
    <ScrollView
      key={sectionId}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        paddingTop: inset + 16,
        paddingHorizontal: 16,
        paddingBottom: 64,
        gap: 14,
      }}
    >
      <View className="flex-row items-center gap-2">
        {sectionId !== "" && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.title}
            className="min-h-11 min-w-11 items-center justify-center"
            onPress={() => select("")}
          >
            <SymbolView
              name="chevron.left"
              size={18}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </Pressable>
        )}
        <Text className="flex-1 font-t3-bold text-lg text-foreground">
          {sectionId ? section.label : copy.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.retry}
          onPress={reload}
          className="min-h-11 min-w-11 items-center justify-center"
        >
          <SymbolView
            name="arrow.clockwise"
            size={18}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        </Pressable>
      </View>
      {!sectionId && (
        <ThreadClosing
          threadRef={threadRef}
          thread={projection}
          shell={shell}
          cached={status !== "live"}
          copy={copy}
          onShowChat={onBack}
          onOpenPage={onOpenPage}
        />
      )}
      {!sectionId && <ThreadStatistics threadRef={threadRef} />}
      {!sectionId && <ThreadResponseTimes threadRef={threadRef} />}
      {requests.length > 0 && (
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 text-xs text-foreground-muted">{copy.partial}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={loading || history.loading}
            className="rounded-xl bg-card-alt p-3"
            onPress={() => void loadMore()}
          >
            <Text className="text-foreground">
              {failed || history.error ? copy.retry : copy.load}
            </Text>
          </Pressable>
        </View>
      )}

      {!sectionId ? (
        <>
          <ThreadWorkTreeView
            tree={threadWorkTree(
              projection,
              m,
              locale,
              requests.length > 0,
              shell,
              status !== "live",
            )}
          />
          <View className="gap-3 rounded-2xl bg-card-alt p-3">
            <View className="flex-row items-center gap-2">
              <SymbolView
                name="robot"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <Text className="flex-1 font-t3-bold text-base text-foreground">{copy.heading}</Text>
            </View>
            <View className="flex-row flex-wrap gap-2">
              {copy.actions.map((action, i) => {
                const active = selected.includes(action.id);
                if (i >= 8 && !showAll && !active) return null;
                return (
                  <Pressable
                    key={action.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: active }}
                    disabled={sending}
                    onPress={() => {
                      setSent(false);
                      setSelected((current) => toggleOverviewAction(current, action.id));
                    }}
                    className={
                      active
                        ? "min-h-12 min-w-[45%] flex-1 flex-row items-center gap-2 rounded-xl border border-primary bg-sheet p-2"
                        : "min-h-12 min-w-[45%] flex-1 flex-row items-center gap-2 rounded-xl border border-transparent bg-sheet p-2"
                    }
                  >
                    <SymbolView
                      name={active ? "checkmark.circle" : (actions[i] ?? "robot")}
                      size={17}
                      tintColorClassName={active ? "accent-icon" : "accent-icon-subtle"}
                      type="monochrome"
                    />
                    <Text className="flex-1 text-sm text-foreground">{action.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showAll }}
                className="min-h-11 justify-center px-2"
                onPress={() => setShowAll(!showAll)}
              >
                <Text className="text-sm text-foreground-muted">
                  {showAll ? copy.less : copy.more}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={sending || !shell || !selected.length}
                accessibilityState={{ disabled: sending || !shell || !selected.length }}
                className={
                  selected.length
                    ? "min-h-11 justify-center rounded-xl bg-primary px-4"
                    : "min-h-11 justify-center rounded-xl bg-sheet px-4"
                }
                onPress={() => void send()}
              >
                <Text
                  className={
                    selected.length
                      ? "font-t3-bold text-sm text-primary-foreground"
                      : "text-sm text-foreground-muted"
                  }
                >
                  {sent ? "✓ " : ""}
                  {copy.send}
                  {selected.length ? " · " + selected.length : ""}
                </Text>
              </Pressable>
            </View>
          </View>
          {beads && beads.status.state === "running" && beads.status.thread.length > 0 && (
            <View className="gap-2">
              <View className="flex-row items-center justify-between">
                <Text className="font-t3-bold text-base text-foreground">{gt`Beads`}</Text>
                <Text className="ms-2 flex-1 text-sm text-foreground-muted">
                  {labels.openCount(openIssues.length)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={labels.refresh}
                  onPress={beads.onRefresh}
                  className="min-h-11 min-w-11 items-center justify-center"
                >
                  <SymbolView
                    name="arrow.clockwise"
                    size={17}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                </Pressable>
              </View>
              <View className="overflow-hidden rounded-xl bg-grouped-card">
                {[...openIssues, ...issues.filter((issue) => issue.status === "closed")]
                  .slice(0, allBeads ? issues.length : 3)
                  .map((issue) => (
                    <BeadsTaskRow
                      key={issue.id}
                      issue={issue}
                      labels={labels}
                      onOpenMessage={() => {
                        if (issue.sourceMessageId !== null)
                          beads.onOpenMessage(issue.sourceMessageId);
                      }}
                      onOwnerAction={
                        beads.onOwnerAction
                          ? (action) => beads.onOwnerAction?.(issue, action)
                          : null
                      }
                    />
                  ))}
              </View>
              {issues.length > 3 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: allBeads }}
                  className="min-h-11 justify-center"
                  onPress={() => setAllBeads(!allBeads)}
                >
                  <Text className="text-sm text-primary">{allBeads ? copy.less : copy.more}</Text>
                </Pressable>
              )}
            </View>
          )}
          {data.previews.map((group) => (
            <Pressable
              accessibilityRole="button"
              key={group.id}
              onPress={() => select(group.id)}
              className="gap-3 py-2"
            >
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name={icons[group.id]}
                  size={18}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
                <Text className="flex-1 font-t3-bold text-base text-foreground">{group.label}</Text>
                <Text className="text-sm text-foreground-muted">
                  {group.id === "tasks" ? data.done + " / " : ""}
                  {group.rows.length}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={18}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
              </View>
              {group.id === "tasks" && (
                <View className="h-1 overflow-hidden rounded-full bg-border">
                  <View
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${(100 * data.done) / group.rows.length}%` }}
                  />
                </View>
              )}
              {group.rows.slice(0, group.id === "tasks" ? 3 : 1).map((row) => (
                <View key={row.id} className="flex-row items-start gap-2">
                  {row.done !== undefined && (
                    <SymbolView
                      name={
                        row.running
                          ? "circle.inset.filled"
                          : row.done
                            ? "checkmark.circle"
                            : "circle"
                      }
                      size={18}
                      tintColorClassName={row.running ? "accent-icon" : "accent-icon-subtle"}
                      type="monochrome"
                    />
                  )}
                  <Text
                    numberOfLines={3}
                    className={
                      row.done
                        ? "flex-1 text-base text-foreground-muted line-through"
                        : "flex-1 text-base text-foreground"
                    }
                  >
                    {row.text}
                  </Text>
                </View>
              ))}
              {group.id === "messages" && (
                <Text className="text-xs text-foreground-muted">{group.rows[0]?.detail}</Text>
              )}
            </Pressable>
          ))}
          {data.links.length > 0 && (
            <View className="border-y border-border py-1">
              {data.links.map((group) => (
                <Pressable
                  key={group.id}
                  accessibilityRole="button"
                  onPress={() => select(group.id)}
                  className="min-h-12 flex-row items-center gap-3"
                >
                  <SymbolView
                    name={icons[group.id]}
                    size={18}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                  <Text className="flex-1 text-base text-foreground">{group.label}</Text>
                  <Text className="text-sm text-foreground-muted">{group.rows.length}</Text>
                  <SymbolView
                    name="chevron.right"
                    size={18}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                </Pressable>
              ))}
            </View>
          )}
        </>
      ) : (
        <>
          <TextInput
            accessibilityLabel={copy.search}
            placeholder={copy.search}
            onFocus={() => slot?.onFieldFocus()}
            value={search}
            onChangeText={(value) => {
              setSearch(value);
              setLimit(20);
            }}
            className="rounded-xl border border-border p-3 text-foreground"
          />
          {rows.map((row) => {
            const key = row.key;
            const open = expanded === key;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                onPress={() => setExpanded(open ? null : key)}
                className="gap-1 border-b border-border pb-3"
              >
                <View className="flex-row gap-2">
                  {row.done !== undefined && (
                    <SymbolView
                      name={
                        row.running
                          ? "circle.inset.filled"
                          : row.done
                            ? "checkmark.circle"
                            : "circle"
                      }
                      size={18}
                      tintColorClassName={row.running ? "accent-icon" : "accent-icon-subtle"}
                      type="monochrome"
                    />
                  )}
                  <Text
                    selectable={open}
                    className="flex-1 text-base text-foreground"
                    numberOfLines={open ? undefined : 3}
                  >
                    {row.text}
                  </Text>
                  <Text className="font-t3-bold text-foreground">{row.count}</Text>
                </View>
                {row.detail && (
                  <Text
                    selectable={open}
                    numberOfLines={open ? undefined : 1}
                    className="text-xs text-foreground-muted"
                  >
                    {row.detail}
                  </Text>
                )}
              </Pressable>
            );
          })}
          {!rows.length && <Text className="text-center text-foreground-muted">{copy.empty}</Text>}
          {more && (
            <Pressable
              accessibilityRole="button"
              className="p-3"
              onPress={() => setLimit(limit + 20)}
            >
              <Text className="text-foreground">{copy.more}</Text>
            </Pressable>
          )}
        </>
      )}
    </ScrollView>
  );
}
