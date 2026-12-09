import { act } from "react";
import { createRoot } from "react-dom/client";
import { PROJECT_VISIT_HOP_MS } from "@t3tools/shared/projectVisit";
import { expect, it, vi } from "vite-plus/test";
import { MobileProjectVisitRecorder, useMobileProjectVisitBaseline } from "./projectVisitStore";

type FocusEffect = () => void | (() => void);

const { stored, focusEffects, appStateListeners } = vi.hoisted(() => ({
  stored: new Map<string, string>(),
  focusEffects: new Set<{ readonly effect: FocusEffect; cleanup: ReturnType<FocusEffect> }>(),
  appStateListeners: new Set<(state: string) => void>(),
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      stored.set(key, value);
    },
  },
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: "change", listener: (state: string) => void) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return {
    // Keeps each focus effect so the test can blur the screen and bring it back.
    useFocusEffect: (effect: FocusEffect) =>
      useEffect(() => {
        const entry = { effect, cleanup: effect() };
        focusEffects.add(entry);
        return () => {
          focusEffects.delete(entry);
          entry.cleanup?.();
        };
      }, [effect]),
  };
});

const KEY = "local:app";
const MAY = "2026-05-01T00:00:00.000Z";
const JUNE = "2026-06-01T00:00:00.000Z";
const JULY = "2026-07-01T00:00:00.000Z";
const T0 = Date.parse("2026-12-01T09:00:00.000Z");

function Dashboard({ seen }: { readonly seen: readonly { readonly updatedAt: string }[] }) {
  const baseline = useMobileProjectVisitBaseline(KEY);
  return (
    <>
      <MobileProjectVisitRecorder projectKey={KEY} seen={seen} />
      <output>{baseline ?? "none"}</output>
    </>
  );
}

it("starts a new visit when the reader comes back to the mounted dashboard after a long absence", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using clock = vi.spyOn(Date, "now").mockReturnValue(T0);
  stored.set(
    "t3.projectVisit." + KEY,
    JSON.stringify({ seenAt: MAY, leftAt: T0 - 2 * PROJECT_VISIT_HOP_MS }),
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const blur = (at: number) =>
    act(() => {
      clock.mockReturnValue(at);
      for (const entry of focusEffects) {
        entry.cleanup?.();
        entry.cleanup = undefined;
      }
    });
  const focus = (at: number) =>
    act(() => {
      clock.mockReturnValue(at);
      for (const entry of focusEffects) entry.cleanup = entry.effect();
    });
  const appState = (at: number, state: string) =>
    act(() => {
      clock.mockReturnValue(at);
      for (const listener of appStateListeners) listener(state);
    });
  try {
    await act(() => root.render(<Dashboard seen={[{ updatedAt: JUNE }]} />));
    expect(container.textContent).toBe(MAY);
    // A hop into a thread and back is the same visit.
    await blur(T0 + 60_000);
    await focus(T0 + 5 * 60_000);
    expect(container.textContent).toBe(MAY);
    // Back from a thread read for longer than a hop: a new visit, from what was seen before.
    await blur(T0 + 6 * 60_000);
    await focus(T0 + 6 * 60_000 + PROJECT_VISIT_HOP_MS);
    expect(container.textContent).toBe(JUNE);
    // The same for a long stay in the background.
    await act(() => root.render(<Dashboard seen={[{ updatedAt: JULY }]} />));
    await appState(T0 + 2 * PROJECT_VISIT_HOP_MS, "background");
    await appState(T0 + 3 * PROJECT_VISIT_HOP_MS, "active");
    expect(container.textContent).toBe(JULY);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
