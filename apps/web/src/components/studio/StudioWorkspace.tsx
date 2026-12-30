import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  use,
  useLayoutEffect,
  useState,
} from "react";
import { T, useGT } from "gt-react";
import type { StudioPlace } from "@t3tools/client-runtime/studio/protocol";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  HistoryIcon,
  EllipsisIcon,
  FileTextIcon,
  LayoutGridIcon,
  Maximize2Icon,
  PanelLeftIcon,
  PlayIcon,
  PlusIcon,
  Redo2Icon,
  SquareIcon,
  Undo2Icon,
  WorkflowIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { observeResize } from "../../lib/observeResize";
import { StudioBrowserDialog } from "./StudioBrowserDialog";

const StudioPage = lazy(async () => ({
  default: (await import("./StudioPage")).StudioPage,
}));

type OpenStudio = (place?: StudioPlace) => boolean;
function activeChatTarget() {
  let current: OpenStudio | undefined;
  return {
    show: (place?: StudioPlace) => current?.(place) ?? false,
    attach(open: OpenStudio) {
      current = open;
      return () => {
        if (current === open) current = undefined;
      };
    },
  };
}
const ActiveChat = createContext<ReturnType<typeof activeChatTarget> | null>(null);

export function useStudioOpener() {
  const active = use(ActiveChat);
  return (place?: StudioPlace) => active?.show(place) ?? false;
}

export function useStudioTarget(available: boolean, open: OpenStudio) {
  const active = use(ActiveChat);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Route workspace commands only to the chat on screen.
  useLayoutEffect(() => {
    if (!active || !available) return;
    return active.attach(open);
  }, [active, available, open]);
}

type Slot = { node: HTMLDivElement; place?: StudioPlace | undefined };
const StudioSlot = createContext<((slot: Slot | null) => void) | null>(null);

const Toolbar = createContext<ThreadStudioControls | null>(null);

/** Reads the live Studio canvas toolbar & focus state while Thread Studio is mounted. */
export function useStudioControls() {
  return use(Toolbar);
}

/** The toolbar shares its row with the panes of the chat, so the window says nothing about its room. */
const ROOMY_WIDTH = 560;

