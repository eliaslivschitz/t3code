import { apiKeyForm, type ApiKeyMachine, writeApiKey } from "@t3tools/client-runtime/api-keys";
import type { ApiKeyTarget } from "@t3tools/contracts/apiKeys";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Platform, ScrollView } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Adds, replaces or removes one key on every machine in `machines` that can change it. */
export function ApiKeySheet({
  target,
  machines,
  onSaved,
  onClose,
}: {
  /** Null for a new key, which the user names here. */
  readonly target: ApiKeyTarget | null;
  readonly machines: ReadonlyArray<ApiKeyMachine>;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const paddingBottom = useSheetContentBottomInset();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save API key",
    // A failure's cause can hold what was typed, so it is shown here and not logged.
    reportFailure: false,
    reportDefect: false,
  });
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = apiKeyForm(machines, { target, name, key }, m);
  const saved = target !== null && form.remove.machines.length > 0;

  const write = async (change: typeof form.save, value: string | null) => {
    if (busy || form.target === null) return;
    Keyboard.dismiss();
    setBusy(true);
    setFailure(null);
    const problem = await writeApiKey(change.machines, form.target, value, updateSettings, m);
    onSaved();
    if (problem === null) {
      onClose();
      return;
    }
    setBusy(false);
    setFailure(problem);
  };
  const save = () => {
    if (form.canSave) void write(form.save, key);
  };

  return (
    <Sheet
      title={form.title}
      dismissDisabled={busy}
      confirm={{ label: gt`Save`, disabled: !form.canSave, loading: busy, onPress: save }}
      onClose={onClose}
    >
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom }}
        keyboardShouldPersistTaps="handled"
      >
        <ListSection
          separated
          problem={failure ?? form.problem ?? undefined}
          footer={form.save.notes.join("\n")}
        >
          {target === null ? (
            <ListInputRow
              label={gt`Name`}
              value={name}
              placeholder={gt`What the key is for`}
              disabled={busy}
              onChangeText={setName}
            />
          ) : null}
          <ListInputRow
            label={gt`API key`}
            secret
            stored={saved}
            placeholder={gt`Paste the key`}
            // iOS offers to save a masked field that leaves the screen with text in it.
            value={busy && Platform.OS === "ios" ? "" : key}
            disabled={busy}
            onChangeText={setKey}
            onSubmit={save}
          />
        </ListSection>
        {saved ? (
          <ListSection>
            <ListActionRow
              icon="trash"
              tone="danger"
              label={gt`Remove key`}
              disabled={busy}
              onPress={() =>
                Dialog.confirm({
                  title: form.removeTitle,
                  message: form.remove.notes.join("\n"),
                  confirmText: gt`Remove key`,
                  destructive: true,
                  onConfirm: () => void write(form.remove, null),
                })
              }
            />
          </ListSection>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
