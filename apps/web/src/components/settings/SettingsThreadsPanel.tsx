import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { collectSkillRows } from "@t3tools/client-runtime/skill-library";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  hasSettingsThreadFeatureMetadata,
  normalizeSettingsThread,
  searchSettingsThreads,
  settingsThreadDisplayTitle,
} from "@t3tools/client-runtime/state/settings-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  SETTINGS_THREAD_PAGE_IDS,
  type SettingsThread,
  type SettingsThreadPageId,
} from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { ChevronRightIcon, EllipsisIcon, MessageSquareCodeIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import {
  threadUndoLabel,
  threadUndoNoticeSummary,
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PageEmptyState } from "../PageEmptyState";
import { RelativeTime } from "../RelativeTime";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { CatalogCombobox } from "./CatalogCombobox";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { SETTINGS_DEVICE_ONLY_PATHS } from "./SettingsScopeSentence";
import { SETTINGS_SECTION_LABELS, type SettingsPath, useSearchableSetting } from "./settingsSearch";

const NONE_OPTION_ID = "__none__";

const WEB_SETTINGS_PAGE_TARGETS: Readonly<
  Record<
    SettingsThreadPageId,
    { readonly to: SettingsPath; readonly hash?: string; readonly label: string | Msg }
  >
> = {
  general: { to: "/settings/general", label: SETTINGS_SECTION_LABELS["/settings/general"] },
  appearance: {
    to: "/settings/appearance",
    label: SETTINGS_SECTION_LABELS["/settings/appearance"],
  },
  "thread-rows": {
    to: "/settings/appearance",
    hash: "sidebar-row-layout",
    label: msg("Thread rows"),
  },
  chat: { to: "/settings/chat", label: SETTINGS_SECTION_LABELS["/settings/chat"] },
  voice: { to: "/settings/voice", label: SETTINGS_SECTION_LABELS["/settings/voice"] },
  "gemini-live": {
    to: "/settings/gemini-live",
    label: SETTINGS_SECTION_LABELS["/settings/gemini-live"],
  },
  providers: { to: "/settings/providers", label: SETTINGS_SECTION_LABELS["/settings/providers"] },
  threads: { to: "/settings/threads", label: SETTINGS_SECTION_LABELS["/settings/threads"] },
  "scheduled-tasks": {
    to: "/settings/scheduled-tasks",
    label: SETTINGS_SECTION_LABELS["/settings/scheduled-tasks"],
  },
  tools: { to: "/settings/tools", label: SETTINGS_SECTION_LABELS["/settings/tools"] },
  skills: { to: "/settings/skills", label: SETTINGS_SECTION_LABELS["/settings/skills"] },
  "api-keys": { to: "/settings/api-keys", label: SETTINGS_SECTION_LABELS["/settings/api-keys"] },
  "decision-engine": {
    to: "/settings/decision-engine",
    label: SETTINGS_SECTION_LABELS["/settings/decision-engine"],
  },
  "magic-composer": {
    to: "/settings/magic-composer",
    label: SETTINGS_SECTION_LABELS["/settings/magic-composer"],
  },
  beads: { to: "/settings/beads", label: SETTINGS_SECTION_LABELS["/settings/beads"] },
  memory: { to: "/settings/memory", label: SETTINGS_SECTION_LABELS["/settings/memory"] },
  "stall-watchdog": {
    to: "/settings/stall-watchdog",
    label: SETTINGS_SECTION_LABELS["/settings/stall-watchdog"],
  },
  hooks: { to: "/settings/hooks", label: SETTINGS_SECTION_LABELS["/settings/hooks"] },
  mcp: { to: "/settings/mcp", label: SETTINGS_SECTION_LABELS["/settings/mcp"] },
  openwa: { to: "/settings/openwa", label: SETTINGS_SECTION_LABELS["/settings/openwa"] },
  projects: { to: "/settings/projects", label: SETTINGS_SECTION_LABELS["/settings/projects"] },
  "source-control": {
    to: "/settings/source-control",
    label: SETTINGS_SECTION_LABELS["/settings/source-control"],
  },
  worktrees: { to: "/settings/worktrees", label: SETTINGS_SECTION_LABELS["/settings/worktrees"] },
  connections: {
    to: "/settings/connections",
    label: SETTINGS_SECTION_LABELS["/settings/connections"],
  },
  access: { to: "/settings/access", label: SETTINGS_SECTION_LABELS["/settings/access"] },
  maintenance: {
    to: "/settings/maintenance",
    label: SETTINGS_SECTION_LABELS["/settings/maintenance"],
  },
  labs: { to: "/settings/labs", label: SETTINGS_SECTION_LABELS["/settings/labs"] },
};

/** Settings → Settings threads: the conversations kept out of the thread lists, on every machine. */
export function SettingsThreadsPanel() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting()("settings-threads");
  const threads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const { environments } = useEnvironments();
  const { setThreadSettings } = useThreadActions();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<EnvironmentThreadShell | null>(null);

  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const shown = searchSettingsThreads(
    threads,
    query,
    (id) => labels.get(id) ?? null,
    (page) => m(WEB_SETTINGS_PAGE_TARGETS[page].label),
  );

  const save = async (thread: EnvironmentThreadShell, settingsThread: SettingsThread | null) => {
    const result = await setThreadSettings(
      scopeThreadRef(thread.environmentId, thread.id),
      settingsThread,
    );
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Failed to update thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      }),
    );
  };

  if (threads.length === 0) {
    return (
      <SettingsPageContainer className="min-h-full">
        <SettingsSection
          {...setting}
          hideTitle
          variant="plain"
          className="flex flex-1 flex-col justify-center pt-20"
        >
          <PageEmptyState
            icon={<MessageSquareCodeIcon />}
            title={gt`No settings threads yet.`}
            description={gt`Move a thread here from its actions menu.`}
          />
          <ReturnedThreadUndo className="mt-4 self-center" />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <SettingsSection {...setting}>
        <div className="px-4 py-3">
          <Input
            type="search"
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={gt`Search settings threads`}
            placeholder={gt`Search settings threads`}
          />
        </div>
        {shown.length === 0 ? (
          <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
            <T>No settings threads match.</T>
          </p>
        ) : (
          <ul className="px-2 pb-2">
            {shown.map((thread) => (
              <SettingsThreadRow
                key={`${thread.environmentId}:${thread.id}`}
                thread={thread}
                environmentLabel={labels.get(thread.environmentId) ?? null}
                onEdit={() => setEditing(thread)}
                onSave={(settingsThread) => void save(thread, settingsThread)}
              />
            ))}
          </ul>
        )}
      </SettingsSection>
      {/* Stays in view however far down the list the returned thread was. */}
      <ReturnedThreadUndo className="sticky bottom-4 z-10 self-center rounded-md border border-border bg-popover px-3 py-1.5 shadow-md" />
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogPopup>
          {editing === null ? null : (
            <EditFeatureForm
              key={`${editing.environmentId}:${editing.id}`}
              thread={editing}
              onSave={(next) => {
                setEditing(null);
                void save(editing, next);
              }}
            />
          )}
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}

/** Settings covers the sidebar, where a returned thread's undo otherwise shows. */
function ReturnedThreadUndo({ className }: { readonly className?: string }) {
  const m = useMessages();
  const notice = useThreadUndoNotice((state) => state.notice);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  if (notice?.action !== "ReturnedToList") return null;
  return (
    <p className={cn("text-xs leading-5 text-muted-foreground", className)}>
      {threadUndoNoticeSummary(notice, m)}{" "}
      <InlineButton onClick={undoLatestThreadAction}>
        {threadUndoLabel(keybindings, m)}
      </InlineButton>
    </p>
  );
}

function SettingsThreadRow({
  thread,
  environmentLabel,
  onEdit,
  onSave,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentLabel: string | null;
  readonly onEdit: () => void;
  readonly onSave: (settingsThread: SettingsThread | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const status = resolveThreadStatusPill({ thread });
  const settingsPage = thread.settingsThread?.settingsPage;
  const skillName = thread.settingsThread?.skillName;
  const displayTitle = settingsThreadDisplayTitle(thread);
  const pageLabel = settingsPage ? m(WEB_SETTINGS_PAGE_TARGETS[settingsPage].label) : null;
  const hasMetadata = hasSettingsThreadFeatureMetadata(thread.settingsThread);
  const badges = [
    pageLabel && pageLabel !== displayTitle ? pageLabel : null,
    skillName && skillName !== displayTitle && skillName !== pageLabel ? skillName : null,
  ].filter((badge): badge is string => badge !== null);
  const openThread = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  const open = settingsPage
    ? () => {
        const target = WEB_SETTINGS_PAGE_TARGETS[settingsPage];
        void navigate({
          to: target.to,
          ...(SETTINGS_DEVICE_ONLY_PATHS.has(target.to)
            ? {}
            : { search: { machine: thread.environmentId } }),
          ...(target.hash
            ? {
                hash: target.hash,
                hashScrollIntoView: false,
                state: { settingsTargetHighlight: true },
              }
            : {}),
        });
      }
    : skillName
      ? () =>
          void navigate({
            to: "/settings/skills",
            search: { machine: thread.environmentId, skill: skillName, thread: thread.id },
          })
      : openThread;
  return (
    <li className="flex items-center gap-1 rounded-md pe-1 hover:bg-muted/25">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={open}
      >
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            status?.dotClass ?? "bg-muted-foreground/30",
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              dir={textDirection(displayTitle)}
              className="truncate text-sm leading-5 font-medium"
            >
              {displayTitle}
            </span>
            {badges.map((badge) => (
              <Badge key={badge} variant="secondary" size="sm" className="max-w-1/2 shrink-0">
                <span className="truncate">{badge}</span>
              </Badge>
            ))}
          </span>
          <span className="block truncate text-xs leading-5 text-muted-foreground">
            {status ? `${m(status.label)} · ` : null}
            {environmentLabel ? `${environmentLabel} · ` : null}
            <T>
              Updated{" "}
              <Var>
                <RelativeTime timestamp={thread.updatedAt} />
              </Var>
            </T>
          </span>
        </span>
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
          aria-hidden
        />
      </button>
      <Button
        type="button"
        size="icon-sm-pill"
        variant="outline"
        title={gt`Open settings thread: ${{ title: thread.title }}`}
        aria-label={gt`Open settings thread: ${{ title: thread.title }}`}
        onClick={openThread}
      >
        <SettingsIcon className="size-4" />
      </Button>
      {canOperate ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Actions for ${{ title: displayTitle }}`}
              />
            }
          >
            <EllipsisIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onEdit}>
              <T>Edit feature</T>
            </MenuItem>
            <MenuItem onClick={openThread}>
              <T>Open thread</T>
            </MenuItem>
            {hasMetadata ? (
              <MenuItem onClick={() => onSave({})}>
                <T>Clear feature link</T>
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => onSave(null)}>
              <T>Return to thread list</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </li>
  );
}

function EditFeatureForm({
  thread,
  onSave,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly onSave: (settingsThread: SettingsThread) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [featureName, setFeatureName] = useState(thread.settingsThread?.featureName ?? "");
  const [settingsPage, setSettingsPage] = useState<string>(
    thread.settingsThread?.settingsPage ?? NONE_OPTION_ID,
  );
  const [skillName, setSkillName] = useState<string>(
    thread.settingsThread?.skillName ?? NONE_OPTION_ID,
  );
  const list = useEnvironmentQuery(
    serverEnvironment.skillList({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    }),
    m,
  );
  const names = [
    ...new Set(collectSkillRows(list.data?.providers ?? []).map((row) => row.name)),
  ].toSorted((left, right) => left.localeCompare(right));
  const pageItems = [
    { id: NONE_OPTION_ID, name: gt`None` },
    ...SETTINGS_THREAD_PAGE_IDS.map((id) => ({
      id,
      name: m(WEB_SETTINGS_PAGE_TARGETS[id].label),
    })),
  ];
  const skillItems = [
    { id: NONE_OPTION_ID, name: gt`None` },
    ...names.map((name) => ({ id: name, name })),
  ];
  const inputId = `settings-thread-feature-${thread.id}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Edit feature</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Show this thread under its feature name. Clicking the row opens the linked settings page
            or skill, and the settings button opens the thread.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="block text-sm font-medium">
              <T>Feature name</T>
            </label>
            <Input
              id={inputId}
              size="sm"
              value={featureName}
              onChange={(event) => setFeatureName(event.target.value)}
              placeholder={thread.title}
            />
          </div>
          <div className="space-y-1.5">
            <span className="block text-sm font-medium">
              <T>Settings page</T>
            </span>
            <CatalogCombobox
              items={pageItems}
              value={settingsPage}
              onChange={(next) => setSettingsPage(next || NONE_OPTION_ID)}
              label={gt`Settings page`}
              placeholder={gt`Search settings pages`}
              empty={<T>No settings pages found</T>}
              showIds={false}
            />
          </div>
          <div className="space-y-1.5">
            <span className="block text-sm font-medium">
              <T>Skill</T>
            </span>
            <CatalogCombobox
              items={skillItems}
              value={skillName}
              onChange={(next) => setSkillName(next || NONE_OPTION_ID)}
              disabled={list.data === null}
              label={gt`Skill`}
              placeholder={
                list.data === null && list.error === null ? gt`Loading skills…` : gt`Search skills`
              }
              empty={<T>No skills found</T>}
              showIds={false}
            />
            {list.data === null && list.error !== null ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                {list.error}
              </p>
            ) : null}
          </div>
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          onClick={() =>
            onSave(
              normalizeSettingsThread({
                featureName,
                settingsPage:
                  settingsPage === NONE_OPTION_ID ? "" : (settingsPage as SettingsThreadPageId),
                skillName: skillName === NONE_OPTION_ID ? "" : skillName,
              }),
            )
          }
        >
          <T>Save</T>
        </Button>
      </DialogFooter>
    </>
  );
}
