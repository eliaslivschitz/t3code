import { useAtomValue } from "@effect/atom-react";
import { isTrashedSkill } from "@t3tools/client-runtime/skill-library";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { collectSkillRows } from "@t3tools/client-runtime/skill-library";
import { settingsThreadForSkill } from "@t3tools/client-runtime/state/settings-threads";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { skillFolder } from "./settings-skills.logic";
import { useConfirmSkillDelete } from "./useConfirmSkillDelete";

/** Longer files render this much first, so a 256 KB skill doesn't lay out as one huge text. */
const PREVIEW_CHARS = 20_000;
const ROOT_FILE = "SKILL.md";

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

export function SettingsSkillDetailRouteScreen({
  route,
}: StaticScreenProps<{
  environmentId: EnvironmentId;
  environmentLabel?: string;
  path: string;
  name: string;
  /** The settings thread this was opened from; projects can hold different skills of one name. */
  threadId?: ThreadId;
}>) {
  const { environmentId, path, name, threadId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const confirmDelete = useConfirmSkillDelete();
  const canDelete = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const settingsThreads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const settingsThread = settingsThreadForSkill(settingsThreads, environmentId, name, threadId);
  const skillList = useEnvironmentQuery(
    serverEnvironment.skillList({
      environmentId,
      input: settingsThread === null ? {} : { threadId: settingsThread.id },
    }),
  );
  const skill = collectSkillRows(skillList.data?.providers ?? []).find((row) => row.path === path);
  const openThread = useOpenThread();
  const [file, setFile] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // The folder listing comes with the SKILL.md read, which stays cached while another file shows.
  const rootQuery = useEnvironmentQuery(
    serverEnvironment.skillRead({ environmentId, input: { path } }),
  );
  const fileQuery = useEnvironmentQuery(
    file === null ? null : serverEnvironment.skillRead({ environmentId, input: { path, file } }),
  );
  const query = file === null ? rootQuery : fileQuery;
  const data = query.data;
  const files = rootQuery.data?.files ?? [];
  const content = data?.content ?? "";
  const clipped = !showAll && content.length > PREVIEW_CHARS;

  const selectFile = (next: string) => {
    setFile(next === ROOT_FILE ? null : next);
    setShowAll(false);
  };

  return (
    <SettingsScreen title={name}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="gap-2 px-1">
          {skill?.description ? (
            <Text textRole="body" className="text-foreground">
              {skill.description}
            </Text>
          ) : null}
          <Text selectable textRole="footnote" className="font-mono text-foreground-muted">
            {skillFolder(path)}
          </Text>
        </View>

        {settingsThread ? (
          <SettingsSection>
            <ListRow
              icon="quote.bubble"
              label={gt`Open settings thread`}
              description={settingsThread.title}
              onPress={() => openThread({ environmentId, threadId: settingsThread.id })}
            />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={data?.file ?? file ?? ROOT_FILE}
          footer={
            data?.binary
              ? gt`This file isn't text, so it can't be shown here.`
              : data?.truncated
                ? gt`This file is large, so only its start is shown.`
                : undefined
          }
        >
          <View className="p-4">
            {query.error ? (
              <View className="gap-3">
                <ErrorBanner message={query.error} />
                <View className="self-start">
                  <Button tone="secondary" label={gt`Try again`} onPress={query.refresh} />
                </View>
              </View>
            ) : data === null ? (
              <Text className="text-foreground-muted">
                <T>Loading…</T>
              </Text>
            ) : data.binary ? null : content.length === 0 ? (
              <Text className="text-foreground-muted">
                <T>This file is empty.</T>
              </Text>
            ) : (
              <View className="gap-3">
                <Text selectable className="font-mono text-sm leading-normal text-foreground">
                  {clipped ? content.slice(0, PREVIEW_CHARS) : content}
                </Text>
                {clipped ? (
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Show all`}
                    onPress={() => setShowAll(true)}
                  />
                ) : null}
              </View>
            )}
          </View>
        </SettingsSection>

        {files.length > 1 ? (
          <SettingsSection title={gt`Files`}>
            {files.map((entry, index) => (
              <View
                key={entry.path}
                className={index > 0 ? "border-t border-border-subtle" : undefined}
              >
                <ListRow
                  label={entry.path}
                  detail={formatBytes(entry.bytes)}
                  selected={entry.path === (file ?? ROOT_FILE)}
                  onPress={() => selectFile(entry.path)}
                />
              </View>
            ))}
          </SettingsSection>
        ) : null}

        {skill?.deletable && canDelete ? (
          <SettingsSection>
            <ListActionRow
              icon="trash"
              tone="danger"
              label={isTrashedSkill(path) ? gt`Restore` : gt`Delete…`}
              onPress={() =>
                confirmDelete({
                  environmentId,
                  skill: { name, path },
                  onDeleted: () => navigation.goBack(),
                })
              }
            />
          </SettingsSection>
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
