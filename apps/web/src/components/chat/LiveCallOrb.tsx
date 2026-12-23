import type { LiveLevels } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Spinner } from "../ui/spinner";

/** The face of a call: a spinner until its line is up, then a shape that swells with each voice. */
export function LiveCallOrb({
  phase,
  levels,
}: {
  phase: "connecting" | "active";
  levels: LiveLevels;
}) {
  const { user, model } = useSyncExternalStore(levels.subscribe, levels.get);
  if (phase === "connecting") return <Spinner aria-hidden size="md" />;
  return (
    <span
      aria-hidden="true"
      className="motion-safe:transition-transform"
      style={{
        color: user > model ? "#387deb" : model > 0 ? "#a260e2" : undefined,
        transform: `scale(${1 + 0.45 * Math.max(user, model)})`,
      }}
    >
      <span
        ref={observeVisibleAnimation}
        style={{ borderRadius: "45% 64% 43% 58%" }}
        className="block size-4 bg-current motion-safe:visible-animate-spin"
      />
    </span>
  );
}
