import { isTrashedSkill } from "@t3tools/client-runtime/skill-library";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  collectSkillRows,
  groupSkillRows,
  type SkillGroup,
  type SkillRow,
} from "@t3tools/client-runtime/skill-library";
import { AuthSettingsWriteScope, type EnvironmentId, isManagedSettingPath } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { type SwipeActionSpec, SwipeActions } from "../../ui/SwipeActions.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { Note, SettingsPage, SharedSettingsNote, TextBlock, ToggleRow } from "./controls.tsx";
import { EnvironmentPicker, useSettingsTarget } from "./EnvironmentPicker.tsx";

const IDLE_SKILL_LIST = Atom.make(AsyncResult.initial());
const NO_PERMISSION = Atom.make(false);

/** Beyond this the viewer shows only the start, so one huge file cannot stall the page. */
const MAX_DISPLAY_CHARS = 40_000;

const skillFolder = (path: string) => path.replace(/[/\\]SKILL\.md$/, "");

function useSkillCatalog(environmentId: EnvironmentId | null) {
  const listAtom =
    environmentId === null ? null : serverEnvironment.skillList({ environmentId, input: {} });
  const result: Atom.Type<NonNullable<typeof listAtom>> = useAtomValue(listAtom ?? IDLE_SKILL_LIST);
  const list = AsyncResult.getOrElse(result, () => null);
  const groups = useMemo(
    () => (list === null ? null : groupSkillRows(collectSkillRows(list.providers))),
    [list],
  );
  const error = result._tag === "Failure" ? formatQueryError(result.cause) : null;
  const refetch = () => {
    if (listAtom !== null) appAtomRegistry.refresh(listAtom);
  };
  return { groups, error, refetch };
}

function filterGroups(groups: ReadonlyArray<SkillGroup>, query: string): SkillGroup[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...groups];
  return groups.flatMap((group) => {
    const skills = group.skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(needle) ||
        (skill.description ?? "").toLowerCase().includes(needle),
    );
    return skills.length === 0 ? [] : [{ ...group, skills }];
  });
}

/** Asks first, then removes the skill's folder from the machine. True once it is gone. */
async function deleteSkill(
  environmentId: EnvironmentId,
  skill: { readonly name: string; readonly path: string },
): Promise<boolean> {
  const restore = isTrashedSkill(skill.path);
  const confirmed = await confirmAlert({
    title: restore ? mNow(msg("Restore disabled?")) : mNow(msg`Delete “${{ name: skill.name }}”?`),
    message: restore ? mNow(msg("The skill will stay disabled.")) : mNow(
      msg`Move ${{ folder: skillFolder(skill.path) }} to Trash for all providers that share it. You can restore it here.`,
    ),
    confirmTitle: restore ? mNow(msg("Restore")) : mNow(msg({ context: "verb, confirms deleting a skill" })`Delete`),
    destructive: !restore,
  });
  if (!confirmed) return false;
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.skillDelete, {
    environmentId,
    input: { path: skill.path },
  });
  const error = commandError(result);
  if (error === null) {
    appAtomRegistry.refresh(serverEnvironment.skillList({ environmentId, input: {} }));
    return true;
  }
  void showAlert(mNow(msg("Could not delete skill")), error);
  return false;
}

/** The Skills page: the machine's skills in collapsible groups, and the switch that sends them to agents. */
export function SkillsScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { targets, target } = useSettingsTarget();
  const environmentId = target?.environmentId ?? null;
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canDelete = useAtomValue(
    environmentId === null
      ? NO_PERMISSION
      : serverEnvironment.skillDelete.permissionAtom(environmentId),
  );
  const { groups, error: listError, refetch } = useSkillCatalog(environmentId);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const searching = query.trim() !== "";
  const shown = groups === null ? [] : filterGroups(groups, query);
  const managed =
    target !== null && isManagedSettingPath(target.serverConfig.managedPolicy, "skillsEnabled");

  const setSkillsEnabled = async (value: boolean) => {
    if (environmentId === null) return;
    const error = commandError(
      await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch: { skillsEnabled: value } },
      }),
    );
    if (error !== null) void showAlert(mNow(msg("Could not update settings")), error);
  };
  const toggleGroup = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const openSkill = (skill: SkillRow) => {
    if (environmentId === null) return;
    navigation.push("Skill", {
      environmentId,
      name: skill.name,
      path: skill.path,
      description: skill.description ?? null,
      deletable: skill.deletable,
    });
  };
  const swipeActions = (skill: SkillRow): ReadonlyArray<SwipeActionSpec> => [
    {
      id: "delete",
      title: isTrashedSkill(skill.path) ? m(msg("Restore")) : m(msg({ context: "verb, swipe action that deletes a skill" })`Delete`),
      accessibilityLabel: isTrashedSkill(skill.path) ? m(msg("Restore")) : m(msg`Delete ${{ name: skill.name }}`),
      systemImage: isTrashedSkill(skill.path) ? "arrow.uturn.backward" : "trash",
      tone: "danger",
    },
  ];

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        search={{ placeholder: m(msg("Search skills")), onChange: setQuery }}
      />
      <SettingsPage>
        <EnvironmentPicker key="environments" targets={targets} selected={target} />
        {target === null ? (
          <Note key="no-environment">{m(msg("Select a connected environment."))}</Note>
        ) : (
          <GroupedSection
            key="enabled"
            footer={m(
              msg(
                "When off, T3 skips skills for every agent. Providers may still load their own built-in skills.",
              ),
            )}
          >
            <ToggleRow
              title={m(msg("Send skills to agents"))}
              value={target.serverConfig.settings.skillsEnabled === true}
              disabled={managed || !writable}
              onChange={(value) => void setSkillsEnabled(value)}
            />
          </GroupedSection>
        )}
        <SharedSettingsNote key="shared" />
        {target !== null && listError !== null && groups === null ? (
          <GroupedSection key="error" title={m(msg("Could not load skills"))}>
            <GroupedRow title={listError} tint={theme.danger} />
            <GroupedRow icon="arrow.clockwise" title={m(msg("Try again"))} onPress={refetch} />
          </GroupedSection>
        ) : null}
        {target !== null && shown.length === 0 && (groups !== null || listError === null) ? (
          <Note key="empty">
            {groups === null
              ? m(msg("Loading skills…"))
              : searching
                ? m(msg`No skills match “${{ query: query.trim() }}”.`)
                : m(msg("No skills found."))}
          </Note>
        ) : null}
        {shown.map((group) => {
          const expanded = searching || open.has(group.key);
          return (
            <GroupedSection key={`group:${group.key}`}>
              <GroupedRow
                key="header"
                title={group.key === "" ? m(msg("Other")) : group.label}
                detail={String(group.skills.length)}
                accessory={
                  <Icon
                    name={expanded ? "chevron.down" : "chevron.right"}
                    size={14}
                    color={theme.chevron}
                  />
                }
                onPress={() => toggleGroup(group.key)}
              />
              {expanded
                ? group.skills.map((skill) => {
                    const row = (
                      <GroupedRow
                        key={skill.name}
                        icon="doc.text"
                        title={skill.name}
                        {...(skill.description === undefined || skill.description === ""
                          ? {}
                          : { subtitle: skill.description })}
                        chevron
                        onPress={() => openSkill(skill)}
                      />
                    );
                    if (!skill.deletable || !canDelete || environmentId === null) return row;
                    return (
                      <SwipeActions
                        key={skill.name}
                        actions={swipeActions(skill)}
                        resetKey={skill.path}
                        background={theme.groupedCard}
                        onAction={() => deleteSkill(environmentId, skill)}
                      >
                        {row}
                      </SwipeActions>
                    );
                  })
                : null}
            </GroupedSection>
          );
        })}
      </SettingsPage>
    </View>
  );
}

