import { useAtomValue } from "@effect/atom-react";
import {
  canManageSavedPrompts,
  newSavedPromptDraft,
  readSavedPromptDraft,
  savedPromptCategorySuggestions,
  savedPromptDraftChanged,
  savedPromptGroups,
  savedPromptsOf,
  type SavedPromptDraft,
} from "@t3tools/client-runtime/saved-prompts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import { Button } from "../ui/button";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "../ui/command";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

function SavedPromptEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly prompts: ReadonlyArray<SavedPrompt>;
  readonly initial: SavedPromptDraft;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [draft, setDraft] = useState(props.initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const { input, problem } = readSavedPromptDraft(draft, props.prompts, useMessages());
  const isNew = !props.prompts.some(({ id }) => id === draft.id);
  const categories = savedPromptCategorySuggestions(props.prompts, draft.category);
  const close = async () => {
    if (saving) return;
    const discards =
      !savedPromptDraftChanged(draft, props.prompts) ||
      (await requestConfirmDialog(gt`Discard your changes to this prompt?`, {
        variant: "destructive",
      }));
    if (discards) props.onClose();
  };
  const save = async () => {
    if (input === null || saving) return;
    setSaving(true);
    setFailed(false);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: { patch: { updateSavedPrompts: { upsert: [input] } } },
    });
    setSaving(false);
    if (result._tag === "Success") props.onClose();
    else setFailed(true);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{isNew ? <T>New prompt</T> : <T>Edit prompt</T>}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-title`}>
                <T context="label of a saved prompt's name">Title</T>
              </Label>
              <Input
                id={`${formId}-title`}
                autoFocus
                autoComplete="off"
                value={draft.title}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-category`}>
                <T context="label of the group a saved prompt is in">Category</T>
              </Label>
              <Autocomplete
                items={categories}
                mode="none"
                openOnInputClick
                value={draft.category}
                onValueChange={(category) => setDraft({ ...draft, category })}
              >
                <AutocompleteInput id={`${formId}-category`} autoComplete="off" disabled={saving} />
                {categories.length > 0 ? (
                  <AutocompletePopup>
                    <AutocompleteList scrollAreaClassName="max-h-56">
                      {categories.map((category) => (
                        <AutocompleteItem key={category} value={category}>
                          <span className="min-w-0 truncate" dir={textDirection(category)}>
                            {category}
                          </span>
                        </AutocompleteItem>
                      ))}
                    </AutocompleteList>
                  </AutocompletePopup>
                ) : null}
              </Autocomplete>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-body`}>
                <T context="label of the text a saved prompt puts into the message">Prompt</T>
              </Label>
              <Textarea
                id={`${formId}-body`}
                rows={8}
                value={draft.body}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, body: event.currentTarget.value })}
              />
              {problem !== null || failed ? (
                <p role="alert" className="text-sm text-destructive">
                  {problem ?? gt`The prompt could not be saved. Try again.`}
                </p>
              ) : null}
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={saving} onClick={() => void close()}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={input === null || saving}>
            {saving ? gt`Saving…` : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The user's saved prompts, to put one into the message or to change the library. */
export function SavedPromptsDialog(props: {
  readonly environmentId: EnvironmentId;
  /** Off while the message takes no text, such as during a question. */
  readonly canInsert: boolean;
  readonly onInsert: (text: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const canManage = canManageSavedPrompts(config, canWriteSettings);
  const prompts = savedPromptsOf(config);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<SavedPromptDraft | null>(null);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const groups = savedPromptGroups(prompts, query);
  const remove = async ({ id, title }: SavedPrompt) => {
    if (!(await requestConfirmDialog(gt`Delete "${{ title }}"?`, { variant: "destructive" }))) {
      return;
    }
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: { patch: { updateSavedPrompts: { remove: [id] } } },
    });
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`The prompt could not be deleted` });
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T context="title of the dialog with the user's saved prompts">Prompts</T>
          </DialogTitle>
        </DialogHeader>
        {prompts.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>No saved prompts yet</T>
              </EmptyTitle>
              <EmptyDescription>
                {canManage ? (
                  <T>Save a prompt you use often, and put it into any message from here.</T>
                ) : (
                  <T>Someone who can change this environment's settings can add them.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="-mt-3 flex min-h-0 flex-col">
            <Command
              mode="none"
              value={query}
              onValueChange={setQuery}
              aria-label={gt`Saved prompts`}
            >
              <CommandInput placeholder={gt`Search prompts…`} />
              {props.canInsert ? null : (
                <p role="status" className="px-6 pb-2 text-sm text-muted-foreground">
                  <T>The message can't take a prompt right now.</T>
                </p>
              )}
              {groups.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-6 py-10 text-sm text-muted-foreground">
                  <span role="status">
                    <T>No matching prompts</T>
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setQuery("")}>
                    <T>Clear search</T>
                  </Button>
                </div>
              ) : (
                <CommandList scrollAreaClassName="max-h-[min(28rem,60vh)]">
                  {groups.map((group) => (
                    <CommandGroup key={group.category}>
                      <CommandGroupLabel>
                        <span dir={textDirection(group.category)}>{group.category}</span>
                      </CommandGroupLabel>
                      {group.prompts.map((prompt) => (
                        <div
                          key={prompt.id}
                          role="presentation"
                          className="flex items-center gap-1 *:data-[slot=command-item]:min-w-0 *:data-[slot=command-item]:flex-1"
                        >
                          <CommandItem
                            value={prompt.id}
                            disabled={!props.canInsert}
                            onClick={() => props.onInsert(prompt.body)}
                          >
                            <span className="min-w-0 truncate" dir={textDirection(prompt.title)}>
                              {prompt.title}
                            </span>
                          </CommandItem>
                          {canManage ? (
                            <Menu>
                              <MenuTrigger
                                render={
                                  <Button
                                    size="icon-sm"
                                    variant="ghost-muted"
                                    aria-label={gt`Options for ${{ title: prompt.title }}`}
                                  />
                                }
                              >
                                <EllipsisIcon />
                              </MenuTrigger>
                              <MenuPopup align="end">
                                <MenuItem onClick={() => setEditing(prompt)}>
                                  <PencilIcon />
                                  <T context="menu item, edits a saved prompt">Edit</T>
                                </MenuItem>
                                <MenuItem variant="destructive" onClick={() => void remove(prompt)}>
                                  <Trash2Icon />
                                  <T context="menu item, deletes a saved prompt">Delete</T>
                                </MenuItem>
                              </MenuPopup>
                            </Menu>
                          ) : null}
                        </div>
                      ))}
                    </CommandGroup>
                  ))}
                </CommandList>
              )}
            </Command>
          </div>
        )}
        {canManage ? (
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditing(newSavedPromptDraft(randomUUID()))}
            >
              <PlusIcon />
              <T>New prompt</T>
            </Button>
          </DialogFooter>
        ) : null}
        {editing ? (
          <SavedPromptEditor
            environmentId={props.environmentId}
            prompts={prompts}
            initial={editing}
            onClose={() => setEditing(null)}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
