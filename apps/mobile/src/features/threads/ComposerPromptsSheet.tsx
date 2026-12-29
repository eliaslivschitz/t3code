import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  canManageSavedPrompts,
  newSavedPromptDraft,
  readSavedPromptDraft,
  savedPromptCategorySuggestions,
  savedPromptDraftChanged,
  type SavedPromptDraft,
  type SavedPromptGroup,
  savedPromptGroups,
  savedPromptsOf,
} from "@t3tools/client-runtime/saved-prompts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Keyboard, Pressable, type TextInputInstance, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/** The user's saved prompts, to put one into the message or to change the library. */
export function ComposerPromptsSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly onInsert: (text: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const canManage = canManageSavedPrompts(config, canWriteSettings);
  const prompts = savedPromptsOf(config);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<SavedPromptDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // iOS reports a touch in a sheet twice, before a re-render can disable what was tapped.
  const busy = useRef(false);

  const insert = ({ body }: SavedPrompt) => {
    if (busy.current) return;
    busy.current = true;
    props.onInsert(body);
    setOpen(false);
  };
  const edit = (next: SavedPromptDraft | null) => {
    Keyboard.dismiss();
    setFailed(false);
    setDraft(next);
  };
  const leaveEditor = () => {
    if (draft === null || !savedPromptDraftChanged(draft, prompts)) {
      edit(null);
      return;
    }
    void Dialog.confirm({
      title: gt`Discard your changes to this prompt?`,
      confirmText: gt({ context: "verb, drops unsaved changes" })`Discard`,
      destructive: true,
      onConfirm: () => edit(null),
    });
  };
  const { input, problem } =
    draft === null ? { input: null, problem: null } : readSavedPromptDraft(draft, prompts, m);
  const save = async () => {
    if (input === null || busy.current) return;
    busy.current = true;
    Keyboard.dismiss();
    setSaving(true);
    setFailed(false);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: { patch: { updateSavedPrompts: { upsert: [input] } } },
    });
    busy.current = false;
    setSaving(false);
    if (result._tag === "Success") edit(null);
    else setFailed(true);
  };
  const remove = ({ id, title }: SavedPrompt) =>
    void Dialog.confirm({
      title: gt`Delete "${{ title }}"?`,
      confirmText: gt({ context: "verb, deletes a saved prompt" })`Delete`,
      destructive: true,
      onConfirm: () => {
        void updateSettings({
          environmentId: props.environmentId,
          input: { patch: { updateSavedPrompts: { remove: [id] } } },
        }).then((result) => {
          if (result._tag !== "Success") Dialog.alert(gt`The prompt could not be deleted`);
        });
      },
    });

  return (
    // One sheet for both views: a page over it could not ask on iOS before unsaved text is lost.
    <Sheet
      title={
        draft === null
          ? gt({ context: "title of the sheet with the user's saved prompts" })`Prompts`
          : prompts.some(({ id }) => id === draft.id)
            ? gt`Edit prompt`
            : gt`New prompt`
      }
      fullHeight
      open={open}
      dismissDisabled={saving}
      onCloseRequest={draft === null ? undefined : leaveEditor}
      {...(draft === null
        ? {}
        : {
            confirm: {
              label: gt({ context: "verb" })`Save`,
              loading: saving,
              disabled: input === null,
              onPress: () => void save(),
            },
          })}
      onClose={props.onClose}
    >
      {draft === null ? (
        <PromptList
          prompts={prompts}
          query={query}
          onQueryChange={setQuery}
          onInsert={insert}
          {...(canManage
            ? { manage: { add: () => edit(newSavedPromptDraft(uuidv4())), edit, remove } }
            : {})}
        />
      ) : (
        <PromptForm
          draft={draft}
          prompts={prompts}
          saving={saving}
          problem={problem ?? (failed ? gt`The prompt could not be saved. Try again.` : undefined)}
          onChange={setDraft}
        />
      )}
    </Sheet>
  );
}

