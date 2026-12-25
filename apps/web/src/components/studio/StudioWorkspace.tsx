import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  use,
  useLayoutEffect,
  useState,
} from "react";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  PlayIcon,
  SquareIcon,
  WorkflowIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { observeResize } from "../../lib/observeResize";

const StudioPage = lazy(async () => ({
  default: (await import("./StudioPage")).StudioPage,
}));

const StudioSlot = createContext<((slot: HTMLDivElement | null) => void) | null>(null);

const Toolbar = createContext<ThreadStudioControls | null>(null);

export function ThreadStudioToolbar() {
  const controls = use(Toolbar);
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
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag]">
      <div className="min-w-0 flex-1 sm:flex-none">
        <Button
          variant="outline"
          size="sm"
          className="max-w-full"
          dir="rtl"
          aria-label={label}
          title={label}
          onClick={controls.choose}
        >
          <WorkflowIcon className="hidden text-primary sm:block" />
          <span className="grid min-w-0 text-xs leading-tight sm:text-sm">
            <span className="truncate">{controls.picker}</span>
            <span className="truncate text-3xs text-muted-foreground sm:hidden">
              {controls.title}
            </span>
          </span>
          <ChevronDownIcon className="size-3" />
        </Button>
      </div>
      <span dir="auto" className="hidden min-w-0 flex-1 truncate px-1 text-sm font-medium sm:block">
        {controls.title}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={controls.disabled}
        aria-label={controls.label}
        title={controls.label}
        onClick={controls.go}
      >
        <Icon
          className={
            record || controls.stopping ? "fill-destructive text-destructive" : "text-primary"
          }
        />
      </Button>
    </div>
  );
}

export function ThreadStudioSlot() {
  const attach = use(StudioSlot);
  return <div ref={attach} className="min-h-0 flex-1" />;
}

/** Moving an iframe between parents reloads it, interrupting recordings and unsaved edits. */
export function StudioWorkspace({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [controls, publish] = useState<ThreadStudioControls | null>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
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
            <StudioPage visible={active} embedded={embedded} publish={publish} />
          </Suspense>
        </div>
      ) : null}
      <Toolbar value={embedded ? controls : null}>{children}</Toolbar>
    </StudioSlot>
  );
}
