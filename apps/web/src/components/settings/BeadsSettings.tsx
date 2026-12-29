import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  beadsFollowThreadsPatch,
  beadsIsSetUp,
  beadsThreadEnds,
  type BeadsState,
} from "@t3tools/contracts/beads";
import { DEFAULT_DECISION_ENGINE_SETTINGS } from "@t3tools/contracts/decisionEngine";
import { DEFAULT_MAGIC_COMPOSER_SETTINGS } from "@t3tools/contracts/magicComposer";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { magicComposerSync } from "../../state/magicComposerSync";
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
        return gt({ context: "process state" })`Idle`;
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
  const allSettings = useEnvironmentSettings(environmentId, (value) => value);
  const settings = allSettings.beads;
  const followsThreads = Object.values(beadsThreadEnds(settings)).some((end) => end !== "nothing");
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSetPath = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canEditMagicComposer = useAtomValue(magicComposerSync.machinesAtom).some(
    (machine) => machine.environmentId === environmentId,
  );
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
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [diagnosticsDismissed, setDiagnosticsDismissed] = useState(false);
  const navigate = useNavigate();
  const decision = allSettings.decisionEngine ?? DEFAULT_DECISION_ENGINE_SETTINGS;
  const magicComposer = allSettings.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  const decisionReady =
    decision.engine === "gemini"
      ? isSecretReference(decision.geminiKey) || decision.geminiKey !== ""
      : isSecretReference(decision.jevKey) || decision.jevKey !== "";
  const decisionStatus = decisionReady
    ? decision.engine === "gemini"
      ? gt`Ready · Gemini Decision 2`
      : gt`Ready · Jev`
    : gt`Needs Decision Engine key`;

  const pathValue =
    pathDraft?.saved === settings.binaryPath ? pathDraft.value : settings.binaryPath;
  const data = status.data;
  const diagnosticsOpen =
    advancedOpen ||
    (!diagnosticsDismissed &&
      data !== null &&
      (data.binary.path === null || !data.binary.doltFound));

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
          description={gt`Each project keeps a Beads database in .beads. Beads appears in the thread header when a project has a database.`}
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
          title={gt`Beads health`}
          description={
            data === null
              ? gt`Checking bd and Dolt…`
              : data.binary.path === null
                ? gt`bd not found`
                : !data.binary.doltFound
                  ? gt`${{ path: data.binary.path }} · dolt not found`
                  : gt`bd ${{ version: data.binary.version ?? "" }} · Dolt ready`
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Task lifecycle`}>
        <SettingsRow
          title={gt`Sync tasks with threads`}
          description={gt`What settling, archiving or deleting a thread does to its open tasks. Turning this on again brings back the usual: settling closes them, archiving or deleting leaves them waiting for you.`}
          control={
            <Switch
              aria-label={gt`Sync tasks with threads`}
              checked={followsThreads}
              disabled={!canWrite || busy !== null}
              onCheckedChange={(on) =>
                void run("settings", () =>
                  updateSettings({
                    environmentId,
                    input: { patch: { beads: beadsFollowThreadsPatch(on) } },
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
        <SettingsRow
          title={gt`Automatic completion (Turn Judge)`}
          description={gt`After turns that do work, Decision Engine checks and closes finished tasks. Tasks marked owner-closes are skipped.`}
          control={
            <>
              <Switch
                aria-label={gt`Automatic completion (Turn Judge)`}
                checked={settings.judgeEnabled}
                disabled={!canWrite || busy !== null}
                onCheckedChange={(judgeEnabled) =>
                  void run("settings", () =>
                    updateSettings({
                      environmentId,
                      input: { patch: { beads: { judgeEnabled } } },
                    }),
                  )
                }
              />
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/decision-engine" })}
              >
                {decisionStatus}
              </Button>
            </>
          }
        />
        <SettingsRow
          title={gt`Create tasks from Magic Composer`}
          description={gt`Record tasks from Magic Composer sends.`}
          control={
            <>
              <Switch
                aria-label={gt`Create tasks from Magic Composer`}
                checked={magicComposer.recordTasks !== false}
                disabled={!canEditMagicComposer || busy !== null}
                onCheckedChange={(recordTasks) =>
                  void run("settings", () =>
                    Promise.all(
                      magicComposerSync.saveTargets(appAtomRegistry, environmentId).map((target) =>
                        updateSettings({
                          environmentId: target,
                          input: { patch: { magicComposer: { recordTasks } } },
                        }),
                      ),
                    ),
                  )
                }
              />
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/magic-composer" })}
              >
                <T>Settings</T>
              </Button>
            </>
          }
        />
      </SettingsSection>
      <SettingsSection
        {...setting("beads-projects")}
        title={gt`Projects`}
        headerAction={
          <>
            <span className="text-xs text-muted-foreground">
              {data
                ? gt`${{ ready: data.projects.filter((p) => p.state === "running").length }} / ${{ total: data.projects.length }} ready`
                : null}
            </span>
            <Button size="xs" variant="ghost" disabled={status.isPending} onClick={status.refresh}>
              <T>Refresh</T>
            </Button>
          </>
        }
      >
        {status.error ? (
          <SettingsRow title={gt`Could not load Beads`} description={status.error} />
        ) : data === null ? (
          <SettingsRow title={gt`Loading Beads…`} role="status" />
        ) : data.projects.length === 0 ? (
          <SettingsRow title={gt`No projects on this environment yet.`} />
        ) : (
          [...data.projects]
            .sort(
              (a, b) =>
                ({
                  failed: 0,
                  embedded: 1,
                  running: 2,
                  starting: 3,
                  stopped: 4,
                  "not-initialized": 5,
                  off: 6,
                  "no-binary": 7,
                })[a.state] -
                {
                  failed: 0,
                  embedded: 1,
                  running: 2,
                  starting: 3,
                  stopped: 4,
                  "not-initialized": 5,
                  off: 6,
                  "no-binary": 7,
                }[b.state],
            )
            .map((project) => (
              <SettingsRow
                key={project.projectId}
                title={project.name}
                description={
                  <span className="grid gap-0.5">
                    <span className="font-mono text-xs wrap-anywhere">{project.beadsDir}</span>
                    {project.error ? <span className="wrap-anywhere">{project.error}</span> : null}
                    {project.state === "embedded" ? (
                      <span>{gt`Needs Dolt server mode to work with T3 Code`}</span>
                    ) : null}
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
      <SettingsSection title={gt`Advanced / Diagnostics`}>
        <SettingsRow
          title={gt`Diagnostics`}
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setAdvancedOpen(!diagnosticsOpen);
                setDiagnosticsDismissed(diagnosticsOpen);
              }}
            >
              {diagnosticsOpen ? <T>Hide</T> : <T>Show</T>}
            </Button>
          }
        />
        {diagnosticsOpen ? (
          <>
            <SettingsRow
              title={gt`bd path`}
              description={gt`Leave empty to find bd on PATH. bd serve needs Dolt, so dolt must be on PATH or next to bd.`}
              control={
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (canSetPath)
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
                    disabled={
                      !canSetPath || busy !== null || pathValue.trim() === settings.binaryPath
                    }
                  >
                    <T>Save</T>
                  </Button>
                </form>
              }
            />
            <SettingsRow
              title={gt`Resolved bd path`}
              description={data?.binary.path ?? gt`bd not found`}
            />
          </>
        ) : null}
      </SettingsSection>
    </div>
  );
}
