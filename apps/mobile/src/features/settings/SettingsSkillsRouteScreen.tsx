import {
  isTrashedSkill,
  type SkillOriginKind,
  type SkillSource,
} from "@t3tools/client-runtime/skill-library";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthFilesystemWriteScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { settingsThreadForSkill } from "@t3tools/client-runtime/state/settings-threads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react-native";
import { use, useMemo, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { RowPressable } from "../../components/ui/RowPressable";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import * as Dialog from "../../components/ui/Dialog";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import {
  buildSkillListItems,
  readLinkedSkill,
  type LinkedSkill,
  type SkillListItem,
} from "./settings-skills.logic";
import { useConfirmSkillDelete } from "./useConfirmSkillDelete";

/** A linked settings thread's machine also lists the skills kept in that thread's project. */
const skillListTarget = (environmentId: EnvironmentId, linked: LinkedSkill | undefined) => ({
  environmentId,
  input:
    linked?.threadId !== undefined && linked.environmentId === environmentId
      ? { threadId: linked.threadId }
      : {},
});

function EnvironmentSkillsHeader(props: {
  readonly target: SettingsTarget;
  readonly canWrite: boolean;
  readonly canConsolidate: boolean;
  readonly onConsolidated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props.target;
  const settings = props.target.serverConfig.settings;
  const locked = isManagedSettingPath(props.target.serverConfig.managedPolicy, "skillsEnabled");
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const consolidate = useAtomCommand(serverEnvironment.skillConsolidate, {
    reportFailure: false,
    reportDefect: false,
  });
  const [consolidating, setConsolidating] = useState(false);

  const runConsolidate = () => {
    setConsolidating(true);
    void consolidate({ environmentId, input: {} })
      .then((result) => {
        if (result._tag === "Success") {
          props.onConsolidated();
          Dialog.alert(
            gt`Personal skills consolidated`,
            result.value.conflicts.length > 0
              ? gt`Moved ${{ moved: result.value.moved }}, linked ${{ linked: result.value.linked }}, kept ${{ conflicts: result.value.conflicts.length }} differing copies untouched.`
              : gt`Moved ${{ moved: result.value.moved }} and linked ${{ linked: result.value.linked }} into the central library.`,
          );
          return;
        }
        Dialog.alert(
          gt`Could not consolidate skills`,
          formatEnvironmentQueryError(result.cause, messages),
        );
      })
      .finally(() => setConsolidating(false));
  };

  return (
    <View className="px-5 pb-2 pt-4">
      <SettingsSection
        title={props.target.label}
        footer={gt`Primary machines sync personal skills two-way with each other. Secondary machines pull from the primaries.`}
      >
        <SettingsSwitchRow
          icon="wand.and.stars"
          label={gt`Send skills to agents`}
          subtitle={locked ? gt`Managed by your organization.` : undefined}
          value={settings.skillsEnabled}
          disabled={!props.canWrite || locked}
          onValueChange={(skillsEnabled) =>
            void update({ environmentId, input: { patch: { skillsEnabled } } })
          }
        />
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            icon="arrow.triangle.2.circlepath"
            label={gt`Primary sync source`}
            value={settings.skillLibrarySyncRole === "primary"}
            disabled={!props.canWrite}
            onValueChange={(isPrimary) =>
              void update({
                environmentId,
                input: {
                  patch: { skillLibrarySyncRole: isPrimary ? "primary" : "secondary" },
                },
              })
            }
          />
        </View>
        {props.canConsolidate ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="folder"
              label={consolidating ? gt`Consolidating…` : gt`Consolidate personal skills`}
              onPress={runConsolidate}
              disabled={consolidating}
            />
          </View>
        ) : null}
      </SettingsSection>
    </View>
  );
}

function GroupHeader(props: {
  readonly item: Extract<SkillListItem, { kind: "group" }>;
  readonly onPress: () => void;
}) {
  const { item } = props;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={`${item.label}, ${item.count}`}
      accessibilityState={{ expanded: item.expanded }}
      onPress={props.onPress}
      className="mx-5 mt-2 min-h-12 flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-3"
    >
      <Text textRole="body" className="min-w-0 flex-1 font-t3-medium text-foreground">
        {item.label}
      </Text>
      <Text textRole="footnote" className="text-foreground-muted">
        {item.count}
      </Text>
      <SymbolView
        name={item.expanded ? "chevron.up" : "chevron.down"}
        size={16}
        tintColorClassName="accent-chevron"
        type="monochrome"
        weight="semibold"
      />
    </RowPressable>
  );
}

