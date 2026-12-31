import {
  CircleDotIcon,
  LayoutTemplateIcon,
  PanelRightIcon,
  SquareMenuIcon,
  Maximize2Icon,
  Minimize2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { part, plural, useGT } from "gt-react";
import { memo, type ReactNode, useLayoutEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { requestWorkspaceContentFocus } from "~/lib/workspaceFocus";

import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import { PopoverCreateHandle, PopoverTrigger } from "../ui/popover";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Matches the right inset of `ThreadPanelHeaderControl`. */
const THREAD_PANEL_HEADER_INSET_PX = 12;

/** Beads in the thread header, present only while the project has a Beads database. */
export interface BeadsHeaderControl {
  readonly open: boolean;
  readonly openCount: number;
  /** Beads is not running, so the icon warns instead. */
  readonly unhealthy: boolean;
  readonly onToggle: () => void;
}

export interface PanelLayoutControlsProps {
  beads?: BeadsHeaderControl | null;
  showBeadsControl?: boolean;
  showThreadPanelControl?: boolean;
  showThreadPageControl?: boolean;
  showRightPanelControl?: boolean;
  threadPageAvailable: boolean;
  threadPageOpen: boolean;
  /** The page changed since the reader last had it open. */
  threadPageUpdated?: boolean;
  /** Questions on the page that wait for the reader. */
  threadPageQuestions?: number;
  threadPanelOpen: boolean;
  threadPanelPresentation: ThreadPanelPresentation;
  threadPanelPopoverHandle?: ReturnType<typeof PopoverCreateHandle>;
  threadPanelShortcutLabel: string | null;
  rightPanelAvailable: boolean;
  rightPanelOpen: boolean;
  rightPanelShortcutLabel: string | null;
  rightPanelUnavailableLabel?: string;
  onToggleThreadPage: () => void;
  onToggleThreadPanel: () => void;
  onToggleRightPanel: () => void;
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  beads = null,
  showBeadsControl = true,
  showThreadPanelControl = true,
  showThreadPageControl = true,
  showRightPanelControl = true,
  threadPageAvailable,
  threadPageOpen,
  threadPageUpdated = false,
  threadPageQuestions = 0,
  threadPanelOpen,
  threadPanelPresentation,
  threadPanelPopoverHandle,
  threadPanelShortcutLabel,
  rightPanelAvailable,
  rightPanelOpen,
  rightPanelShortcutLabel,
  rightPanelUnavailableLabel,
  onToggleThreadPage,
  onToggleThreadPanel,
  onToggleRightPanel,
}: PanelLayoutControlsProps) {
  const gt = useGT();
  const ownerDocument = useOwnerWindow().document;
  const closeFromPanelByPointer = useRef(false);
  const threadPanelToggle = (
    <Toggle
      className="relative shrink-0 [-webkit-app-region:no-drag]"
      pressed={threadPanelOpen}
      onPressedChange={threadPanelPresentation === "popover" ? undefined : onToggleThreadPanel}
      aria-label={gt`Toggle thread details panel`}
      variant="ghost"
      size="sm"
    >
      <SquareMenuIcon className="size-4" />
    </Toggle>
  );
  const threadPanelControl = (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" data-thread-panel-toggle />}
      label={
        threadPanelShortcutLabel
          ? gt`Toggle thread details (${{ shortcut: threadPanelShortcutLabel }})`
          : gt`Toggle thread details`
      }
      side="bottom"
    >
      {threadPanelPresentation === "popover" ? (
        <PopoverTrigger handle={threadPanelPopoverHandle} render={threadPanelToggle} />
      ) : (
        threadPanelToggle
      )}
    </SharedTooltipTrigger>
  );

  const threadPageQuestionsLabel =
    threadPageQuestions > 0
      ? gt`Thread page, ${plural(
          { count: threadPageQuestions },
          {
            one: part`${{ count: threadPageQuestions }} question waits for you`,
            other: part`${{ count: threadPageQuestions }} questions wait for you`,
          },
        )}`
      : null;
  const hasRightPanelControls =
    (showBeadsControl && beads !== null) || showThreadPageControl || showRightPanelControl;

  return (
    <div
      className="flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]"
      data-panel-layout-controls
    >
      {showThreadPanelControl ? threadPanelControl : null}
      {showThreadPanelControl && hasRightPanelControls ? (
        <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border/70" />
      ) : null}
      {showBeadsControl && beads !== null ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          label={gt`Beads`}
          side="bottom"
        >
          <Toggle
            className="relative shrink-0 [-webkit-app-region:no-drag]"
            pressed={beads.open}
            onPressedChange={beads.onToggle}
            aria-label={
              beads.openCount > 0 ? gt`Beads, ${{ count: beads.openCount }} open` : gt`Beads`
            }
            data-beads-toggle
            variant="ghost"
            size="sm"
          >
            {beads.unhealthy ? (
              <TriangleAlertIcon className="size-4 text-warning" aria-hidden />
            ) : (
              <CircleDotIcon className="size-4" aria-hidden />
            )}
            {beads.openCount > 0 ? (
              <span className="font-mono text-xs tabular-nums">{beads.openCount}</span>
            ) : null}
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
      {showThreadPageControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          label={
            !threadPageAvailable
              ? gt`Thread page is unavailable`
              : (threadPageQuestionsLabel ??
                (threadPageUpdated ? gt`Thread page (updated)` : gt`Thread page`))
          }
          side="bottom"
        >
          <Toggle
            className="relative shrink-0 [-webkit-app-region:no-drag]"
            pressed={threadPageOpen}
            onPressedChange={onToggleThreadPage}
            aria-label={threadPageQuestionsLabel ?? gt`Toggle thread page`}
            variant="ghost"
            size="sm"
            disabled={!threadPageAvailable}
          >
            <span className="relative flex">
              <LayoutTemplateIcon className="size-4" />
              {/* desktop-only: the phone's page button opens the page fresh each visit, so it does not say what changed */}
              {threadPageUpdated ? (
                <span
                  className="absolute -top-px -right-0.75 size-1.5 rounded-full bg-info"
                  aria-hidden
                />
              ) : null}
            </span>
            {threadPageQuestions > 0 ? (
              <span className="font-mono text-xs tabular-nums">{threadPageQuestions}</span>
            ) : null}
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
      {showRightPanelControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          label={
            rightPanelAvailable
              ? rightPanelShortcutLabel
                ? gt`Toggle right panel (${{ shortcut: rightPanelShortcutLabel }})`
                : gt`Toggle right panel`
              : (rightPanelUnavailableLabel ?? gt`Right panel is unavailable`)
          }
          side="bottom"
        >
          <Toggle
            className="shrink-0 [-webkit-app-region:no-drag]"
            pressed={rightPanelOpen}
            onPointerDown={() => {
              // The press moves focus onto this button, so read where it was first.
              closeFromPanelByPointer.current =
                rightPanelOpen &&
                ownerDocument.activeElement?.closest('[data-workspace-area="panel"]') != null;
            }}
            onPressedChange={(_pressed, { event }) => {
              // Not `instanceof MouseEvent`: a click in a thread pop-out is that window's event.
              const isPointerClick =
                "detail" in event && typeof event.detail === "number" && event.detail > 0;
              const shouldFocusChat = isPointerClick && closeFromPanelByPointer.current;
              closeFromPanelByPointer.current = false;
              onToggleRightPanel();
              if (shouldFocusChat) requestWorkspaceContentFocus(ownerDocument);
            }}
            aria-label={gt`Toggle right panel`}
            data-right-panel-toggle
            variant="ghost"
            size="sm"
            disabled={!rightPanelAvailable}
          >
            <PanelRightIcon className="size-4" />
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
});

export const RightPanelMaximizeControl = memo(function RightPanelMaximizeControl({
  maximized,
  onToggle,
  shortcutLabel,
}: {
  maximized: boolean;
  onToggle: () => void;
  shortcutLabel: string | null;
}) {
  const gt = useGT();
  const label = maximized ? gt`Restore panel size` : gt`Maximize panel`;
  const tooltipLabel = shortcutLabel
    ? maximized
      ? gt`Restore panel size (${{ shortcut: shortcutLabel }})`
      : gt`Maximize panel (${{ shortcut: shortcutLabel }})`
    : label;
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          className="shrink-0 [-webkit-app-region:no-drag]"
          pressed={maximized}
          onPressedChange={onToggle}
          aria-label={label}
          variant="ghost"
          size="sm"
        >
          {maximized ? <Minimize2Icon className="size-4" /> : <Maximize2Icon className="size-4" />}
        </Toggle>
      }
      label={tooltipLabel}
      side="bottom"
    />
  );
});

/** The thread panel toggle on a header whose right side the inline right panel covers. */
export function ThreadPanelHeaderControl(props: PanelLayoutControlsProps) {
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  return (
    <div
      className={cn(
        "absolute top-[var(--workspace-controls-top)] right-[calc(env(safe-area-inset-right)+0.75rem)] z-50 flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      <PanelLayoutControls
        {...props}
        showBeadsControl={false}
        showThreadPageControl={false}
        showRightPanelControl={false}
      />
    </div>
  );
}

/** The window's top-right panel controls, with the maximize toggle while the panel is open. */
export function WorkspaceTitlebarControls(props: {
  readonly showMaximizeControl: boolean;
  readonly rightPanelOpen: boolean;
  readonly animationsActive: boolean;
  readonly maximized: boolean;
  readonly onToggleMaximized: () => void;
  readonly maximizeShortcutLabel: string | null;
  readonly children: ReactNode;
}) {
  const { rightPanelOpen, maximized } = props;
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const previous = useRef({ rightPanelOpen, maximized });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the toggle's slide before the commit that swapped it in paints; the animation is cancelled on change or unmount.
  useLayoutEffect(() => {
    const { rightPanelOpen: wasOpen, maximized: wasMaximized } = previous.current;
    previous.current = { rightPanelOpen, maximized };
    if (!wasOpen || rightPanelOpen || wasMaximized) return;
    const toggle = controlsRef.current?.querySelector("[data-thread-panel-toggle]");
    const panel = toggle?.ownerDocument.querySelector("[data-preview-panel-mode='inline']");
    const timing = panel?.getAnimations()[0]?.effect?.getTiming();
    if (!toggle || !panel || !timing) return;
    // The header's toggle was just removed, so slide this one in from where it sat.
    const headerRight = panel.getBoundingClientRect().left - THREAD_PANEL_HEADER_INSET_PX;
    const offset = headerRight - toggle.getBoundingClientRect().right;
    const animation = toggle.animate(
      [{ transform: `translateX(${offset}px)` }, { transform: "none" }],
      { ...timing, easing: getComputedStyle(panel).transitionTimingFunction },
    );
    return () => animation.cancel();
  }, [rightPanelOpen, maximized]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the fixed titlebar controls via ResizeObserver and exposes their width to the chat header and right panel tabbar
  useLayoutEffect(() => {
    const element = controlsRef.current;
    const host = element?.closest<HTMLElement>("[data-workspace-layout]");
    if (!element || !host) return;
    const sync = () => {
      const width = Math.ceil(element.getBoundingClientRect().width);
      host.style.setProperty("--workspace-titlebar-controls-inset", `calc(${width}px + 0.75rem)`);
      host.style.setProperty(
        "--workspace-titlebar-controls-no-drag-width",
        `calc(${width}px + 0.25rem)`,
      );
    };
    sync();
    const stopObserving = observeResize(element, sync);
    return () => {
      stopObserving();
      host.style.removeProperty("--workspace-titlebar-controls-inset");
      host.style.removeProperty("--workspace-titlebar-controls-no-drag-width");
    };
  }, []);

  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  return (
    <div
      ref={controlsRef}
      className={cn(
        "pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-1 [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      {props.showMaximizeControl ? (
        <span
          aria-hidden={!props.rightPanelOpen}
          // Fading out on close would show it beside the thread details toggle that replaces it.
          className={cn(
            "flex shrink-0",
            props.rightPanelOpen &&
              props.animationsActive &&
              "motion-safe:transition-opacity motion-safe:duration-(--panel-animation-duration) motion-safe:ease-out",
            props.rightPanelOpen
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none absolute right-full mr-1 opacity-0",
          )}
          inert={!props.rightPanelOpen}
        >
          <RightPanelMaximizeControl
            maximized={props.maximized}
            onToggle={props.onToggleMaximized}
            shortcutLabel={props.maximizeShortcutLabel}
          />
        </span>
      ) : null}
      <div className="pointer-events-auto flex h-full items-center">{props.children}</div>
    </div>
  );
}