export function ThreadStudioToolbar() {
  const gt = useGT();
  const controls = use(Toolbar);
  const [roomy, setRoomy] = useState(false);
  const measure = (node: HTMLDivElement | null) => {
    if (!node) return;
    const update = () => setRoomy(node.clientWidth >= ROOMY_WIDTH);
    update();
    return observeResize([node], update);
  };
  if (!controls) return <div className="flex-1" />;
  const record = controls.icon === "record";
  const Icon = controls.stopping
    ? SquareIcon
    : record
      ? CircleIcon
      : controls.icon === "check"
        ? CheckIcon
        : PlayIcon;
  const label = `${controls.picker} · ${controls.title}`;
  const history = controls.tools?.find((tool) => tool.id === "runs");
  const tools = controls.tools?.filter((tool) => tool.id !== "runs") ?? [];
  const everyday = [
    { label: gt`Undo`, icon: Undo2Icon, run: controls.undo, disabled: !controls.canUndo },
    { label: gt`Redo`, icon: Redo2Icon, run: controls.redo, disabled: !controls.canRedo },
    { label: gt`Fit to screen`, icon: Maximize2Icon, run: controls.fit, disabled: false },
    ...(!history && (tools.length === 0 || tools.some((t) => t.id !== "about"))
      ? [{ label: gt`Results`, icon: PanelLeftIcon, run: controls.results, disabled: false }]
      : []),
  ];
  return (
    <div
      ref={measure}
      dir="rtl"
      className="flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag]"
    >
      <div className={roomy ? "min-w-0" : "min-w-0 flex-1"}>
        {controls.pipelines?.length === 0 ? (
          <h2 className="grid min-w-0 px-1 text-start text-xs leading-tight">
            <span className="truncate font-medium">{controls.title}</span>
            <span className="truncate text-3xs text-muted-foreground">{controls.picker}</span>
          </h2>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full"
            dir="rtl"
            aria-label={label}
            aria-haspopup="dialog"
            title={label}
            onClick={controls.choose}
          >
            {roomy ? <WorkflowIcon className="size-3.5 text-primary" /> : null}
            <span className="grid min-w-0 text-start text-xs leading-tight">
              <span className="truncate font-medium">{controls.title}</span>
              {roomy ? null : (
                <span className="truncate text-3xs text-muted-foreground">{controls.picker}</span>
              )}
            </span>
            <ChevronDownIcon className="size-3 shrink-0" />
          </Button>
        )}
      </div>
      {roomy
        ? everyday.map(({ label: name, icon: Glyph, run, disabled }) => (
            <Button
              key={name}
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              aria-label={name}
              title={name}
              onClick={run}
            >
              <Glyph className="size-4" />
            </Button>
          ))
        : null}
      {history ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={history.title}
          title={history.title}
          onClick={() => controls.openTool(history.id)}
        >
          <HistoryIcon className="size-4" />
        </Button>
      ) : null}
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Studio actions`}
              title={gt`Studio actions`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end">
          {roomy
            ? null
            : everyday.map(({ label: name, icon: Glyph, run, disabled }) => (
                <MenuItem key={name} disabled={disabled} onClick={run}>
                  <Glyph className="size-4" />
                  {name}
                </MenuItem>
              ))}
          <MenuItem onClick={controls.tidy}>
            <LayoutGridIcon className="size-4" />
            {gt`Tidy cards`}
          </MenuItem>
          {tools.length > 0 ? <MenuSeparator /> : null}
          {tools.map((tool) => (
            <MenuItem key={tool.id} onClick={() => controls.openTool(tool.id)}>
              <FileTextIcon className="size-4" />
              {tool.title}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      {controls.canAdd !== false ? (
        <Button
          variant="outline"
          size="sm"
          aria-label={gt`Add node`}
          title={gt`Add node`}
          onClick={controls.add}
        >
          <PlusIcon className="size-3.5" />
          {roomy ? (
            <span className="text-xs">
              <T>Node</T>
            </span>
          ) : null}
        </Button>
      ) : null}
      {roomy ? <div className="flex-1" /> : null}
      <Button
        variant={controls.stopping ? "destructive" : "default"}
        size="sm"
        disabled={controls.disabled}
        aria-label={controls.label}
        title={controls.label}
        onClick={controls.go}
      >
        <Icon className="size-3.5" />
        {roomy ? <span className="text-xs">{controls.label}</span> : null}
      </Button>
    </div>
  );
}

export function ThreadStudioSlot({ place }: { place?: StudioPlace | undefined }) {
  const mount = use(StudioSlot);
  const attach = (node: HTMLDivElement | null) => mount?.(node ? { node, place } : null);
  return <div ref={attach} className="min-h-0 flex-1" />;
}

/** Moving an iframe between parents reloads it, interrupting recordings and unsaved edits. */
export function StudioWorkspace({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [chat] = useState(activeChatTarget);

  const [controls, publish] = useState<ThreadStudioControls | null>(null);
  const [mount, setSlot] = useState<Slot | null>(null);
  const slot = mount?.node ?? null;
  const [bounds, setBounds] = useState<DOMRect | null>(null);
  const active = visible || slot !== null;
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The persistent frame follows the space between the thread header and the composer.
  useLayoutEffect(() => {
    if (!slot) return;
    const measure = () => setBounds(slot.getBoundingClientRect());
    measure();
    const stop = observeResize([slot], measure);
    window.addEventListener("resize", measure);
    return () => {
      stop();
      window.removeEventListener("resize", measure);
    };
  }, [slot]);
  const embedded = !visible && slot !== null;
  const [sessionEmbedded, setSessionEmbedded] = useState(embedded);
  if (visible && sessionEmbedded) setSessionEmbedded(false);
  else if (embedded && !sessionEmbedded) setSessionEmbedded(true);
  return (
    <StudioSlot value={setSlot}>
      {visited ? (
        <div
          className={
            visible ? "flex min-h-0 min-w-0 flex-1" : embedded ? "fixed z-10 flex" : "hidden"
          }
          style={
            embedded && bounds
              ? { top: bounds.top, left: bounds.left, width: bounds.width, height: bounds.height }
              : undefined
          }
        >
          <Suspense fallback={null}>
            <StudioPage
              place={embedded ? mount?.place : undefined}
              visible={active}
              embedded={sessionEmbedded}
              publish={sessionEmbedded ? publish : undefined}
            />
          </Suspense>
        </div>
      ) : null}
      <ActiveChat value={chat}>
        <Toolbar value={embedded ? controls : null}>{children}</Toolbar>
      </ActiveChat>
      {embedded && controls?.browser?.open && controls.sendBrowser ? (
        <StudioBrowserDialog state={controls.browser} send={controls.sendBrowser} />
      ) : null}
    </StudioSlot>
  );
}
