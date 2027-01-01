import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { lifecycleHookFlows, type LifecycleHookSettings } from "@t3tools/contracts/lifecycleHooks";
import type { PristineThreadTool } from "@t3tools/contracts/threadPrivacy";
import { msg, useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { isAppSymbolName } from "../../components/ui/AppSymbol";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetPane } from "../../components/ui/SheetPane";
import {
  useEnvironmentSupportsStandingThreads,
  useThreadSettingsPlacement,
  useThreadShell,
} from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useThreadListActions } from "../home/useThreadListActions";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { useOpenInDevinRow } from "./ThreadHeader";
import { useThreadTerminalControls } from "./useThreadTerminalControls";
import { useThreadCanvasLook } from "./useThreadCanvasLook";

const PRISTINE_TOOL_LABELS: Record<PristineThreadTool, string> = {
  browser: msg("Browser"),
  device: msg("Devices"),
  mcp: msg("MCP servers"),
};

type ActionItem = Extract<AppBarMenuItem, { readonly onPress: () => void }>;

const flattenItems = (items: ReadonlyArray<AppBarMenuItem>): ActionItem[] =>
  items.flatMap((item) => ("items" in item ? flattenItems(item.items) : [item]));

// These stay in this inspector; every other row opens a route over it.
const IN_PLACE_ITEM_IDS = new Set([
  "thread-pipeline",
  "thread-files",
  "thread-agents",
  "thread-settings-placement",
  "git-more",
]);

