import { useAtomValue } from "@effect/atom-react";
import { updatedAgo } from "@t3tools/client-runtime/relative-time";
import { collectSkillRows } from "@t3tools/client-runtime/skill-library";
import { searchSettingsThreads } from "@t3tools/client-runtime/state/settings-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { SettingsThread } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { IconButton } from "../../components/ui/IconButton";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useThreadListActions } from "../home/useThreadListActions";
import { threadRowStatusLabel } from "../threads/thread-list-items";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { CatalogPicker } from "./CatalogPicker";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

/** The conversations kept out of the thread lists. `SettingsThreads` holds thread preferences. */
export function SettingsThreadHubRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu({ projects: false });
  const { selectedIds } = useSettingsEnvironmentFilter();
  const { environments } = useEnvironments();
  const allThreads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const openThread = useOpenThread();
  const { setThreadSettings } = useThreadListActions();
  const [query, setQuery] = useState("");
  const [linking, setLinking] = useState<EnvironmentThreadShell | null>(null);
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`Search settings threads`,
  };
  const searchInset = useSearchToolbarInset(search);

  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const threads = allThreads.filter(
    (thread) => selectedIds === null || selectedIds.has(thread.environmentId),
  );
  const shown = searchSettingsThreads(threads, query, (id) => labels.get(id) ?? null);

  return (
    <SettingsScreen title={gt`Settings threads`} menus={[environmentMenu]} search={search}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: searchInset + Math.max(insets.bottom, 18) + 18 }}
      >
        {threads.length === 0 ? (
          <EmptyState
            variant="plain"
            title={gt`No settings threads yet.`}
            detail={gt`Move a thread here from its actions menu.`}
          />
        ) : shown.length === 0 ? (
          <Text className="py-8 text-center text-foreground-muted">
            <T>No settings threads match.</T>
          </Text>
        ) : (
          <SettingsSection separated>
            {shown.map((thread) => (
              <SettingsThreadRow
                key={`${thread.environmentId}:${thread.id}`}
                thread={thread}
                environmentLabel={labels.get(thread.environmentId) ?? null}
                onOpen={() =>
                  openThread({ environmentId: thread.environmentId, threadId: thread.id })
                }
                onLink={() => setLinking(thread)}
                onSave={(settingsThread) => void setThreadSettings(thread, settingsThread)}
              />
            ))}
          </SettingsSection>
        )}
      </ScreenScrollView>
      {linking === null ? null : (
        <LinkSkillSheet
          key={linking.id}
          thread={linking}
          onClose={() => setLinking(null)}
          onPick={(skillName) => void setThreadSettings(linking, { skillName })}
        />
      )}
    </SettingsScreen>
  );
}

function SettingsThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentLabel: string | null;
  readonly onOpen: () => void;
  readonly onLink: () => void;
  readonly onSave: (settingsThread: SettingsThread | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, environmentLabel } = props;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const canListSkills = useEnvironmentScope(thread.environmentId, AuthFilesystemReadScope);
  const skillName = thread.settingsThread?.skillName;
  const rowStatus = resolveThreadListRowStatus(thread);
  const status = threadRowStatusLabel(rowStatus, {
    goalActive: thread.goal?.status === "active",
    unread: rowStatus === "ready" && hasUnseenCompletion(thread),
  });
  const statusLabel = status?.label ? m(status.label) : null;
  const facts = [statusLabel, environmentLabel].filter((fact) => fact !== null);
  const actionsLabel = gt`Actions for ${{ title: thread.title }}`;
  const showActions = () =>
    void Dialog.choose(thread.title, [
      ...(canListSkills ? [{ text: gt`Link skill`, onPress: props.onLink }] : []),
      ...(skillName ? [{ text: gt`Remove skill link`, onPress: () => props.onSave({}) }] : []),
      { text: gt`Return to thread list`, onPress: () => props.onSave(null) },
    ]);
  return (
    <View className="flex-row items-center">
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={[thread.title, skillName, ...facts].filter(Boolean).join(", ")}
        accessibilityActions={canOperate ? [{ name: "actions", label: actionsLabel }] : undefined}
        onAccessibilityAction={canOperate ? showActions : undefined}
        onPress={props.onOpen}
        onLongPress={canOperate ? showActions : undefined}
        className="min-h-18 min-w-0 flex-1 flex-row items-center gap-3 py-3 pl-4 pr-2"
      >
        <View className="size-6 items-center justify-center">
          {status ? (
            <SymbolView
              name={status.icon}
              size={16}
              tintColorClassName={status.iconTintClassName}
              type="monochrome"
            />
          ) : (
            <View className="size-2 rounded-full bg-foreground-tertiary" />
          )}
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text
            textRole="body"
            className="text-foreground"
            numberOfLines={2}
            style={{ writingDirection: "auto" }}
          >
            {thread.title}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
            {facts.map((fact) => `${fact} · `).join("")}
            <RelativeTime timestamp={thread.updatedAt} sentence={updatedAgo} />
          </Text>
          {skillName ? (
            <View className="max-w-full self-start rounded-md bg-subtle px-2 py-0.5">
              <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                {skillName}
              </Text>
            </View>
          ) : null}
        </View>
      </RowPressable>
      {canOperate ? (
        <View className="pr-2">
          <IconButton accessibilityLabel={actionsLabel} icon="ellipsis" onPress={showActions} />
        </View>
      ) : null}
    </View>
  );
}

function LinkSkillSheet(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onPick: (skillName: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const list = useEnvironmentQuery(
    serverEnvironment.skillList({ environmentId: props.thread.environmentId, input: {} }),
  );
  const names = [
    ...new Set(collectSkillRows(list.data?.providers ?? []).map((row) => row.name)),
  ].sort((left, right) => left.localeCompare(right));
  return (
    <Sheet title={gt`Link skill`} open={open} onClose={props.onClose}>
      <SheetFormScrollView>
        {list.data === null && list.error ? <ErrorBanner message={list.error} /> : null}
        <CatalogPicker
          items={names.map((name) => ({ id: name, name }))}
          value={props.thread.settingsThread?.skillName ?? ""}
          onChange={(skill) => {
            props.onPick(skill.id);
            setOpen(false);
          }}
          disabled={list.data === null}
          footer={gt`The skill's settings get a button that opens this thread.`}
          searchLabel={gt`Search skills`}
          placeholder={gt`Search skills`}
          empty={
            list.data === null && !list.error ? (
              <T>Loading skills…</T>
            ) : (
              <T>No skills match that search.</T>
            )
          }
          showAllLabel={(count) => gt`Show all ${{ count }} skills`}
        />
      </SheetFormScrollView>
    </Sheet>
  );
}
