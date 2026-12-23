import {
  API_KEY_SERVICES,
  apiKeyForm,
  apiKeyName,
  apiKeyNeedsAttention,
  apiKeyServiceUses,
  apiKeySummary,
  otherApiKeyNames,
} from "@t3tools/client-runtime/api-keys";
import type { ApiKeyTarget } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { SettingsRow, SettingsSection, useSettingsControlLock } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { apiKeyMachinesAtom, useApiKeyMachines } from "./useApiKeyMachines";

const machinesAtom = apiKeyMachinesAtom((environmentId) =>
  serverEnvironment.apiKeyStates({ environmentId, input: {} }),
);

export function ApiKeysSettings() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const { machines, recheck } = useApiKeyMachines(machinesAtom);
  const { writable } = useSettingsControlLock({ serverScoped: true });
  const [editing, setEditing] = useState<ApiKeyTarget | "new" | null>(null);
  const names = otherApiKeyNames(machines);
  const adding = apiKeyForm(machines, { target: null, name: "", key: "" }, m);

  const row = (target: ApiKeyTarget, description?: string) => {
    const name = apiKeyName(target);
    const form = apiKeyForm(machines, { target, name: "", key: "" }, m);
    return (
      <SettingsRow
        key={name}
        serverScoped
        title={<bdi>{name}</bdi>}
        description={description}
        status={
          <span
            className={cn(
              "whitespace-pre-line",
              apiKeyNeedsAttention(machines, target) && "text-destructive",
            )}
          >
            {apiKeySummary(machines, target, m)}
          </span>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={form.save.machines.length === 0}
            aria-label={form.title}
            onClick={() => setEditing(target)}
          >
            {form.remove.machines.length > 0 ? gt`Replace key` : gt`Add key`}
          </Button>
        }
      />
    );
  };

  return (
    <>
      <SettingsSection
        {...setting("api-keys-services")}
        description={gt`Every T3 Code feature that needs a service uses its key from here.`}
        headerAction={
          <Button size="xs" variant="ghost" onClick={recheck}>
            {gt`Check again`}
          </Button>
        }
      >
        {API_KEY_SERVICES.map((service) => row({ service }, apiKeyServiceUses(service, m)))}
      </SettingsSection>
      <SettingsSection
        {...setting("api-keys-other")}
        description={gt`For experiments. When an agent asks for a secret, you can answer with one of these.`}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!writable || adding.save.machines.length === 0}
            onClick={() => setEditing("new")}
          >
            <PlusIcon className="size-3" aria-hidden />
            {gt`Add key`}
          </Button>
        }
      >
        {names.length === 0 ? (
          <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">{gt`No other keys.`}</p>
        ) : (
          names.map((name) => row({ name }))
        )}
      </SettingsSection>
      {editing !== null ? (
        <ApiKeyDialog
          target={editing === "new" ? null : editing}
          machines={machines}
          onSaved={recheck}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
