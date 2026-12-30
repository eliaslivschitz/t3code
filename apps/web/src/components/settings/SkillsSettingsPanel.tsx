import { isTrashedSkill } from "@t3tools/client-runtime/skill-library";
import { useAtomValue } from "@effect/atom-react";
import {
  collectSkillRows,
  groupSkillRows,
  type SkillOriginKind,
  type SkillRow,
} from "@t3tools/client-runtime/skill-library";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settingsThreadForSkill } from "@t3tools/client-runtime/state/settings-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { filterSkillGroups, skillFolder, stripFrontmatter } from "./skillsSettings.logic";

/** Settings → Skills: the skills agents on this environment can load, and whether they get any. */
export function SkillsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const { skill: initialSkill, thread: openedFrom } = useSearch({ from: "/_chat/settings/skills" });
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="skills" title={gt`Skills`}>
          {null}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SkillsSections
      key={`${environment.environmentId}:${initialSkill ?? ""}:${openedFrom ?? ""}`}
      environmentId={environment.environmentId}
      initialQuery={initialSkill ?? ""}
      openedFrom={openedFrom}
    />
  );
}

function SkillsSections({
  environmentId,
  initialQuery,
  openedFrom,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialQuery: string;
  readonly openedFrom: ThreadId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const settingsThreads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  // Opened from a settings thread: its skill may live in that thread's project, not on the machine.
  const linkedThread = settingsThreadForSkill(
    settingsThreads,
    environmentId,
    initialQuery,
    openedFrom,
  );
  const list = useEnvironmentQuery(
    serverEnvironment.skillList({
      environmentId,
      input: linkedThread === null ? {} : { threadId: linkedThread.id },
    }),
    m,
  );
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canDelete = useAtomValue(serverEnvironment.skillDelete.permissionAtom(environmentId));
  const canConsolidate = useAtomValue(
    serverEnvironment.skillConsolidate.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const deleteSkill = useAtomCommand(serverEnvironment.skillDelete, { reportFailure: false });
  const consolidateSkills = useAtomCommand(serverEnvironment.skillConsolidate, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [viewing, setViewing] = useState<SkillRow | null>(null);
  const [deleting, setDeleting] = useState<{ row: SkillRow; busy: boolean } | null>(null);

  const settingsThreadOf = (skill: SkillRow) =>
    settingsThreadForSkill(settingsThreads, environmentId, skill.name, openedFrom);
  const enabled = settings?.skillsEnabled ?? false;
  const syncRole = settings?.skillLibrarySyncRole ?? "secondary";
  const searching = query.trim() !== "";
  const rows = collectSkillRows(list.data?.providers ?? []);
  const groups = filterSkillGroups(groupSkillRows(rows), query);

  const originLabel = (origin: SkillOriginKind) => {
    switch (origin) {
      case "central":
        return gt`Central`;
      case "project":
        return gt`Project`;
      case "agent":
        return gt`Agent`;
      case "local":
        return gt`Local`;
    }
  };

  const runConsolidate = async () => {
    setConsolidating(true);
    const result = await consolidateSkills({ environmentId, input: {} });
    setConsolidating(false);
    if (result._tag === "Success") {
      list.refresh();
      toastManager.add({
        type: result.value.conflicts.length > 0 ? "warning" : "success",
        title: gt`Personal skills consolidated`,
        description:
          result.value.conflicts.length > 0
            ? gt`Moved ${{ moved: result.value.moved }}, linked ${{ linked: result.value.linked }}, kept ${{ conflicts: result.value.conflicts.length }} differing copies untouched.`
            : gt`Moved ${{ moved: result.value.moved }} and linked ${{ linked: result.value.linked }} into the central library.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Couldn't consolidate skills`,
      description: formatEnvironmentQueryError(result.cause, m),
    });
  };

  const toggleGroup = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const confirmDelete = async () => {
    if (deleting === null) return;
    const { row } = deleting;
    setDeleting({ row, busy: true });
    const result = await deleteSkill({ environmentId, input: { path: row.path } });
    setDeleting(null);
    if (result._tag === "Success") list.refresh();
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't move ${{ skill: row.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : {
            type: "success",
            title: isTrashedSkill(row.path)
              ? gt`Restored disabled`
              : gt`Moved to trash ${{ skill: row.name }}`,
          },
    );
  };

  const emptyRow =
    list.data === null && list.error !== null ? (
      <SettingsRow
        title={<T>Couldn't read your agents' skills</T>}
        description={<span role="alert">{list.error}</span>}
        control={
          <Button variant="outline" size="sm" onClick={() => list.refresh()}>
            <T>Try again</T>
          </Button>
        }
      />
    ) : list.data === null ? (
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            <Spinner size="sm" tone="muted" />
            <T>Reading your agents' skills…</T>
          </span>
        }
        role="status"
        aria-live="polite"
        aria-busy="true"
      />
    ) : rows.length === 0 ? (
      <SettingsRow
        title={<T>No skills found</T>}
        description={<T>None of your agents reports an installed skill on this environment.</T>}
      />
    ) : groups.length === 0 ? (
      <SettingsRow
        title={<T>No skills match</T>}
        description={<T>Try a different word from a skill's name or description.</T>}
      />
    ) : null;

  return (
    <SettingsPageContainer>
      <SettingsSection id="skills" title={gt`Skills`} hideTitle>
        <SettingsRow
          {...setting("skills-enabled")}
          description={gt`When off, T3 skips skills for every agent. Providers may still load their own built-in skills.`}
          control={
            <Switch
              aria-label={gt`Send skills to agents`}
              checked={enabled}
              disabled={!canWriteSettings || settings === null || saving}
              onCheckedChange={(checked) => {
                setSaving(true);
                void updateSettings({
                  environmentId,
                  input: { patch: { skillsEnabled: Boolean(checked) } },
                }).finally(() => setSaving(false));
              }}
            />
          }
        />
        <SettingsRow
          title={gt`Primary sync source`}
          description={gt`Primary machines sync personal skills two-way with each other. Secondary machines pull from the primaries.`}
          control={
            <Switch
              aria-label={gt`Primary sync source`}
              checked={syncRole === "primary"}
              disabled={!canWriteSettings || settings === null || saving}
              onCheckedChange={(checked) => {
                setSaving(true);
                void updateSettings({
                  environmentId,
                  input: {
                    patch: { skillLibrarySyncRole: checked ? "primary" : "secondary" },
                  },
                }).finally(() => setSaving(false));
              }}
            />
          }
        />
        <SettingsRow
          title={gt`Consolidate personal skills`}
          description={gt`Move local personal skills from agent folders into the single central library and link them back.`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!canConsolidate || consolidating}
              onClick={() => void runConsolidate()}
            >
              {consolidating ? <Spinner size="sm" /> : null}
              <T>Consolidate</T>
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection id="installed-skills" title={gt`Installed skills`}>
        <div className="flex flex-col gap-2 px-4 py-3">
          <Input
            type="search"
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={gt`Search skills`}
            placeholder={gt`Search skills`}
          />
        </div>
        {emptyRow}
        {groups.map((group) => {
          const open = searching || expanded.has(group.key);
          return (
            <div key={group.key} className="px-2 py-1">
              <CollapsibleSectionHeader
                expanded={open}
                accessory={<span className="text-xs tabular-nums">{group.skills.length}</span>}
                onClick={() => toggleGroup(group.key)}
              >
                {group.key === "" ? <T>Other</T> : group.label}
              </CollapsibleSectionHeader>
              {open ? (
                <ul>
                  {group.skills.map((skill) => (
                    <li
                      key={skill.path}
                      className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/25"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm leading-5 font-medium">{skill.name}</p>
                          <span className="shrink-0 text-2xs leading-4 text-muted-foreground">
                            {originLabel(skill.origin)}
                          </span>
                        </div>
                        {skill.description === undefined ? null : (
                          <p className="truncate text-xs leading-5 text-muted-foreground">
                            {skill.description}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <OpenSettingsThreadButton thread={settingsThreadOf(skill)} />
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={gt`View ${{ skill: skill.name }}`}
                          onClick={() => setViewing(skill)}
                        >
                          <T>View</T>
                        </Button>
                        {skill.deletable && canDelete ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={
                              isTrashedSkill(skill.path)
                                ? gt`Restore`
                                : gt`Delete ${{ skill: skill.name }}`
                            }
                            onClick={() => setDeleting({ row: skill, busy: false })}
                          >
                            {isTrashedSkill(skill.path) ? <T>Restore</T> : <T>Delete…</T>}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </SettingsSection>

      <Dialog
        open={viewing !== null}
        onOpenChange={(next) => {
          if (!next) setViewing(null);
        }}
      >
        <DialogPopup className="max-w-3xl">
          {viewing === null ? null : (
            <SkillViewer
              key={viewing.path}
              environmentId={environmentId}
              row={viewing}
              settingsThread={settingsThreadOf(viewing)}
              canDelete={viewing.deletable && canDelete}
              onDelete={() => {
                setViewing(null);
                setDeleting({ row: viewing, busy: false });
              }}
            />
          )}
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next && deleting?.busy !== true) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          {deleting === null ? null : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {isTrashedSkill(deleting.row.path)
                    ? gt`Restore disabled?`
                    : gt`Delete ${{ skill: deleting.row.name }}?`}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {isTrashedSkill(deleting.row.path) ? (
                    <T>The skill will stay disabled.</T>
                  ) : (
                    <T>
                      Move this folder to Trash for every provider that shares it. You can restore
                      it here.
                    </T>
                  )}
                </AlertDialogDescription>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {skillFolder(deleting.row.path)}
                </p>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose
                  disabled={deleting.busy}
                  render={<Button variant="outline" disabled={deleting.busy} />}
                >
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button
                  variant="destructive"
                  disabled={deleting.busy}
                  onClick={() => void confirmDelete()}
                >
                  {deleting.busy && <Spinner size="sm" />}
                  {isTrashedSkill(deleting.row.path) ? <T>Restore</T> : <T>Move to Trash</T>}
                </Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}

function OpenSettingsThreadButton({ thread }: { readonly thread: EnvironmentThreadShell | null }) {
  const navigate = useNavigate();
  if (thread === null) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        })
      }
    >
      <T>Open settings thread</T>
    </Button>
  );
}

function SkillViewer({
  environmentId,
  row,
  settingsThread,
  canDelete,
  onDelete,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: SkillRow;
  readonly settingsThread: EnvironmentThreadShell | null;
  readonly canDelete: boolean;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [file, setFile] = useState<string | undefined>(undefined);
  const skillQuery = useEnvironmentQuery(
    serverEnvironment.skillRead({ environmentId, input: { path: row.path } }),
    m,
  );
  const fileQuery = useEnvironmentQuery(
    file === undefined
      ? null
      : serverEnvironment.skillRead({ environmentId, input: { path: row.path, file } }),
    m,
  );
  const shown = file === undefined ? skillQuery : fileQuery;
  const files = skillQuery.data?.files ?? [];

  return (
    <>
      <DialogHeader>
        <DialogTitle>{row.name}</DialogTitle>
        {row.description === undefined ? null : (
          <DialogDescription>{row.description}</DialogDescription>
        )}
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <p className="font-mono text-xs break-all text-muted-foreground">{row.path}</p>
          {files.length > 1 ? (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Files`}>
              {files.map((entry) => {
                const isSkillFile = entry.path === "SKILL.md";
                const active = isSkillFile ? file === undefined : file === entry.path;
                return (
                  <Button
                    key={entry.path}
                    size="xs"
                    variant={active ? "secondary" : "outline"}
                    aria-pressed={active}
                    onClick={() => setFile(isSkillFile ? undefined : entry.path)}
                  >
                    <span className="font-mono">{entry.path}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}
          {shown.data === null ? (
            shown.error === null ? (
              <p
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Spinner size="sm" tone="muted" />
                <T>Loading…</T>
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-sm text-destructive-foreground">
                  {shown.error}
                </p>
                <Button variant="outline" size="sm" onClick={() => shown.refresh()}>
                  <T>Try again</T>
                </Button>
              </div>
            )
          ) : shown.data.binary ? (
            <p className="text-sm text-muted-foreground">
              <T>This file isn't text, so it can't be shown here.</T>
            </p>
          ) : (
            <>
              {/\.(md|markdown)$/i.test(shown.data.file) ? (
                <ChatMarkdown text={stripFrontmatter(shown.data.content)} cwd={undefined} />
              ) : (
                <pre className="font-mono text-xs break-words whitespace-pre-wrap">
                  {shown.data.content}
                </pre>
              )}
              {shown.data.truncated ? (
                <p className="text-xs text-muted-foreground">
                  <T>This file is large, so only the start is shown.</T>
                </p>
              ) : null}
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <OpenSettingsThreadButton thread={settingsThread} />
        {canDelete ? (
          <Button variant="outline" onClick={onDelete}>
            {isTrashedSkill(row.path) ? <T>Restore</T> : <T>Delete…</T>}
          </Button>
        ) : null}
        <DialogClose render={<Button />}>
          <T>Close</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
