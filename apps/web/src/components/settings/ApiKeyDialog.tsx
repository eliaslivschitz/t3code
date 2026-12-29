import { apiKeyForm, type ApiKeyMachine, writeApiKey } from "@t3tools/client-runtime/api-keys";
import type { ApiKeyTarget } from "@t3tools/contracts/apiKeys";
import { useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SecretInput } from "./SecretInput";

/** Adds, replaces or removes one key on every machine in `machines` that can change it. */
export function ApiKeyDialog({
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
  const formId = useId();
  const nameId = useId();
  const keyId = useId();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save API key",
    // A failure's cause can hold what was typed, so it is shown here and not logged.
    reportFailure: false,
    reportDefect: false,
  });
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = apiKeyForm(machines, { target, name, key }, m);
  const saved = target !== null && form.remove.machines.length > 0;

  const write = async (change: typeof form.save, value: string | null) => {
    if (busy || form.target === null) return;
    setBusy(true);
    setFailure(null);
    const problem = await writeApiKey(change.machines, form.target, value, updateSettings, m);
    setBusy(false);
    onSaved();
    if (problem === null) onClose();
    else setFailure(problem);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{removing ? form.removeTitle : form.title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-2 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              if (form.canSave) void write(form.save, key);
            }}
          >
            {target === null ? (
              <>
                <Label htmlFor={nameId}>{gt`Name`}</Label>
                <Input
                  id={nameId}
                  autoFocus
                  autoComplete="off"
                  placeholder={gt`What the key is for`}
                  value={name}
                  disabled={busy}
                  maxLength={40}
                  onChange={(event) => setName(event.target.value)}
                />
              </>
            ) : null}
            {!removing ? (
              <>
                <Label htmlFor={keyId}>{gt`API key`}</Label>
                <SecretInput
                  id={keyId}
                  autoFocus={target !== null}
                  placeholder={gt`Paste the key`}
                  configured={saved}
                  value={key}
                  disabled={busy}
                  maxLength={4096}
                  onChange={(event) => setKey(event.target.value)}
                />
              </>
            ) : null}
            {!removing && form.problem !== null ? (
              <p className="text-destructive">{form.problem}</p>
            ) : null}
            {(removing ? form.remove : form.save).notes.map((note) => (
              <p key={note} className="text-muted-foreground">
                {note}
              </p>
            ))}
            {failure !== null ? (
              <p role="alert" className="text-destructive">
                {failure}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          {saved && !removing ? (
            <div className="sm:me-auto">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
                {gt`Remove key`}
              </Button>
            </div>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={onClose}>
            {gt`Cancel`}
          </Button>
          {removing ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void write(form.remove, null)}
            >
              {gt`Remove key`}
            </Button>
          ) : (
            <Button type="submit" form={formId} size="sm" disabled={busy || !form.canSave}>
              {gt`Save`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