/** One skill: its SKILL.md, the files beside it, and Delete when the server allows removing it. */
export function SkillScreen() {
  const theme = useTheme();
  const m = useMessages();
  const typography = useAppearanceTypography();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId, name, path, description, deletable } = useRoute()
    .params as SettingsRoutes["Skill"];
  const [file, setFile] = useState<string | null>(null);
  const canDelete = useAtomValue(serverEnvironment.skillDelete.permissionAtom(environmentId));
  const result = useAtomValue(
    serverEnvironment.skillRead({
      environmentId,
      input: file === null ? { path } : { path, file },
    }),
  );
  const read = AsyncResult.getOrElse(result, () => null);
  const shownContent =
    read === null || read.binary
      ? ""
      : read.content.length > MAX_DISPLAY_CHARS
        ? read.content.slice(0, MAX_DISPLAY_CHARS)
        : read.content;
  const cutShort = read !== null && (read.truncated || read.content.length > MAX_DISPLAY_CHARS);
  const mono = typography.monoFont ? { font: typography.monoFont } : {};

  return (
    <SettingsPage>
      <View key="summary" layout={{ gap: 6, paddingLeft: 4, paddingRight: 4 }}>
        <Text fontSize={22} fontWeight="bold" color={theme.foreground} numberOfLines={0}>
          {name}
        </Text>
        {description === null || description === "" ? null : (
          <Text fontSize={15} color={theme.secondary} numberOfLines={0}>
            {description}
          </Text>
        )}
        <Text fontSize={12} color={theme.muted} numberOfLines={0} {...mono}>
          {path}
        </Text>
      </View>
      {deletable && canDelete ? (
        <Button
          key="delete"
          label={isTrashedSkill(path) ? m(msg("Restore")) : m(msg("Delete skill"))}
          icon="trash"
          tone="danger"
          onPress={() =>
            void deleteSkill(environmentId, { name, path }).then((deleted) => {
              if (deleted) navigation.goBack();
            })
          }
        />
      ) : null}
      <GroupedSection key="content" title={read?.file ?? file ?? "SKILL.md"}>
        {result._tag === "Failure" ? (
          <TextBlock
            key="error"
            title={m(msg("Could not read this file"))}
            lines={[formatQueryError(result.cause, m)]}
            tone="danger"
          />
        ) : read === null ? (
          <TextBlock key="loading" lines={[m(msg("Loading…"))]} />
        ) : read.binary ? (
          <TextBlock key="binary" lines={[m(msg("This file is not text, so it cannot be shown."))]} />
        ) : (
          <View key="text" layout={{ padding: 16 }}>
            <Text
              fontSize={13}
              lineHeight={19}
              color={theme.foreground}
              numberOfLines={0}
              {...mono}
            >
              {shownContent === "" ? m(msg("This file is empty.")) : shownContent}
            </Text>
          </View>
        )}
      </GroupedSection>
      {cutShort ? (
        <Note key="truncated">{m(msg("Only the start of this large file is shown."))}</Note>
      ) : null}
      {read === null || read.files.length === 0 ? null : (
        <GroupedSection key="files" title={m(msg({ context: "skill folder contents" })`Files`)}>
          {read.files.map((entry) => (
            <GroupedRow
              key={entry.path}
              icon="doc.text"
              title={entry.path}
              detail={formatBytes(entry.bytes)}
              selected={entry.path === read.file}
              onPress={() => setFile(entry.path)}
            />
          ))}
        </GroupedSection>
      )}
    </SettingsPage>
  );
}
