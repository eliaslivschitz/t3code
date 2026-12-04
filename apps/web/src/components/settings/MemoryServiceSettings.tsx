import { useState } from "react";
import { T, Var, useGT } from "gt-react";
import { AuthProvidersManageScope, isManagedSettingPath } from "@t3tools/contracts";
import type { EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPopup,
  DialogPanel,
} from "../ui/dialog";
import { Switch } from "../ui/switch";

const services = { lobu: "Lobu", honcho: "Honcho" } as const;

export function MemoryServiceSettings({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const [selected, select] = useState<keyof typeof services | null>(null);
  const [saving, setSaving] = useState(false);
  const config = environment.serverConfig;
  const allowed = useEnvironmentScope(environment.environmentId, AuthProvidersManageScope);
  const update = useAtomCommand(serverEnvironment.updateSettings, "MCP settings");
  const entry = selected && config?.settings.mcpServers?.[selected];
  const overview = useEnvironmentQuery(
    selected && allowed && entry && (entry.enabled || entry.onDemand)
      ? serverEnvironment.memoryOverview({
          environmentId: environment.environmentId,
          input: { service: selected },
        })
      : null,
  );
  const locked =
    config?.managedPolicy &&
    selected &&
    isManagedSettingPath(config.managedPolicy, `mcpServers.${selected}.enabled`);
  const continuityEnabled = config?.settings.enableContinuityMemory === true;
  const continuityLocked = Boolean(
    config?.managedPolicy && isManagedSettingPath(config.managedPolicy, "enableContinuityMemory"),
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        {(["lobu", "honcho"] as const).map(
          (id) =>
            config?.settings.mcpServers?.[id] && (
              <Button key={id} variant="outline" size="sm" onClick={() => select(id)}>
                {services[id]}
              </Button>
            ),
        )}
        <label className="flex items-center gap-2 text-sm">
          <span>{gt`Automatic continuity memory`}</span>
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
        </label>
      </div>
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) select(null);
          }}
        >
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>{services[selected]}</DialogTitle>
              <DialogDescription>
                <T>
                  <Var>{environment.label}</Var> · MCP
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {entry ? (
                <>
                  <div className="flex items-center justify-between">
                    <span>{gt`Enabled`}</span>
                    <Switch
                      aria-label={gt`Enabled`}
                      checked={entry.enabled}
                      disabled={!allowed || Boolean(locked) || saving}
                      onCheckedChange={async (enabled) => {
                        setSaving(true);
                        try {
                          await update({
                            environmentId: environment.environmentId,
                            input: { patch: { mcpServers: { [selected]: { ...entry, enabled } } } },
                          });
                        } finally {
                          setSaving(false);
                        }
                      }}
                    />
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>{gt`Connection`}</span>
                    <span>{entry.transport.type === "stdio" ? "stdio" : "HTTP"}</span>
                  </div>
                  {allowed && (entry.enabled || entry.onDemand) && (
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
                      {overview.error && <p role="alert">{overview.error}</p>}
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
                            {overview.data.peers !== null && (
                              <div>
                                <dt className="text-sm text-muted-foreground">{gt`Participants`}</dt>
                                <dd className="text-xl tabular-nums">
                                  {overview.data.peers.toLocaleString()}
                                </dd>
                              </div>
                            )}
                          </dl>
                          <h4 className="text-sm font-medium">
                            {selected === "lobu"
                              ? gt`Recent memories`
                              : gt`Messages in the newest session`}
                          </h4>
                          {overview.data.recent.length === 0 && <p>{gt`No entries yet`}</p>}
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
                  )}
                </>
              ) : (
                gt`Unavailable`
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
