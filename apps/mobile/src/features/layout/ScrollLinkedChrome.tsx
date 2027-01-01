import type { ReactNode } from "react";
import type { SharedValue } from "react-native-reanimated";

export interface ScrollLinkedChromeProps {
  readonly header: ReactNode;
  /** Lies under whatever floats at the bottom of the body, and leaves the screen first. */
  readonly bottomBar?: ReactNode;
  /** Height of `bottomBar` above the system's own bottom inset. */
  readonly bottomBarHeight: number;
  readonly bottomBarStays?: boolean;
  /** It floats over every page, which clears it by itself. */
  readonly bottomBarFloats?: boolean;
  /** The bars come back when this changes. */
  readonly resetKey: string | null;
  readonly children: ReactNode;
}

/** Android draws its bars in-tree and rides them on the scroll; iOS bars belong to the system. */
export function ScrollLinkedChrome(props: ScrollLinkedChromeProps) {
  return (
    <>
      {props.header}
      {props.children}
    </>
  );
}

/** Keeps content that knows nothing of the bars clear of the ones lying over it. */
export function ClearOfBars({
  children,
}: {
  readonly children: ReactNode;
  readonly active?: boolean;
  readonly topOnly?: boolean;
}) {
  return children;
}

/** How far the header lies over the top of the body. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- iOS stub of a hook; the .android.tsx file calls hooks.
export function useLinkedTopInset(): number {
  return 0;
}

/** How far the bottom bar lies over the body, above the system's own bottom inset. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- iOS stub of a hook; the .android.tsx file calls hooks.
export function useLinkedBottomInset(): number {
  return 0;
}

/** Pass as the list's `refScrollView`. `endInset` is padding Android leaves out of the content. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- iOS stub of a hook; the .android.tsx file calls hooks.
export function useLinkedScrollRef(
  _content: "list" | "conversation",
  _endInset?: SharedValue<number>,
): undefined {
  return undefined;
}

/** Moves a view that floats above the bottom bar down with it. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- iOS stub of a hook; the .android.tsx file calls hooks.
export function useLinkedBottomMotion(): undefined {
  return undefined;
}

/** Whether the reader is in the history of the conversation, where Android makes room for it. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- iOS stub of a hook; the .android.tsx file calls hooks.
export function useReadingHistory(): boolean {
  return false;
}
