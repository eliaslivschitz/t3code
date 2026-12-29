import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { collectSkillRows } from "@t3tools/client-runtime/skill-library";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { searchSettingsThreads } from "@t3tools/client-runtime/state/settings-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { SettingsThread } from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon, MessageSquareCodeIcon } from "lucide-react";
import { useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PageEmptyState } from "../PageEmptyState";
import { RelativeTime } from "../RelativeTime";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { useSearchableSetting } from "./settingsSearch";

/** Settings → Settings threads: the conversations kept out of the thread lists, on every machine. */
export function SettingsThreadsPanel() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting()("settings-threads");
  const threads = useAtomValue(environmentThreadShells.settingsThreadsAtom);
  const { environments } = useEnvironments();
  const { setThreadSettings } = useThreadActions();
  const [query, setQuery] = useState("");
  const [linking, setLinking] = useState<EnvironmentThreadShell | null>(null);

  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const shown = searchSettingsThreads(threads, query, (id) => labels.get(id) ?? null);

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
                onLink={() => setLinking(thread)}
                onSave={(settingsThread) => void save(thread, settingsThread)}
              />
            ))}
          </ul>
        )}
      </SettingsSection>
      <Dialog
        open={linking !== null}
        onOpenChange={(open) => {
          if (!open) setLinking(null);
        }}
      >
        <DialogPopup>
          {linking === null ? null : (
            <LinkSkillForm
              key={linking.id}
              thread={linking}
              onSave={(skillName) => {
                setLinking(null);
                void save(linking, { skillName });
              }}
            />
          )}
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}

function SettingsThreadRow({
  thread,
  environmentLabel,
  onLink,
  onSave,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentLabel: string | null;
  readonly onLink: () => void;
  readonly onSave: (settingsThread: SettingsThread | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const status = resolveThreadStatusPill({ thread });
  const skillName = thread.settingsThread?.skillName;
  return (
    <li className="flex items-center gap-1 rounded-md hover:bg-muted/25">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
          })
        }
      >
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            status?.dotClass ?? "bg-muted-foreground/30",
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span
              dir={textDirection(thread.title)}
              className="truncate text-sm leading-5 font-medium"
            >
              {thread.title}
            </span>
            {skillName ? (
              <Badge variant="secondary" size="sm" className="max-w-1/2 shrink-0">
                <span className="truncate">{skillName}</span>
              </Badge>
            ) : null}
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
      </button>
      {canOperate ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Actions for ${{ title: thread.title }}`}
              />
            }
          >
            <EllipsisIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onLink}>
              <T>Link skill</T>
            </MenuItem>
            {skillName ? (
              <MenuItem onClick={() => onSave({})}>
                <T>Remove skill link</T>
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

function LinkSkillForm({
  thread,
  onSave,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly onSave: (skillName: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [skillName, setSkillName] = useState(thread.settingsThread?.skillName ?? "");
  const list = useEnvironmentQuery(
    serverEnvironment.skillList({ environmentId: thread.environmentId, input: {} }),
    m,
  );
  const names = [
    ...new Set(collectSkillRows(list.data?.providers ?? []).map((row) => row.name)),
  ].toSorted((left, right) => left.localeCompare(right));
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Link skill</T>
        </DialogTitle>
        <DialogDescription>
          <T>The skill's settings get a button that opens this thread.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <CatalogCombobox
          items={names.map((name) => ({ id: name, name }))}
          value={skillName}
          onChange={setSkillName}
          disabled={list.data === null}
          label={gt`Skill`}
          placeholder={
            list.data === null && list.error === null ? gt`Loading skills…` : gt`Search skills`
          }
          empty={<T>No skills found</T>}
        />
        {list.data === null && list.error !== null ? (
          <p role="alert" className="pt-2 text-sm text-destructive-foreground">
            {list.error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter variant="bare">
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button disabled={skillName === ""} onClick={() => onSave(skillName)}>
          <T>Save</T>
        </Button>
      </DialogFooter>
    </>
  );
}