function PromptList(props: {
  readonly prompts: ReadonlyArray<SavedPrompt>;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onInsert: (prompt: SavedPrompt) => void;
  /** Present when this session may change the library. */
  readonly manage?: {
    readonly add: () => void;
    readonly edit: (prompt: SavedPrompt) => void;
    readonly remove: (prompt: SavedPrompt) => void;
  };
}) {
  const gt = useGT();
  const { manage } = props;
  const search = useRef<TextInputInstance | null>(null);
  const paddingBottom = useSheetContentBottomInset();
  const isEmpty = props.prompts.length === 0;
  const row = (prompt: SavedPrompt) => (
    <View key={prompt.id} className="flex-row items-center bg-grouped-card">
      <View className="min-w-0 flex-1">
        <ListActionRow label={prompt.title} onPress={() => props.onInsert(prompt)} />
      </View>
      {manage ? (
        <Menu
          accessible
          accessibilityLabel={gt`Options for ${{ title: prompt.title }}`}
          accessibilityRole="button"
          actions={[
            {
              id: "edit",
              title: gt({ context: "menu item, edits a saved prompt" })`Edit`,
              image: "pencil",
            },
            {
              id: "delete",
              title: gt({ context: "menu item, deletes a saved prompt" })`Delete`,
              image: "trash",
              attributes: { destructive: true },
            },
          ]}
          onPressAction={({ nativeEvent }) =>
            nativeEvent.event === "edit" ? manage.edit(prompt) : manage.remove(prompt)
          }
        >
          <Pressable
            accessibilityLabel={gt`Options for ${{ title: prompt.title }}`}
            accessibilityRole="button"
            className="size-12 items-center justify-center active:opacity-70"
          >
            <SymbolView
              name="ellipsis"
              size={20}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        </Menu>
      ) : null}
    </View>
  );
  return (
    <LegendList<SavedPromptGroup>
      renderScrollComponent={NativeScrollView}
      className="flex-1 bg-sheet-solid"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom }}
      estimatedItemSize={260}
      data={savedPromptGroups(props.prompts, props.query)}
      extraData={manage !== undefined}
      keyExtractor={({ category }) => category}
      ListHeaderComponent={
        <View className="mb-6 gap-4">
          {isEmpty ? null : (
            <View className="flex-row">
              <SearchField
                inputRef={search}
                autoFocus={false}
                value={props.query}
                onChangeText={props.onQueryChange}
                accessibilityLabel={gt`Search prompts`}
                placeholder={gt`Search prompts`}
                clearAccessibilityLabel={gt`Clear search`}
              />
            </View>
          )}
          {manage ? (
            <ListSection>
              <ListActionRow icon="plus" label={gt`New prompt`} onPress={manage.add} />
            </ListSection>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        isEmpty ? (
          <EmptyState
            variant="plain"
            title={gt`No saved prompts yet`}
            detail={
              manage
                ? gt`Save a prompt you use often, and put it into any message from here.`
                : gt`Someone who can change this environment's settings can add them.`
            }
          />
        ) : (
          <View className="items-center gap-3 py-8">
            <AppText textRole="body" className="text-foreground-muted">
              {gt`No matching prompts`}
            </AppText>
            <Button label={gt`Clear search`} onPress={() => props.onQueryChange("")} />
          </View>
        )
      }
      renderItem={({ item }) => (
        <View className="pb-6">
          <ListSection separated title={item.category}>
            {item.prompts.map(row)}
          </ListSection>
        </View>
      )}
    />
  );
}

function PromptForm(props: {
  readonly draft: SavedPromptDraft;
  readonly prompts: ReadonlyArray<SavedPrompt>;
  readonly saving: boolean;
  readonly problem: string | undefined;
  readonly onChange: (draft: SavedPromptDraft) => void;
}) {
  const gt = useGT();
  const { draft, onChange, saving } = props;
  const categories = savedPromptCategorySuggestions(props.prompts, draft.category);
  return (
    <SheetFormScrollView>
      <ListSection separated>
        <ListInputRow
          label={gt({ context: "label of a saved prompt's name" })`Title`}
          value={draft.title}
          disabled={saving}
          onChangeText={(title) => onChange({ ...draft, title })}
        />
        <ListInputRow
          label={gt({ context: "label of the group a saved prompt is in" })`Category`}
          value={draft.category}
          disabled={saving}
          onChangeText={(category) => onChange({ ...draft, category })}
        />
      </ListSection>
      {categories.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {categories.map((category) => (
            <Chip
              key={category}
              label={category}
              disabled={saving}
              onPress={() => onChange({ ...draft, category })}
            />
          ))}
        </View>
      ) : null}
      <ListSection
        title={gt({ context: "label of the text a saved prompt puts into the message" })`Prompt`}
        problem={props.problem}
      >
        <ListInputRow
          accessibilityLabel={gt({
            context: "label of the text a saved prompt puts into the message",
          })`Prompt`}
          multiline
          value={draft.body}
          disabled={saving}
          onChangeText={(body) => onChange({ ...draft, body })}
        />
      </ListSection>
    </SheetFormScrollView>
  );
}
