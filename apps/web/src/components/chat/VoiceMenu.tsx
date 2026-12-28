import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Menu, MenuPopup } from "../ui/menu";

const HOLD_MS = 500;

/**
 * Opens a voice button's menu on a hold, a right-click, Shift+F10 or ArrowDown, while a tap keeps
 * its own action. `consumeHold` tells the click handler that the press only opened the menu.
 */
export function useVoiceMenu(enabled = true) {
  const [open, setOpen] = useState(false);
  if (open && !enabled) setOpen(false);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the press timer on unmount
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const release = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };
  return {
    open: open && enabled,
    setOpen,
    consumeHold: () => {
      const opened = held.current;
      held.current = false;
      return opened;
    },
    buttonProps: {
      onPointerDown: (event: PointerEvent) => {
        release();
        held.current = false;
        if (!enabled || event.button !== 0) return;
        timer.current = window.setTimeout(() => {
          timer.current = undefined;
          held.current = true;
          setOpen(true);
        }, HOLD_MS);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onPointerLeave: release,
      onContextMenu: (event: MouseEvent) => {
        if (!enabled) return;
        event.preventDefault();
        // A touch hold can report this before the timer; its release must not press the button.
        if (timer.current !== undefined) held.current = true;
        release();
        setOpen(true);
      },
      onKeyDown: (event: KeyboardEvent) => {
        held.current = false;
        if (!enabled) return;
        if (
          (event.shiftKey && event.key === "F10") ||
          event.key === "ContextMenu" ||
          event.key === "ArrowDown"
        ) {
          event.preventDefault();
          setOpen(true);
        }
      },
    },
  };
}

export function VoiceMenu(props: {
  menu: Pick<ReturnType<typeof useVoiceMenu>, "open" | "setOpen">;
  anchor: RefObject<HTMLButtonElement | null>;
  title: string;
  children: ReactNode;
}) {
  return (
    <Menu open={props.menu.open} onOpenChange={props.menu.setOpen}>
      <MenuPopup anchor={props.anchor} side="top" align="end" aria-label={props.title}>
        <p aria-hidden className="px-2 pt-1 pb-1.5 text-sm font-medium text-foreground">
          {props.title}
        </p>
        {props.children}
      </MenuPopup>
    </Menu>
  );
}

/** The current choice at the end of a menu row. */
export function VoiceMenuValue(props: { children: string }) {
  return (
    <span className="flex min-w-0 flex-1 justify-end ps-4 text-muted-foreground">
      <span dir="auto" className="max-w-40 truncate">
        {props.children}
      </span>
    </span>
  );
}
