import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  API_KEY_SERVICES,
  apiKeyForm,
  type ApiKeyMachine,
  apiKeyName,
  apiKeyNeedsAttention,
  apiKeyServiceUses,
  apiKeySummary,
  createApiKeyMachinesAtom,
  otherApiKeyNames,
  writeApiKey,
} from "@t3tools/client-runtime/api-keys";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ApiKeyTarget } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, promptSecrets, showAlert } from "../../ui/uikit.ts";
import { ActionRow, Note, SettingsPage } from "./controls.tsx";
import { useSettingsEnvironmentMenu, useSettingsScopeFilter } from "./EnvironmentPicker.tsx";

export const API_KEYS_TITLE = msg("API keys");

const apiKeyMachinesAtom = createApiKeyMachinesAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  check: (environmentId) => serverEnvironment.apiKeyStates({ environmentId, input: {} }),
});

async function writeKey(
  title: string,
  machines: ReadonlyArray<ApiKeyMachine>,
  target: ApiKeyTarget,
  key: string | null,
) {
  const problem = await writeApiKey(
    machines,
    target,
    key,
    (value) =>
      runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, value, {
        // A failure's cause can hold what was typed, so it is shown here and not logged.
        reportFailure: false,
        reportDefect: false,
      }),
    mNow,
  );
  if (problem !== null) alert(title, problem);
}

/** Null `target` adds a key under a name typed here. The key is never held in React state. */
async function editKey(machines: ReadonlyArray<ApiKeyMachine>, target: ApiKeyTarget | null) {
  const empty = apiKeyForm(machines, { target, name: "", key: "" }, mNow);
  if (target !== null && empty.remove.machines.length > 0) {
    const choice = await showAlert(apiKeyName(target), "", [
      { title: mNow(msg("Cancel")), style: "cancel" },
      { title: mNow(msg("Replace key")) },
      { title: mNow(msg("Remove key")), style: "destructive" },
    ]);
    if (choice === 2) {
      const confirmed = await confirmAlert({
        title: empty.removeTitle,
        message: empty.remove.notes.join("\n"),
        confirmTitle: mNow(msg("Remove key")),
        destructive: true,
      });
      if (confirmed) await writeKey(empty.removeTitle, empty.remove.machines, target, null);
    }
    if (choice !== 1) return;
  }
  const keyField = {
    label: mNow(msg("API key")),
    placeholder: mNow(msg("Paste the key")),
    secure: true,
  };
  const typed = await promptSecrets({
    title: empty.title,
    message: empty.save.notes.join("\n"),
    fields:
      target === null
        ? [
            {
              label: mNow(msg("Name")),
              placeholder: mNow(msg("What the key is for")),
              secure: false,
            },
            keyField,
          ]
        : [keyField],
    confirmText: mNow(msg("Save")),
  });
  if (typed === undefined) return;
  const key = typed.at(-1) ?? "";
  const name = target === null ? (typed[0] ?? "") : "";
  const form = apiKeyForm(machines, { target, name, key }, mNow);
  if (form.target === null || !form.canSave) {
    // With a name and a key, only a secret provider or a lock on every machine is in the way.
    const reason = form.problem ?? (key.trim() === "" ? null : form.save.notes.join("\n"));
    if (reason !== null) alert(form.title, reason);
    return;
  }
  if (target === null && form.remove.machines.length > 0) {
    const confirmed = await confirmAlert({
      title: form.title,
      message: form.save.notes.join("\n"),
      confirmTitle: mNow(msg("Replace key")),
    });
    if (!confirmed) return;
  }
  await writeKey(form.title, form.save.machines, form.target, key);
}

/** apps/mobile's Settings → API keys. */
export function ApiKeysScreen() {
  const m = useMessages();
  const theme = useTheme();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedIds, selectedProjectKey, projectGroups } = useSettingsScopeFilter();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const members = projectGroups.find(({ key }) => key === selectedProjectKey)?.members ?? [];
  const machinesAtom = apiKeyMachinesAtom(
    [...presentations.keys()].filter(
      (id) =>
        (selectedIds === null || selectedIds.has(id)) &&
        (selectedProjectKey === null ||
          members.some(({ project }) => project.environmentId === id)),
    ),
  );
  const machines = useAtomValue(machinesAtom);
  const recheck = useAtomRefresh(machinesAtom);
  const edit = (target: ApiKeyTarget | null) => void editKey(machines, target).then(recheck);
  const adding = apiKeyForm(machines, { target: null, name: "", key: "" }, m);

  const row = (target: ApiKeyTarget, uses?: string) => {
    const name = apiKeyName(target);
    const form = apiKeyForm(machines, { target, name: "", key: "" }, m);
    return (
      <Pressable
        key={name}
        disabled={form.save.machines.length === 0}
        onPress={() => edit(target)}
        layout={{
          gap: 2,
          minHeight: 48,
          justifyContent: "center",
          paddingLeft: 18,
          paddingRight: 18,
          paddingTop: 10,
          paddingBottom: 10,
        }}
      >
        <Text fontSize={17} color={theme.foreground} numberOfLines={0}>
          {name}
        </Text>
        {uses === undefined ? null : (
          <Text fontSize={14} color={theme.muted} numberOfLines={0}>
            {uses}
          </Text>
        )}
        <Text
          fontSize={14}
          color={apiKeyNeedsAttention(machines, target) ? theme.danger : theme.foreground}
          numberOfLines={0}
        >
          {apiKeySummary(machines, target, m)}
        </Text>
      </Pressable>
    );
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(API_KEYS_TITLE) }}
        {...(environmentMenu.filters === null ? {} : { filters: environmentMenu.filters })}
      />
      {/* Each row says when its key is being checked. */}
      <SettingsPage refreshControl={{ refreshing: false, onRefresh: recheck }}>
        {machines.length === 0 ? (
          <Note key="empty">{m(msg("Use the filter above to select a connected environment."))}</Note>
        ) : (
          <>
            <GroupedSection
              title={m(msg("Keys T3 Code uses"))}
              footer={m(msg("The features named under each service use its key."))}
            >
              {API_KEY_SERVICES.map((service) => row({ service }, apiKeyServiceUses(service, m)))}
            </GroupedSection>
            <GroupedSection
              title={m(msg("Other keys"))}
              footer={m(
                msg(
                  "For experiments. When an agent asks for a secret, you can answer with one of these.",
                ),
              )}
            >
              {otherApiKeyNames(machines).map((name) => row({ name }))}
              <ActionRow
                key="add"
                icon="plus"
                title={m(msg("Add key"))}
                disabled={adding.save.machines.length === 0}
                onPress={() => edit(null)}
              />
            </GroupedSection>
          </>
        )}
      </SettingsPage>
    </View>
  );
}
