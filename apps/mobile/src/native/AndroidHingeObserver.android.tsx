import { requireNativeView } from "expo";
import { useEffect, useRef } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";
import type { VerticalHinge } from "../lib/layout";

// Short gaps in Fold posture reports (~200 ms) would move both panes off the crease and back.
const HINGE_RELEASE_MS = 350;

type Hinge = VerticalHinge & { readonly windowX: number };

interface ObserverProps extends ViewProps {
  readonly onHingeChange: (event: NativeSyntheticEvent<Partial<Hinge>>) => void;
}

const Observer = requireNativeView<ObserverProps>("T3FoldPosture");

/** Reports a vertical hinge in this view's coordinates while the device is bent like a book. */
export function AndroidHingeObserver(props: {
  /** Receives the hinge in this view's coordinates and in window coordinates. */
  readonly onChange: (hinge: VerticalHinge | null, windowHinge: VerticalHinge | null) => void;
}) {
  const reported = useRef<Hinge | null>(null);
  const release = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the pending native posture change when the observer detaches
  useEffect(() => () => clearTimeout(release.current), []);

  const onHingeChange: ObserverProps["onHingeChange"] = ({
    nativeEvent: { x, width, windowX },
  }) => {
    const previous = reported.current;
    if (x === undefined || width === undefined || windowX === undefined) {
      if (!previous || release.current !== undefined) return;
      release.current = setTimeout(() => {
        release.current = undefined;
        reported.current = null;
        props.onChange(null, null);
      }, HINGE_RELEASE_MS);
      return;
    }
    clearTimeout(release.current);
    release.current = undefined;
    if (previous?.x === x && previous.width === width && previous.windowX === windowX) return;
    reported.current = { x, width, windowX };
    props.onChange({ x, width }, { x: windowX, width });
  };

  return (
    <Observer
      pointerEvents="none"
      onHingeChange={onHingeChange}
      style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}
    />
  );
}