function SkillRowView(props: {
  readonly item: Extract<SkillListItem, { kind: "skill" }>;
  readonly canDelete: boolean;
  readonly onOpen: () => void;
  readonly onDelete: () => void;
  readonly onOpenSettingsThread: (() => void) | null;
}) {
  const gt = useGT();
  const { row } = props.item;
  const originLabel = (origin: SkillOriginKind) => {
    switch (origin) {
      case "central":
        return gt`Central`;
      case "project":
        return gt`Project`;
      case "agent":
        return gt`Agent`;
      case "local":
        return gt`Local`;
    }
  };
  const deletable = row.deletable && props.canDelete;
  const { onOpenSettingsThread } = props;
  const accessibilityActions = [
    ...(onOpenSettingsThread ? [{ name: "settings-thread", label: gt`Open settings thread` }] : []),
    ...(deletable
      ? [{ name: "delete", label: isTrashedSkill(row.path) ? gt`Restore` : gt`Delete` }]
      : []),
  ];
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[row.name, row.description].filter(Boolean).join(", ")}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "settings-thread") onOpenSettingsThread?.();
        else if (nativeEvent.actionName === "delete" && deletable) props.onDelete();
      }}
      onPress={props.onOpen}
      onLongPress={deletable ? props.onDelete : undefined}
      className="ml-9 mr-5 min-h-14 flex-row items-center gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
    >
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center gap-2">
          <Text textRole="body" className="min-w-0 shrink text-foreground" numberOfLines={1}>
            {row.name}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {originLabel(row.origin)}
          </Text>
        </View>
        {row.description ? (
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
            {row.description}
          </Text>
        ) : null}
      </View>
      {onOpenSettingsThread ? (
        <IconButton
          accessibilityLabel={gt`Open settings thread`}
          icon="quote.bubble"
          onPress={onOpenSettingsThread}
        />
      ) : null}
      <SymbolView
        name="chevron.right"
        size={16}
        tintColorClassName="accent-chevron"
        type="monochrome"
        weight="semibold"
      />
    </RowPressable>
  );
}

