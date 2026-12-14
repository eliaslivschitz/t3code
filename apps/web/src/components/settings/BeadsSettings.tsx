import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  beadsIsSetUp,
  type BeadsState,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function BeadsSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  if (!environmentId) return null;
  return <BeadsSettingsBody environmentId={environmentId} />;
}

function useBeadsStateLabel() {
  const gt = useGT();
  return (state: BeadsState): string => {
    switch (state) {
      case "off":
        return gt`Off`;
      case "no-binary":
        return gt`bd not found`;
      case "not-initialized":
        return gt`No database yet`;
      case "embedded":
        return gt`Embedded mode`;
      case "stopped":
        return gt({ context: "process state" })`Stopped`;
      case "starting":
        return gt`Starting…`;
      case "running":
        return gt({ context: "process state" })`Running`;
      case "failed":
        return gt({ context: "process state" })`Failed`;
    }
  };
}

function BeadsSettingsBody(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const setting = useSearchableSetting();
  const stateLabel = useBeadsStateLabel();
  const settings = useEnvironmentSettings(environmentId, (value) => value.beads);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSetPath = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useAtomValue(serverEnvironment.beadsRestart.permissionAtom(environmentId));
  const status = useEnvironmentQuery(serverEnvironment.beadsStatus({ environmentId, input: {} }));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update beads settings",
  });
  const initialize = useAtomCommand(serverEnvironment.beadsInitialize, {
    label: "create beads database",
  });
  const restart = useAtomCommand(serverEnvironment.beadsRestart, { label: "restart beads" });
  const [pathDraft, setPathDraft] = useState<{ readonly saved: string; readonly value: string }>();
  /** The project an action is running for, or "settings" for a settings write. */
  const [busy, setBusy] = useState<string | null>(null);

  const pathValue =
    pathDraft?.saved === settings.binaryPath ? pathDraft.value : settings.binaryPath;
  const data = status.data;

  const run = (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    return action().finally(() => {
      setBusy(null);
      status.refresh();
    });
  };

  return (
    <div className="grid gap-6">
      <SettingsSection {...setting("beads-server")}>
        <SettingsRow
          title={gt`Use Beads`}
          description={gt`Each project keeps its own Beads database in its .beads folder, served by bd on this machine. In threads of a project with a database, Beads takes the main Git button; Git stays one click away in its menu.`}
          control={
            <Switch
              aria-label={gt`Use Beads`}
              checked={settings.enabled}
              disabled={!canWrite || busy !== null}
              onCheckedChange={(enabled) =>
                void run("settings", () =>
                  updateSettings({ environmentId, input: { patch: { beads: { enabled } } } }),
                )
              }
            />
          }
        />
        <SettingsRow
          title={gt`Sync tasks with threads`}
          description={gt`Settling a thread closes the open tasks it made. Tasks only you close wait for you instead. When you reopen or pin the thread, the tasks settling closed reopen. Archiving or deleting a thread leaves its open tasks waiting for you.`}
          control={
            <Switch
              aria-label={gt`Sync tasks with threads`}
              checked={settings.syncWithThreads}
              disabled={!canWrite || busy !== null}
              onCheckedChange={(syncWithThreads) =>
                void run("settings", () =>
                  updateSettings({
                    environmentId,
                    input: { patch: { beads: { syncWithThreads } } },
                  }),
                )
              }
            />
          }
        />
        <SettingsRow
          title={gt`bd path`}
          description={gt`Leave empty to find bd on PATH. bd serve needs Dolt, so dolt must be on PATH or next to bd.`}
          control={
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canSetPath) return;
                void run("settings", () =>
                  updateSettings({
                    environmentId,
                    input: { patch: { beads: { binaryPath: pathValue.trim() } } },
                  }),
                );
              }}
            >
              <Input
                size="sm"
                className="w-64"
                aria-label={gt`bd path`}
                placeholder={gt`bd on PATH`}
                value={pathValue}
                disabled={!canSetPath || busy !== null}
                onChange={(event) =>
                  setPathDraft({ saved: settings.binaryPath, value: event.target.value })
                }
              />
              <Button
                type="submit"
                size="xs"
                disabled={!canSetPath || busy !== null || pathValue.trim() === settings.binaryPath}
              >
                <T>Save</T>
              </Button>
            </form>
          }
        />
      </SettingsSection>

      <SettingsSection
        {...setting("beads-health")}
        headerAction={
          <Button size="xs" variant="ghost" disabled={status.isPending} onClick={status.refresh}>
            <T>Refresh</T>
          </Button>
        }
      >
        <SettingsRow
          title={gt`Binary`}
          description={
            data === null
              ? null
              : data.binary.path === null
                ? gt`bd not found.`
                : data.binary.doltFound
                  ? data.binary.path
                  : gt`${{ path: data.binary.path }} · dolt not found`
          }
          control={
            data?.binary.version ? (
              <span className="font-mono text-xs text-muted-foreground">{data.binary.version}</span>
            ) : null
          }
        />
      </SettingsSection>

      <SettingsSection {...setting("beads-projects")}>
        {status.error ? (
          <SettingsRow title={gt`Could not load Beads`} description={status.error} />
        ) : data === null ? (
          <SettingsRow title={gt`Loading Beads…`} role="status" />
        ) : data.projects.length === 0 ? (
          <SettingsRow title={gt`No projects on this environment yet.`} />
        ) : (
          data.projects.map((project) => (
            <SettingsRow
              key={project.projectId}
              title={project.name}
              description={
                <span className="grid gap-0.5">
                  <span className="font-mono text-xs wrap-anywhere">{project.beadsDir}</span>
                  {project.error ? <span className="wrap-anywhere">{project.error}</span> : null}
                </span>
              }
              control={
                <div className="flex items-center gap-2">
                  <Badge
                    variant={
                      project.state === "running"
                        ? "success"
                        : project.state === "failed" ||
                            project.state === "no-binary" ||
                            project.state === "embedded"
                          ? "error"
                          : "secondary"
                    }
                    size="sm"
                  >
                    {stateLabel(project.state)}
                  </Badge>
                  {project.state === "not-initialized" ? (
                    <Button
                      size="xs"
                      title={gt`Runs bd init in the project folder. bd adds a .beads folder and commits it to the repository.`}
                      disabled={!canOperate || busy !== null}
                      onClick={() =>
                        void run(project.projectId, () =>
                          initialize({ environmentId, input: { projectId: project.projectId } }),
                        )
                      }
                    >
                      {busy === project.projectId ? <T>Creating…</T> : <T>Create database</T>}
                    </Button>
                  ) : beadsIsSetUp(project.state) && project.state !== "embedded" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canOperate || busy !== null}
                      onClick={() =>
                        void run(project.projectId, () =>
                          restart({ environmentId, input: { projectId: project.projectId } }),
                        )
                      }
                    >
                      <T>Restart</T>
                    </Button>
                  ) : null}
                </div>
              }
            />
          ))
        )}
      </SettingsSection>
    </div>
  );
}
