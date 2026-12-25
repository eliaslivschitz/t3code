import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  use,
  useLayoutEffect,
  useState,
} from "react";
import { observeResize } from "../../lib/observeResize";

const StudioPage = lazy(async () => ({
  default: (await import("./StudioPage")).StudioPage,
}));

const StudioSlot = createContext<((slot: HTMLDivElement | null) => void) | null>(null);

export function ThreadStudioSlot() {
  const attach = use(StudioSlot);
  return <div ref={attach} className="min-h-0 flex-1" />;
}

/** Moving an iframe between parents reloads it, interrupting recordings and unsaved edits. */
export function StudioWorkspace({ visible, children }: { visible: boolean; children: ReactNode }) {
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
            <StudioPage visible={active} embedded={embedded} />
          </Suspense>
        </div>
      ) : null}
      {children}
    </StudioSlot>
  );
}
