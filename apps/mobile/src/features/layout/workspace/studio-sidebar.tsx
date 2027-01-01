import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import {
  createContext,
  use,
  useLayoutEffect,
  useState,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

interface Sidebar {
  readonly controls: ThreadStudioControls;
  readonly showChat: () => void;
}

// One bridge per workspace. The navigation stack and its sidebar occupy sibling columns.
function createSidebar() {
  let current: Sidebar | null = null;
  const listeners = new Set<() => void>();
  const set = (value: Sidebar | null) => {
    current = value;
    for (const notify of listeners) notify();
  };
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    read: () => current,
    active: () => current !== null,
    register(value: Sidebar) {
      set(value);
      return () => {
        if (current === value) set(null);
      };
    },
  };
}

const SidebarContext = createContext<ReturnType<typeof createSidebar> | null>(null);
const inactive = createSidebar();

export function StudioSidebarProvider({ children }: { readonly children: ReactNode }) {
  const [bridge] = useState(createSidebar);
  return <SidebarContext value={bridge}>{children}</SidebarContext>;
}

// The native tab host needs only the mode, not every change on the canvas.
export function useStudioSidebarActive() {
  const bridge = use(SidebarContext) ?? inactive;
  return useSyncExternalStore(bridge.subscribe, bridge.active);
}

export function useStudioSidebar() {
  const bridge = use(SidebarContext) ?? inactive;
  return useSyncExternalStore(bridge.subscribe, bridge.read);
}

export function usePublishStudioSidebar(
  controls: ThreadStudioControls | null,
  showChat: () => void,
) {
  const bridge = use(SidebarContext);
  const latest = useRef(showChat);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the dock callback current without republishing for each composer keystroke.
  useLayoutEffect(() => {
    latest.current = showChat;
  }, [showChat]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the focused canvas with the sibling sidebar only for its mounted lifetime.
  useLayoutEffect(
    () => (controls ? bridge?.register({ controls, showChat: () => latest.current() }) : undefined),
    [bridge, controls],
  );
}
