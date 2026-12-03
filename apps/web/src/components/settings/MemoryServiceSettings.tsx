import { useState } from "react";
import { T, Var, useGT } from "gt-react";
import { AuthProvidersManageScope, isManagedSettingPath } from "@t3tools/contracts";
import type { EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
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
  const locked =
    config?.managedPolicy &&
    selected &&
    isManagedSettingPath(config.managedPolicy, `mcpServers.${selected}.enabled`);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {(["lobu", "honcho"] as const).map(
          (id) =>
            config?.settings.mcpServers?.[id] && (
              <Button key={id} variant="outline" size="sm" onClick={() => select(id)}>
                {services[id]}
              </Button>
            ),
        )}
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