/** `route.params` come with a settings thread whose skill the caller could not open directly. */
export function SettingsSkillsRouteScreen({
  route,
}: StaticScreenProps<
  | { readonly skill: string; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | undefined
>) {
  const params = route.params;
  // Part of the list atom's identity below, so it must not change between renders.
  const linked = useMemo(() => readLinkedSkill(params), [params]);
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const movableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthFilesystemWriteScope);
  const registry = use(RegistryContext);
  const messages = useMessages();
  const skillResults = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) => {
          const byEnvironment = new Map<
            EnvironmentId,
            AsyncResult.AsyncResult<{ readonly providers: ReadonlyArray<SkillSource> }, unknown>
          >();
          for (const { environmentId } of selectedTargets) {
            byEnvironment.set(
              environmentId,
              get(serverEnvironment.skillList(skillListTarget(environmentId, linked))),
            );
          }
          return byEnvironment;
        }),
      [selectedTargets, linked],
    ),
  );
  const retry = (environmentId: EnvironmentId) =>
    registry.refresh(serverEnvironment.skillList(skillListTarget(environmentId, linked)));
  const confirmDelete = useConfirmSkillDelete();
  const settingsThreads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const openThread = useOpenThread();
  const [query, setQuery] = useState(linked?.skill ?? "");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`Search skills`,
    accessibilityLabel: gt`Search skills`,
    clearAccessibilityLabel: gt`Clear skill search`,
  };
  const searchInset = useSearchToolbarInset(search);

  const searching = query.trim().length > 0;
  const otherLabel = gt`Other`;
  const loadingText = gt`Loading skills…`;
  const items: SkillListItem[] = selectedTargets.flatMap((target) => {
    const result = skillResults.get(target.environmentId);
    const header = {
      kind: "environment" as const,
      key: `environment:${target.environmentId}`,
      environmentId: target.environmentId,
    };
    if (result === undefined || result._tag === "Initial") {
      return [
        header,
        { kind: "empty" as const, key: `empty:${target.environmentId}`, text: loadingText },
      ];
    }
    if (result._tag === "Failure") {
      return [
        header,
        {
          kind: "error" as const,
          key: `error:${target.environmentId}`,
          environmentId: target.environmentId,
          text: formatEnvironmentQueryError(result.cause, messages),
        },
      ];
    }
    const skills = buildSkillListItems({
      environmentId: target.environmentId,
      providers: result.value.providers,
      query,
      expanded,
      otherLabel,
    });
    return [
      header,
      ...skills,
      ...(skills.length === 0
        ? [
            {
              kind: "empty" as const,
              key: `empty:${target.environmentId}`,
              text: searching ? gt`No skills match that search.` : gt`No skills installed.`,
            },
          ]
        : []),
    ];
  });

  const toggleGroup = (groupKey: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(groupKey)) next.add(groupKey);
      return next;
    });

  const renderItem = ({ item }: { readonly item: SkillListItem }) => {
    switch (item.kind) {
      case "environment": {
        const target = selectedTargets.find((entry) => entry.environmentId === item.environmentId);
        return target === undefined ? null : (
          <EnvironmentSkillsHeader
            target={target}
            canWrite={writableEnvironments.has(target.environmentId)}
            canConsolidate={movableEnvironments.has(target.environmentId)}
            onConsolidated={() => retry(target.environmentId)}
          />
        );
      }
      case "error":
        return (
          <View className="gap-3 px-5 py-4">
            <ErrorBanner message={item.text} />
            <View className="self-start">
              <Button
                tone="secondary"
                label={gt`Try again`}
                onPress={() => retry(item.environmentId)}
              />
            </View>
          </View>
        );
      case "empty":
        return <Text className="px-6 py-4 text-center text-foreground-muted">{item.text}</Text>;
      case "group":
        return <GroupHeader item={item} onPress={() => toggleGroup(item.groupKey)} />;
      case "skill": {
        const settingsThread = settingsThreadForSkill(
          settingsThreads,
          item.environmentId,
          item.row.name,
          linked?.threadId,
        );
        return (
          <SkillRowView
            item={item}
            onOpenSettingsThread={
              settingsThread &&
              (() =>
                openThread({
                  environmentId: settingsThread.environmentId,
                  threadId: settingsThread.id,
                }))
            }
            canDelete={movableEnvironments.has(item.environmentId)}
            onOpen={() =>
              navigation.navigate("SettingsSkillDetail", {
                environmentId: item.environmentId,
                environmentLabel: selectedTargets.find(
                  (entry) => entry.environmentId === item.environmentId,
                )?.label,
                path: item.row.path,
                name: item.row.name,
                ...(settingsThread === null ? {} : { threadId: settingsThread.id }),
              })
            }
            onDelete={() => confirmDelete({ environmentId: item.environmentId, skill: item.row })}
          />
        );
      }
    }
  };

  return (
    <SettingsScreen title={gt`Skills`} menus={[environmentMenu]} search={search}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        className="flex-1"
        contentContainerStyle={{
          paddingBottom:
            searchInset + (Platform.OS === "ios" ? 18 : Math.max(insets.bottom, 18) + 18),
        }}
        contentInsetAdjustmentBehavior="automatic"
        data={items}
        extraData={settingsThreads}
        estimatedItemSize={72}
        getItemType={(item) => item.kind}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.key}
        ListHeaderComponent={
          <View className="px-5 pt-2">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>
                Personal skills sync between primary machines and pull to secondary ones. Project,
                agent, and local-only skills stay where they live.
              </T>
            </Text>
          </View>
        }
        ListEmptyComponent={
          <View className="items-center px-6 py-12">
            <Text className="text-center text-base text-foreground-muted">
              <T>Select a connected environment.</T>
            </Text>
          </View>
        }
        renderItem={renderItem}
        showsVerticalScrollIndicator={false}
      />
    </SettingsScreen>
  );
}
