import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { updatedAgo } from "@t3tools/client-runtime/relative-time";
import { collectSkillRows, linkedSkillRow } from "@t3tools/client-runtime/skill-library";
import {
  hasSettingsThreadFeatureMetadata,
  normalizeSettingsThread,
  searchSettingsThreads,
  settingsThreadDisplayTitle,
} from "@t3tools/client-runtime/state/settings-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  SETTINGS_THREAD_PAGE_IDS,
  type SettingsThread,
  type SettingsThreadPageId,
} from "@t3tools/contracts/orchestrationV2";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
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
import { ListInputRow } from "../../components/ui/ListInputRow";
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
import type { SettingsPageTarget } from "./components/settings-page-targets";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { pushSettingsPage } from "./settings-navigation";

const NONE_OPTION_ID = "__none__";

const MOBILE_SETTINGS_PAGE_TARGETS: Readonly<
  Record<
    SettingsThreadPageId,
    { readonly target: SettingsPageTarget; readonly label: string | Msg }
  >
> = {
  general: { target: "SettingsOrganization", label: msg("General") },
  appearance: { target: "SettingsAppearance", label: msg("Appearance") },
  "thread-rows": { target: "SettingsThreadRows", label: msg("Thread rows") },
  chat: { target: "SettingsFollowUp", label: msg("Chat") },
  voice: { target: "SettingsVoice", label: msg("Dictation") },
  "gemini-live": { target: "SettingsGeminiLive", label: msg("Live voice") },
  providers: { target: "SettingsProviderAccounts", label: msg("Providers") },
  threads: { target: "SettingsThreads", label: msg("Threads") },
  "scheduled-tasks": { target: "SettingsScheduledTasks", label: msg("Scheduled tasks") },
  tools: { target: "SettingsTools", label: msg("Tools") },
  skills: { target: "SettingsSkills", label: msg("Skills") },
  "api-keys": { target: "SettingsApiKeys", label: msg("API keys") },
  "decision-engine": { target: "SettingsDecisionEngine", label: msg("Decision Engine") },
  "magic-composer": { target: "SettingsMagicComposer", label: msg("Magic Composer") },
  beads: { target: "SettingsBeads", label: msg("Beads") },
  memory: { target: "SettingsMemory", label: msg("Memory") },
  "stall-watchdog": { target: "SettingsStallWatchdog", label: msg("Stall watchdog") },
  hooks: { target: "SettingsHooks", label: msg("Hooks") },
  mcp: { target: "SettingsMcpServers", label: msg("MCP servers") },
  openwa: { target: "SettingsOpenWa", label: "OpenWA" },
  projects: { target: "SettingsProjectOverview", label: msg("Projects") },
  "source-control": {
    target: "SettingsEnvironmentSourceControl",
    label: msg("Source control & issues"),
  },
  worktrees: { target: "SettingsWorktrees", label: msg("Worktrees") },
  connections: { target: "SettingsEnvironments", label: msg("Environments") },
  access: { target: "SettingsAccess", label: msg("Sharing & access") },
  maintenance: { target: "SettingsEnvironmentMaintenance", label: msg("Maintenance") },
  labs: { target: "SettingsLabs", label: msg("Labs") },
};

/** The conversations kept out of the thread lists. `SettingsThreads` holds thread preferences. */
export function SettingsThreadHubRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu({ projects: false });
  const { selectedIds } = useSettingsEnvironmentFilter();
  const { environments } = useEnvironments();
  const allThreads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const openThread = useOpenThread();
  const { setThreadSettings } = useThreadListActions();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<EnvironmentThreadShell | null>(null);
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
  const shown = searchSettingsThreads(
    threads,
    query,
    (id) => labels.get(id) ?? null,
    (page) => m(MOBILE_SETTINGS_PAGE_TARGETS[page].label),
  );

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
                onOpenThread={() =>
                  openThread({ environmentId: thread.environmentId, threadId: thread.id })
                }
                onEdit={() => setEditing(thread)}
                onSave={(settingsThread) => void setThreadSettings(thread, settingsThread)}
              />
            ))}
          </SettingsSection>
        )}
      </ScreenScrollView>
      {editing === null ? null : (
        <EditFeatureSheet
          key={`${editing.environmentId}:${editing.id}`}
          thread={editing}
          onClose={() => setEditing(null)}
          onSave={(settingsThread) => void setThreadSettings(editing, settingsThread)}
        />
      )}
    </SettingsScreen>
  );
}

function SettingsThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentLabel: string | null;
  readonly onOpenThread: () => void;
  readonly onEdit: () => void;
  readonly onSave: (settingsThread: SettingsThread | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { thread, environmentLabel } = props;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const canListSkills = useEnvironmentScope(thread.environmentId, AuthFilesystemReadScope);
  const settingsPage = thread.settingsThread?.settingsPage;
  const skillName = thread.settingsThread?.skillName;
  const skillList = useEnvironmentQuery(
    skillName && !settingsPage && canListSkills
      ? serverEnvironment.skillList({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  const displayTitle = settingsThreadDisplayTitle(thread);
  const pageLabel = settingsPage ? m(MOBILE_SETTINGS_PAGE_TARGETS[settingsPage].label) : null;
  const hasMetadata = hasSettingsThreadFeatureMetadata(thread.settingsThread);
  const badges = [
    pageLabel && pageLabel !== displayTitle ? pageLabel : null,
    skillName && skillName !== displayTitle && skillName !== pageLabel ? skillName : null,
  ].filter((badge): badge is string => badge !== null);
  const rowStatus = resolveThreadListRowStatus(thread);
  const status = threadRowStatusLabel(rowStatus, {
    goalActive: thread.goal?.status === "active",
    unread: rowStatus === "ready" && hasUnseenCompletion(thread),
  });
  const statusLabel = status?.label ? m(status.label) : null;
  const facts = [statusLabel, environmentLabel].filter((fact) => fact !== null);
  const actionsLabel = gt`Actions for ${{ title: displayTitle }}`;
  const skill = skillName
    ? linkedSkillRow(collectSkillRows(skillList.data?.providers ?? []), skillName)
    : undefined;
  const open = () => {
    if (settingsPage) {
      pushSettingsPage(navigation, MOBILE_SETTINGS_PAGE_TARGETS[settingsPage].target);
    } else if (skill) {
      pushSettingsPage(navigation, "SettingsSkillDetail", {
        environmentId: thread.environmentId,
        ...(environmentLabel ? { environmentLabel } : {}),
        path: skill.path,
        name: skill.name,
        threadId: thread.id,
      });
    } else if (skillName) {
      // Still loading, or gone: the skills page shows which, searched for this one.
      pushSettingsPage(navigation, "SettingsSkills", {
        skill: skillName,
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
    } else {
      props.onOpenThread();
    }
  };
  const showActions = () =>
    void Dialog.choose(displayTitle, [
      { text: gt`Edit feature`, onPress: props.onEdit },
      { text: gt`Open thread`, onPress: props.onOpenThread },
      ...(hasMetadata ? [{ text: gt`Clear feature link`, onPress: () => props.onSave({}) }] : []),
      { text: gt`Return to thread list`, onPress: () => props.onSave(null) },
    ]);
  return (
    <View className="flex-row items-center">
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={[displayTitle, ...badges, ...facts].join(", ")}
        accessibilityActions={canOperate ? [{ name: "actions", label: actionsLabel }] : undefined}
        onAccessibilityAction={canOperate ? showActions : undefined}
        onPress={open}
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
            {displayTitle}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
            {facts.map((fact) => `${fact} · `).join("")}
            <RelativeTime timestamp={thread.updatedAt} sentence={updatedAgo} />
          </Text>
          {badges.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              {badges.map((badge) => (
                <View key={badge} className="max-w-full rounded-md bg-subtle px-2 py-0.5">
                  <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                    {badge}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
        <SymbolView
          name="chevron.right"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </RowPressable>
      <View className="flex-row items-center gap-1 pr-2">
        <IconButton
          variant="tonal"
          icon="gearshape"
          accessibilityLabel={gt`Open settings thread: ${{ title: thread.title }}`}
          onPress={props.onOpenThread}
        />
        {canOperate ? (
          <IconButton accessibilityLabel={actionsLabel} icon="ellipsis" onPress={showActions} />
        ) : null}
      </View>
    </View>
  );
}

function EditFeatureSheet(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onSave: (settingsThread: SettingsThread) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canListSkills = useEnvironmentScope(props.thread.environmentId, AuthFilesystemReadScope);
  const [open, setOpen] = useState(true);
  const [featureName, setFeatureName] = useState(props.thread.settingsThread?.featureName ?? "");
  const [settingsPage, setSettingsPage] = useState<string>(
    props.thread.settingsThread?.settingsPage ?? NONE_OPTION_ID,
  );
  const [skillName, setSkillName] = useState<string>(
    props.thread.settingsThread?.skillName ?? NONE_OPTION_ID,
  );
  const list = useEnvironmentQuery(
    canListSkills
      ? serverEnvironment.skillList({
          environmentId: props.thread.environmentId,
          input: { threadId: props.thread.id },
        })
      : null,
  );
  const names = [
    ...new Set(collectSkillRows(list.data?.providers ?? []).map((row) => row.name)),
  ].sort((left, right) => left.localeCompare(right));
  const pageItems = [
    { id: NONE_OPTION_ID, name: gt`None` },
    ...SETTINGS_THREAD_PAGE_IDS.map((id) => ({
      id,
      name: m(MOBILE_SETTINGS_PAGE_TARGETS[id].label),
    })),
  ];
  const skillItems = [
    { id: NONE_OPTION_ID, name: gt`None` },
    ...names.map((name) => ({ id: name, name })),
  ];
  const save = () => {
    props.onSave(
      normalizeSettingsThread({
        featureName,
        settingsPage: settingsPage === NONE_OPTION_ID ? "" : (settingsPage as SettingsThreadPageId),
        skillName: skillName === NONE_OPTION_ID ? "" : skillName,
      }),
    );
    setOpen(false);
  };
  return (
    <Sheet
      title={gt`Edit feature`}
      open={open}
      onClose={props.onClose}
      confirm={{ label: gt`Save`, onPress: save }}
      fullHeight
    >
      <SheetFormScrollView>
        <SettingsSection>
          <ListInputRow
            label={gt`Feature`}
            value={featureName}
            onChangeText={setFeatureName}
            placeholder={props.thread.title}
          />
        </SettingsSection>
        <CatalogPicker
          title={gt`Settings page`}
          items={pageItems}
          value={settingsPage}
          onChange={(entry) => setSettingsPage(entry.id)}
          describe={() => undefined}
          searchLabel={gt`Search settings pages`}
          placeholder={gt`Search settings pages`}
          empty={<T>No settings pages match that search.</T>}
          showAllLabel={(count) => gt`Show all ${{ count }} settings pages`}
        />
        {canListSkills ? (
          <>
            {list.data === null && list.error ? <ErrorBanner message={list.error} /> : null}
            <CatalogPicker
              title={gt`Skill`}
              items={skillItems}
              value={skillName}
              onChange={(entry) => setSkillName(entry.id)}
              disabled={list.data === null && list.error === null}
              describe={() => undefined}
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
          </>
        ) : null}
      </SheetFormScrollView>
    </Sheet>
  );
}
