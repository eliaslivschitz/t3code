import { buildEnvironmentMcpServerAvailabilityPatch } from "@t3tools/client-runtime/mcp-servers";
import {
  AuthProvidersManageScope,
  isManagedSettingPath,
  resolveMcpServerAvailability,
  type McpServerAvailabilityMode,
  type McpServerConfig,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveContinuityMemoryExtractionModelSelection } from "@t3tools/shared/serverSettings";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { T, Var, useGT } from "gt-react";

import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useEnvironmentProviders, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MEMORY_SERVICES = { lobu: "Lobu", honcho: "Honcho" } as const;
type MemoryServiceId = keyof typeof MEMORY_SERVICES;

function isLocalMemoryService(service: MemoryServiceId, entry: McpServerConfig): boolean {
  return (
    entry.transport.type === "stdio" &&
    entry.transport.args.some((arg) =>
      arg.replaceAll("\\", "/").endsWith("/local-memory/start.mjs"),
    ) &&
    entry.transport.args.includes(service)
  );
}

function localMemoryServiceUrl(service: MemoryServiceId): string {
  return service === "lobu" ? "http://localhost:8787/" : "http://localhost:38940/docs";
}

function ExtractionModelRow({
  environment,
  disabled,
}: {
  readonly environment: EnvironmentPresentation;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const providers =
    useEnvironmentProviders().get(environment.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const targets = useTextGenerationTargets({
    environmentId: environment.environmentId,
    projectId: null,
    providers,
    settings,
    selections: [
      settings.continuityMemoryExtractionModelSelection,
      settings.textGenerationModelSelection,
    ],
  });
  const textGenerationProviders = targets.providers;
  const instanceEntries = targets.entries;
  const hasProvider = instanceEntries.some((entry) => entry.enabled && entry.isAvailable);
  const dedicated = settings.continuityMemoryExtractionModelSelection !== null;
  const selection = resolveAppModelSelectionState(
    {
      ...settings,
      textGenerationModelSelection: resolveContinuityMemoryExtractionModelSelection(
        settings,
        textGenerationProviders,
      ),
    },
    textGenerationProviders,
  );
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    textGenerationProviders,
    selection.instanceId,
    selection.model,
  );
  const instanceEntry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
  const modelDisabledReason = useScopedModelDisabledReason(settings, instanceEntries, true);

  const setModel = (next: ReturnType<typeof createModelSelection>) => {
    const reason = modelDisabledReason(next.instanceId, next.model);
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Extraction model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ continuityMemoryExtractionModelSelection: next });
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["continuityMemoryExtractionModelSelection"]}
      {...setting("continuity-memory-extraction-model")}
      title={gt`Extraction model`}
      description={gt`Dedicated model for extracting preferences and decisions in the background. When off, uses the environment's text generation model.`}
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
          {dedicated && (!hasProvider || !instanceEntry) ? (
            <span className="text-sm text-muted-foreground">
              <T>No text generation providers available.</T>
            </span>
          ) : null}
          {dedicated && hasProvider && instanceEntry ? (
            <>
              <ProviderModelPicker
                environmentId={environment.environmentId}
                activeInstanceId={selection.instanceId}
                model={selection.model}
                lockedProvider={null}
                instanceEntries={instanceEntries}
                modelOptionsByInstance={modelOptionsByInstance}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                getModelDisabledReason={modelDisabledReason}
                onInstanceModelChange={(instanceId, model) =>
                  setModel(pickModelSelection(selection, instanceId, model))
                }
              />
              <TraitsPicker
                provider={instanceEntry.driverKind}
                models={instanceEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  setModel(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            </>
          ) : null}
          <Switch
            aria-label={gt`Dedicated extraction model`}
            checked={dedicated}
            disabled={disabled || (!dedicated && !hasProvider)}
            onCheckedChange={(checked) =>
              updateSettings({
                continuityMemoryExtractionModelSelection: checked
                  ? createModelSelection(
                      settings.textGenerationModelSelection.instanceId,
                      settings.textGenerationModelSelection.model,
                      settings.textGenerationModelSelection.options,
                    )
                  : null,
              })
            }
          />
        </div>
      }
    />
  );
}