/** The saved thread's actions, the inspector pane that replaces the header's menu. */
export function ThreadActionsPane(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly gitControls: ThreadGitControlsProps;
  /** The folder Devin opens. */
  readonly cwd: string | null;
  readonly worktreePath: string | null;
  readonly onOpenFiles: (() => void) | null;
  readonly onOpenAgents: (() => void) | null;
  readonly studio?: {
    readonly context?:
      | {
          readonly id: ThreadId;
          readonly project: ProjectId;
          readonly model: string;
          readonly status: string | null;
          readonly hooks: LifecycleHookSettings | undefined;
        }
      | undefined;
    readonly shown: boolean;
    readonly onPress: () => void;
  } | null;
  readonly sideChats?: {
    readonly shown: boolean;
    readonly onToggle: () => void;
  } | null;
  readonly backgroundWork?: {
    readonly shown: boolean;
    readonly onToggle: () => void;
  } | null;
  readonly mergeBack: {
    readonly targetTitle: string | null;
    readonly onPress: () => void;
  } | null;
  /** These two are for T3 Lite, which has no settings to open them from. */
  readonly onOpenConnections: (() => void) | null;
  readonly onOpenPhoneAssistant: (() => void) | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canvas = useThreadCanvasLook(props.threadId);
  const context = props.studio?.context;
  const [expandedThread, expand] = useState<ThreadId | null>(null);
  const expanded = context && expandedThread === context.id;
  const hooks =
    expanded && context.hooks
      ? lifecycleHookFlows(context.hooks).filter(
          ({ scope, enabled, action }) =>
            enabled &&
            action !== "off" &&
            (scope.type === "global" ||
              (scope.type === "project"
                ? scope.projectId === context.project
                : scope.threadId === context.id)),
        )
      : [];
  const insets = useSafeAreaInsets();
  const closeInspectorSheet = use(InspectorSheetContext);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminal = useThreadTerminalControls({
    enabled: true,
    threadDetailWorktreePath: props.worktreePath,
  });
  const terminalMenu = threadTerminalMenu(terminal, messages);
  // The pane doesn't read thread-page scripts, so "No scripts" could contradict them.
  const terminalItems = terminalMenu
    ? flattenItems(terminalMenu.items).filter((item) => item.id !== "script-none")
    : [];
  const editor = useOpenInDevinRow(props.environmentId, props.cwd);
  const thread = useThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const privacy = thread?.privacy;
  const { setThreadSettings } = useThreadListActions();
  const settingsPlacement = useThreadSettingsPlacement(thread);
  const supportsStandingThreads = useEnvironmentSupportsStandingThreads(props.environmentId);

  const sections = [
    {
      id: "thread",
      title: gt`Thread`,
      items: [
        context && !props.studio?.shown
          ? {
              id: "thread-pipeline",
              title: gt`Thread pipeline`,
              icon: "arrow.triangle.branch",
              selected: expanded,
              onPress: () => expand(expanded ? null : context.id),
            }
          : props.studio
            ? {
                id: "thread-studio",
                title: props.studio.shown ? gt`Show chat` : canvas.title,
                icon: canvas.icon,
                selected: props.studio.shown,
                onPress: props.studio.onPress,
              }
            : null,
        thread !== null && settingsPlacement !== null
          ? {
              id: "thread-settings-placement",
              title:
                settingsPlacement === "list"
                  ? gt`Move to Settings threads`
                  : gt`Return to thread list`,
              icon: settingsPlacement === "list" ? "gearshape" : "arrow.uturn.backward",
              disabled: !canOperate,
              onPress: () =>
                void setThreadSettings(thread, settingsPlacement === "list" ? {} : null),
            }
          : null,
        thread !== null && settingsPlacement === "list" && supportsStandingThreads
          ? {
              id: "thread-project-page",
              title: gt`Move to Operations`,
              icon: "folder",
              disabled: !canOperate,
              onPress: () => void setThreadSettings(thread, { standing: true }),
            }
          : null,
        props.onOpenAgents
          ? {
              id: "thread-agents",
              title: gt`Agents`,
              icon: "person.2",
              onPress: props.onOpenAgents,
            }
          : null,
        props.sideChats
          ? {
              id: "thread-side-chats",
              title: messages(msg("Side chats")),
              icon: "bubble.left.and.bubble.right",
              selected: props.sideChats.shown,
              onPress: props.sideChats.onToggle,
            }
          : null,
        props.backgroundWork
          ? {
              id: "thread-background-work",
              title: gt`Background work`,
              icon: "terminal",
              selected: props.backgroundWork.shown,
              onPress: props.backgroundWork.onToggle,
            }
          : null,
        props.mergeBack
          ? {
              id: "thread-merge-back",
              title: props.mergeBack.targetTitle
                ? gt`Merge back to ${{ title: props.mergeBack.targetTitle }}`
                : gt`Merge back to source`,
              icon: PullRequestGlyph.merged,
              subtitle: gt`Bring this thread's latest turn into its source`,
              disabled: !canOperate,
              onPress: props.mergeBack.onPress,
            }
          : null,
      ].filter((item) => item !== null),
    },
    ...(props.onOpenConnections
      ? [
          {
            id: "connection",
            title: gt`Connection`,
            items: [
              {
                id: "tailscale",
                title: "Tailscale",
                icon: "link",
                onPress: props.onOpenConnections,
              },
            ],
          },
        ]
      : []),
    ...(props.onOpenPhoneAssistant
      ? [
          {
            id: "phone",
            title: gt`Phone`,
            items: [
              {
                id: "phone-assistant",
                title: gt`Phone assistant`,
                icon: "waveform",
                subtitle: gt`Open T3 with the phone's assistant button`,
                onPress: props.onOpenPhoneAssistant,
              },
            ],
          },
        ]
      : []),
    {
      id: "workspace",
      title: gt`Workspace`,
      items: [
        props.onOpenFiles
          ? {
              id: "thread-files",
              title: gt`Open files`,
              icon: "folder",
              disabled: !props.gitControls.canOpenFiles,
              onPress: props.onOpenFiles,
            }
          : null,
        editor ? { id: "thread-editor", ...editor } : null,
      ].filter((item) => item !== null),
    },
    ...(gitMenu ? [{ id: "git", title: gitMenu.title, items: flattenItems(gitMenu.items) }] : []),
    ...(terminalMenu
      ? [
          {
            id: "terminal",
            title: terminalMenu.title,
            // The menu lists only live sessions, and none while they load: with none, this opens
            // the default terminal for a reader or after it exited, in place of another shell.
            items:
              terminal.terminalSessions.length === 0
                ? [
                    {
                      id: "terminal-open",
                      title: gt`Open terminal`,
                      icon: "terminal",
                      onPress: () => terminal.onOpenTerminal(),
                    },
                    ...terminalItems.filter((item) => item.id !== "terminal-new"),
                  ]
                : terminalItems,
          },
        ]
      : []),
  ].filter((section) => section.items.length > 0);

  // A route opened over the compact sheet waits for the sheet to close.
  const press = (item: ActionItem) => {
    if (closeInspectorSheet === null || IN_PLACE_ITEM_IDS.has(item.id)) item.onPress();
    else closeInspectorSheet(item.onPress);
  };
  const row = (item: ActionItem) => {
    const icon = item.icon !== undefined && isAppSymbolName(item.icon) ? item.icon : undefined;
    return item.id === "git-status" ? (
      <ListRowLayout key={item.id} icon={icon} label={item.title} description={item.subtitle} />
    ) : (
      <ListActionRow
        key={item.id}
        icon={icon}
        label={item.title}
        description={item.subtitle}
        detail={item.selected ? gt({ context: "activity bar state" })`Shown` : undefined}
        disabled={item.disabled}
        tone={item.destructive ? "danger" : "default"}
        onPress={() => press(item)}
      />
    );
  };

  return (
    <SheetPane surface="screen">
      <AppBar title={gt`Thread actions`} />
      <ScreenContent insetHorizontal>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-2 pb-6"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {privacy ? (
            <ListSection title={gt`Private thread`}>
              <ListRowLayout
                icon="eye.slash"
                label={privacy.mode === "pristine" ? gt`Pristine` : gt`Incognito`}
                description={
                  privacy.mode === "pristine"
                    ? gt`No memory or instructions`
                    : gt`No memory, deleted when closed`
                }
              />
              {privacy.mode === "pristine" ? (
                <ListRowLayout
                  label={gt`Integrations`}
                  description={
                    privacy.tools.length === 0
                      ? "0"
                      : privacy.tools.map((tool) => messages(PRISTINE_TOOL_LABELS[tool])).join(", ")
                  }
                />
              ) : null}
            </ListSection>
          ) : null}
          {sections.map((section) => (
            <ListSection key={section.id} title={section.title}>
              {section.items.map((item) =>
                item.id === "thread-pipeline" && expanded && context ? (
                  <View key={item.id}>
                    {row(item)}
                    <ListRowLayout label={gt`Model`} description={context.model} />
                    <ListRowLayout
                      label={gt`Latest run`}
                      description={context.status ?? gt`No runs yet`}
                    />
                    {context.hooks ? (
                      hooks.length ? (
                        hooks.map((hook) => (
                          <ListRowLayout
                            key={hook.id}
                            label={hook.name}
                            description={
                              hook.scope.type === "thread"
                                ? gt`This thread`
                                : hook.scope.type === "project"
                                  ? gt`Project`
                                  : gt`All threads`
                            }
                          />
                        ))
                      ) : (
                        <ListRowLayout label={gt`No enabled hooks for this thread`} />
                      )
                    ) : null}
                    <ListActionRow
                      icon={canvas.icon}
                      label={gt`Edit on the canvas`}
                      description={gt`Changes here affect only this thread.`}
                      onPress={() =>
                        props.studio &&
                        press({
                          id: "thread-studio",
                          title: canvas.title,
                          onPress: props.studio.onPress,
                        })
                      }
                    />
                  </View>
                ) : (
                  row(item)
                ),
              )}
            </ListSection>
          ))}
        </ScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