export function EnvironmentMemorySettings({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const navigate = useNavigate();
  const openInSystemBrowser = useOpenInSystemBrowser(environment.environmentId);
  const [selected, select] = useState<MemoryServiceId | null>(null);
  const [saving, setSaving] = useState(false);

  const config = environment.serverConfig;
  const managedPolicy = config?.managedPolicy;
  const allowed = useEnvironmentScope(environment.environmentId, AuthProvidersManageScope);
  const update = useAtomCommand(serverEnvironment.updateSettings, "Memory settings");

  const continuityEnabled = config?.settings.enableContinuityMemory === true;
  const continuityLocked = Boolean(
    managedPolicy && isManagedSettingPath(managedPolicy, "enableContinuityMemory"),
  );
  const extractionLocked = Boolean(
    managedPolicy &&
    isManagedSettingPath(managedPolicy, "continuityMemoryExtractionModelSelection"),
  );
  const mcpLocked = Boolean(managedPolicy && isManagedSettingPath(managedPolicy, "mcpServers"));

  const configuredServices = (["honcho", "lobu"] as const).flatMap((id) => {
    const entry = config?.settings.mcpServers?.[id];
    return entry ? [{ id, entry }] : [];
  });

  const selectedEntry = selected ? config?.settings.mcpServers?.[selected] : undefined;
  const selectedAvailability = selectedEntry ? resolveMcpServerAvailability(selectedEntry) : "off";
  const overview = useEnvironmentQuery(
    selected && allowed && selectedEntry && selectedAvailability !== "off"
      ? serverEnvironment.memoryOverview({
          environmentId: environment.environmentId,
          input: { service: selected },
        })
      : null,
  );

  const setServiceAvailability = async (
    service: MemoryServiceId,
    entry: McpServerConfig,
    availability: McpServerAvailabilityMode,
  ) => {
    setSaving(true);
    try {
      await update({
        environmentId: environment.environmentId,
        input: {
          patch: buildEnvironmentMcpServerAvailabilityPatch(service, entry, availability),
        },
      });
    } finally {
      setSaving(false);
    }
  };

  const availabilityLabel = (mode: McpServerAvailabilityMode) =>
    mode === "always" ? gt`Always` : mode === "on-demand" ? gt`On demand` : gt`Off`;

  return (
    <>
      <SettingsSection {...setting("continuity-memory")}>
        <SettingsRow
          serverScoped
          settingKeys={["enableContinuityMemory"]}
          title={gt`Automatic continuity memory`}
          description={gt`Recall relevant personal context across threads, projects, and providers and extract durable preferences in the background.`}
          control={
            <Switch
              aria-label={gt`Automatic continuity memory`}
              checked={continuityEnabled}
              disabled={!allowed || continuityLocked || saving}
              onCheckedChange={async (enableContinuityMemory) => {
                setSaving(true);
                try {
                  await update({
                    environmentId: environment.environmentId,
                    input: { patch: { enableContinuityMemory } },
                  });
                } finally {
                  setSaving(false);
                }
              }}
            />
          }
        />
        <ExtractionModelRow
          environment={environment}
          disabled={!allowed || extractionLocked || saving}
        />
      </SettingsSection>

      <SettingsSection
        {...setting("memory-engines")}
        headerAction={
          <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/settings/mcp" })}>
            <T>MCP servers</T>
            <ChevronRightIcon className="size-3.5" aria-hidden />
          </Button>
        }
      >
        {configuredServices.length === 0 ? (
          <SettingsRow
            title={gt`No memory engines configured.`}
            description={gt`Add a Honcho or Lobu MCP server in MCP servers to sync and recall workspace memory alongside local continuity memory.`}
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/mcp" })}
              >
                <T>Open MCP servers</T>
              </Button>
            }
          />
        ) : (
          configuredServices.map(({ id, entry }) => {
            const availability = resolveMcpServerAvailability(entry);
            const entryLocked =
              mcpLocked ||
              Boolean(
                managedPolicy &&
                (isManagedSettingPath(managedPolicy, `mcpServers.${id}`) ||
                  isManagedSettingPath(managedPolicy, `mcpServers.${id}.enabled`)),
              );
            const isHttp = entry.transport.type === "http";
            return (
              <SettingsRow
                key={id}
                title={
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>{MEMORY_SERVICES[id]}</span>
                    <Badge variant="outline" size="sm">
                      {isHttp ? "HTTP" : "stdio"}
                    </Badge>
                  </div>
                }
                description={
                  id === "honcho"
                    ? gt`Session archive, representations, and peer dreaming.`
                    : gt`Structured episodic memory records with superseding updates.`
                }
                control={
                  <div className="flex items-center gap-2">
                    <Select
                      value={availability}
                      disabled={!allowed || entryLocked || saving}
                      onValueChange={(value) => {
                        if (value === "always" || value === "on-demand" || value === "off") {
                          void setServiceAvailability(id, entry, value);
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={gt`Availability for ${{ name: MEMORY_SERVICES[id] }}`}
                      >
                        <SelectValue>{availabilityLabel(availability)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="always">{gt`Always`}</SelectItem>
                        <SelectItem value="on-demand">{gt`On demand`}</SelectItem>
                        <SelectItem value="off">{gt`Off`}</SelectItem>
                      </SelectPopup>
                    </Select>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => select(id)}
                      aria-label={gt`Inspect ${{ name: MEMORY_SERVICES[id] }}`}
                    >
                      <T>Overview</T>
                    </Button>
                  </div>
                }
              />
            );
          })
        )}
      </SettingsSection>

      {selected ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) select(null);
          }}
        >
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>{MEMORY_SERVICES[selected]}</DialogTitle>
              <DialogDescription>
                <T>
                  <Var>{environment.label}</Var> · Memory engine
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {selectedEntry ? (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm">{gt`Availability`}</span>
                    <Select
                      value={selectedAvailability}
                      disabled={
                        !allowed ||
                        saving ||
                        mcpLocked ||
                        Boolean(
                          managedPolicy &&
                          (isManagedSettingPath(managedPolicy, `mcpServers.${selected}`) ||
                            isManagedSettingPath(managedPolicy, `mcpServers.${selected}.enabled`)),
                        )
                      }
                      onValueChange={(value) => {
                        if (value === "always" || value === "on-demand" || value === "off") {
                          void setServiceAvailability(selected, selectedEntry, value);
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={gt`Availability for ${{ name: MEMORY_SERVICES[selected] }}`}
                      >
                        <SelectValue>{availabilityLabel(selectedAvailability)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="always">{gt`Always`}</SelectItem>
                        <SelectItem value="on-demand">{gt`On demand`}</SelectItem>
                        <SelectItem value="off">{gt`Off`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="mt-2 flex justify-between text-sm text-muted-foreground">
                    <span>{gt`Connection`}</span>
                    <span>{selectedEntry.transport.type === "stdio" ? "stdio" : "HTTP"}</span>
                  </div>
                  {isLocalMemoryService(selected, selectedEntry) ? (
                    <div className="mt-3">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void openInSystemBrowser(localMemoryServiceUrl(selected)).catch(
                            (error: unknown) => {
                              toastManager.add({
                                type: "error",
                                title: gt`Could not open page`,
                                description:
                                  error instanceof Error
                                    ? error.message
                                    : gt`Check that the service is running.`,
                              });
                            },
                          );
                        }}
                      >
                        <ExternalLinkIcon className="size-3.5" aria-hidden />
                        {selected === "lobu" ? gt`Open Lobu` : gt`Open Honcho API docs`}
                      </Button>
                    </div>
                  ) : null}
                  {allowed && selectedAvailability !== "off" ? (
                    <section className="mt-5 space-y-3 border-t pt-4">
                      <div className="flex items-center justify-between">
                        <h3 className="font-medium">{gt`Workspace memory`}</h3>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={overview.refresh}
                          disabled={overview.isPending}
                        >{gt`Refresh`}</Button>
                      </div>
                      {overview.error ? <p role="alert">{overview.error}</p> : null}
                      {overview.data ? (
                        <>
                          <dl className="flex gap-8">
                            <div>
                              <dt className="text-sm text-muted-foreground">
                                {selected === "lobu" ? gt`Memory records` : gt`Sessions`}
                              </dt>
                              <dd className="text-xl tabular-nums">
                                {overview.data.total.toLocaleString()}
                              </dd>
                            </div>
                            {overview.data.peers !== null ? (
                              <div>
                                <dt className="text-sm text-muted-foreground">{gt`Participants`}</dt>
                                <dd className="text-xl tabular-nums">
                                  {overview.data.peers.toLocaleString()}
                                </dd>
                              </div>
                            ) : null}
                          </dl>
                          <h4 className="text-sm font-medium">
                            {selected === "lobu"
                              ? gt`Recent memories`
                              : gt`Messages in the newest session`}
                          </h4>
                          {overview.data.recent.length === 0 ? <p>{gt`No entries yet`}</p> : null}
                          <ul className="divide-y">
                            {overview.data.recent.map((row) => (
                              <li
                                key={`${row.date ?? ""}:${row.detail ?? ""}:${row.title}`}
                                className="space-y-1 py-2 text-sm"
                              >
                                <p className="break-words">{row.title}</p>
                                <p className="text-xs text-muted-foreground">
                                  {[row.detail, row.date && new Date(row.date).toLocaleString()]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : (
                        !overview.error && <p>{gt`Loading…`}</p>
                      )}
                    </section>
                  ) : null}
                </>
              ) : (
                gt`Unavailable`
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

export function MemorySettingsPanel() {
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";

  return (
    <SettingsPageContainer>
      {connected && environment !== null ? (
        <EnvironmentMemorySettings key={environment.environmentId} environment={environment} />
      ) : (
        <SettingsSection {...setting("continuity-memory")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to configure continuity memory and memory engines.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}
